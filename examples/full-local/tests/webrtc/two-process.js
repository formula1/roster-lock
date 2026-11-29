#!/usr/bin/env node
// Same test as single-process.js, but the two peers run in separate OS
// processes (child_process.fork, IPC channel for signaling) instead of one
// process with direct function calls. Isolates whether process separation
// itself matters, independent of the real game-coordinator/WebSocket path.

const { fork } = require("child_process");

if (process.env.__HARNESS_ROLE__) {
  runPeer(process.env.__HARNESS_ROLE__);
} else {
  runParent();
}

function runParent() {
  const offerer = fork(__filename, { env: { ...process.env, __HARNESS_ROLE__: "offerer" } });
  const answerer = fork(__filename, { env: { ...process.env, __HARNESS_ROLE__: "answerer" } });

  offerer.on("message", (msg) => answerer.send(msg));
  answerer.on("message", (msg) => offerer.send(msg));

  let doneCount = 0;
  let failed = false;
  function checkDone(child, code) {
    doneCount++;
    if (code !== 0) failed = true;
    if (doneCount === 2) {
      console.log(failed ? "FAILURE: one or both peers failed" : "SUCCESS: both peers reported success");
      process.exit(failed ? 1 : 0);
    }
  }
  offerer.on("exit", (code) => checkDone(offerer, code));
  answerer.on("exit", (code) => checkDone(answerer, code));

  setTimeout(() => {
    console.error("PARENT TIMEOUT - killing children");
    offerer.kill();
    answerer.kill();
    process.exit(1);
  }, 45000);
}

function runPeer(role) {
  const { PeerConnection, initLogger } = require("node-datachannel");
  const LOG_LEVEL = process.env.LOG_LEVEL || "Info";
  initLogger(LOG_LEVEL, (level, message) => console.log(`[${role}][native:${level}] ${message}`));

  const STUN_SERVERS = process.env.STUN_SERVERS !== undefined
    ? process.env.STUN_SERVERS.split(",").map(s => s.trim()).filter(Boolean)
    : ["stun:stun.l.google.com:19302"];
  const BIND_ADDRESS = process.env.BIND_ADDRESS !== undefined ? process.env.BIND_ADDRESS : "0.0.0.0";
  const DATA_CHANNEL_NAME = "harness-channel";
  const DATA_CHANNEL_ID = 0;

  const config = { iceServers: STUN_SERVERS };
  if (BIND_ADDRESS) config.bindAddress = BIND_ADDRESS;

  const pc = new PeerConnection(role, config);
  let localDescription = null;
  const listeners = [];

  pc.onStateChange((state) => console.log(`[${role}] connectionState -> ${state}`));
  pc.onGatheringStateChange((state) => console.log(`[${role}] gatheringState -> ${state}`));
  pc.onLocalDescription((sdp, type) => {
    console.log(`[${role}] local description ready: type=${type} len=${sdp.length}`);
    localDescription = sdp;
    listeners.splice(0).forEach((fn) => fn(sdp));
  });
  function getLocalDescription() {
    return localDescription ? Promise.resolve(localDescription) : new Promise((resolve) => listeners.push(resolve));
  }

  pc.onLocalCandidate((candidate, mid) => {
    process.send({ type: "ice", candidate, mid });
  });

  let receivedMessage = false;
  let sentMessage = false;
  function maybeExit() {
    if (receivedMessage && sentMessage) {
      console.log(`[${role}] SUCCESS: message round-trip confirmed`);
      process.exit(0);
    }
  }

  process.on("message", (msg) => {
    if (msg.type === "ice") pc.addRemoteCandidate(msg.candidate, msg.mid);
    if (msg.type === "offer") {
      pc.setRemoteDescription(msg.sdp, "offer");
      const dc = pc.createDataChannel(DATA_CHANNEL_NAME, { negotiated: true, id: DATA_CHANNEL_ID });
      dc.onOpen(() => onOpen(dc));
      dc.onMessage((m) => onMessage(dc, m));
      getLocalDescription().then((sdp) => process.send({ type: "answer", sdp }));
    }
    if (msg.type === "answer") {
      pc.setRemoteDescription(msg.sdp, "answer");
    }
  });

  function onOpen(dc) {
    console.log(`[${role}] DATA CHANNEL OPEN`);
    dc.sendMessage(`hello from ${role}`);
    sentMessage = true;
    maybeExit();
  }

  function onMessage(dc, msg) {
    console.log(`[${role}] received message: ${msg}`);
    receivedMessage = true;
    maybeExit();
  }

  if (role === "offerer") {
    const dc = pc.createDataChannel(DATA_CHANNEL_NAME, { negotiated: true, id: DATA_CHANNEL_ID });
    dc.onOpen(() => onOpen(dc));
    dc.onMessage((m) => onMessage(dc, m));
    getLocalDescription().then((sdp) => process.send({ type: "offer", sdp }));
  }

  setTimeout(() => {
    console.error(`[${role}] TIMEOUT`);
    process.exit(1);
  }, 40000);
}
