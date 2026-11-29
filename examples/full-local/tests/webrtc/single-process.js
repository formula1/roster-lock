#!/usr/bin/env node
// Standalone WebRTC connectivity test - no docker, no game-coordinator, no
// matchmaking/download. Two PeerConnections in a single process, wired
// directly to each other for signaling (SDP/ICE exchanged via plain JS calls
// instead of a WebSocket relay), so only the actual node-datachannel
// ICE/DTLS mechanics are under test. Iterates in seconds instead of minutes.
//
// Usage:
//   node single-process.js
//   STUN_SERVERS=stun:stun.l.google.com:19302 BIND_ADDRESS=0.0.0.0 LOG_LEVEL=Debug node single-process.js
//
// Env knobs:
//   STUN_SERVERS   comma-separated ice server URLs (default: stun:stun.l.google.com:19302). Empty string = none.
//   BIND_ADDRESS   RtcConfig.bindAddress (default: 0.0.0.0). Empty string = unset/default.
//   MTU            RtcConfig.mtu, e.g. 1200 to test smaller-packet theories. Empty = unset.
//   MAX_MESSAGE_SIZE RtcConfig.maxMessageSize. Empty = unset.
//   LOG_LEVEL      libdatachannel log level: Verbose|Debug|Info|Warning|Error|Fatal (default: Info)
//   TIMEOUT_MS     how long to wait before declaring failure (default: 40000)

const { PeerConnection, initLogger } = require("node-datachannel");

const LOG_LEVEL = process.env.LOG_LEVEL || "Info";
initLogger(LOG_LEVEL, (level, message) => console.log(`[native:${level}] ${message}`));

const STUN_SERVERS = process.env.STUN_SERVERS !== undefined
  ? process.env.STUN_SERVERS.split(",").map(s => s.trim()).filter(Boolean)
  : ["stun:stun.l.google.com:19302"];
const BIND_ADDRESS = process.env.BIND_ADDRESS !== undefined ? process.env.BIND_ADDRESS : "0.0.0.0";
const MTU = process.env.MTU ? Number(process.env.MTU) : undefined;
const MAX_MESSAGE_SIZE = process.env.MAX_MESSAGE_SIZE ? Number(process.env.MAX_MESSAGE_SIZE) : undefined;
const TIMEOUT_MS = process.env.TIMEOUT_MS ? Number(process.env.TIMEOUT_MS) : 40000;

const DATA_CHANNEL_NAME = "harness-channel";
const DATA_CHANNEL_ID = 0;

console.log("Config:", { STUN_SERVERS, BIND_ADDRESS, MTU, MAX_MESSAGE_SIZE, TIMEOUT_MS, LOG_LEVEL });

function makePeer(name) {
  const config = { iceServers: STUN_SERVERS };
  if (BIND_ADDRESS) config.bindAddress = BIND_ADDRESS;
  if (MTU) config.mtu = MTU;
  if (MAX_MESSAGE_SIZE) config.maxMessageSize = MAX_MESSAGE_SIZE;

  const pc = new PeerConnection(name, config);
  let localDescription = null;
  const listeners = [];

  pc.onStateChange((state) => console.log(`[${name}] connectionState -> ${state}`));
  pc.onGatheringStateChange((state) => console.log(`[${name}] gatheringState -> ${state}`));
  pc.onLocalDescription((sdp, type) => {
    console.log(`[${name}] local description ready: type=${type} len=${sdp.length}`);
    localDescription = sdp;
    listeners.splice(0).forEach((fn) => fn(sdp));
  });

  return {
    pc,
    getLocalDescription: () => localDescription
      ? Promise.resolve(localDescription)
      : new Promise((resolve) => listeners.push(resolve)),
  };
}

async function main() {
  const offerer = makePeer("offerer");
  const answerer = makePeer("answerer");

  // Signaling is just direct function calls here - only the ICE/DTLS
  // transport itself is real. Mirrors what the relay does in production:
  // relay each side's local candidates to the other's addRemoteCandidate.
  offerer.pc.onLocalCandidate((candidate, mid) => answerer.pc.addRemoteCandidate(candidate, mid));
  answerer.pc.onLocalCandidate((candidate, mid) => offerer.pc.addRemoteCandidate(candidate, mid));

  let openedCount = 0;
  let resolveOpened;
  const opened = new Promise((resolve) => { resolveOpened = resolve; });
  function onOpen(name) {
    console.log(`[${name}] DATA CHANNEL OPEN`);
    openedCount++;
    if (openedCount === 2) resolveOpened();
  }

  const received = { offerer: null, answerer: null };
  let resolveMessages;
  const messagesDone = new Promise((resolve) => { resolveMessages = resolve; });
  function onMessage(name, msg) {
    console.log(`[${name}] received message: ${msg}`);
    received[name] = msg.toString();
    if (received.offerer && received.answerer) resolveMessages();
  }

  // Offerer creates its channel first (no remote description yet), which is
  // what triggers node-datachannel's auto-negotiation to generate an OFFER.
  const offererDc = offerer.pc.createDataChannel(DATA_CHANNEL_NAME, { negotiated: true, id: DATA_CHANNEL_ID });
  offererDc.onOpen(() => onOpen("offerer"));
  offererDc.onMessage((msg) => onMessage("offerer", msg));

  const offer = await offerer.getLocalDescription();

  // The answerer MUST see the remote offer before creating its own channel -
  // creating the channel first makes it auto-negotiate its own competing
  // offer ("glare"), which is the ICE-role-conflict bug fixed in the real code.
  answerer.pc.setRemoteDescription(offer, "offer");
  const answererDc = answerer.pc.createDataChannel(DATA_CHANNEL_NAME, { negotiated: true, id: DATA_CHANNEL_ID });
  answererDc.onOpen(() => onOpen("answerer"));
  answererDc.onMessage((msg) => onMessage("answerer", msg));

  const answer = await answerer.getLocalDescription();
  offerer.pc.setRemoteDescription(answer, "answer");

  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error(`TIMEOUT after ${TIMEOUT_MS}ms`)), TIMEOUT_MS));
  const start = Date.now();
  try {
    await Promise.race([opened, timeout]);
    console.log(`Both data channels opened in ${Date.now() - start}ms - now exchanging real messages...`);
    offererDc.sendMessage("hello from offerer");
    answererDc.sendMessage("hello from answerer");
    await Promise.race([messagesDone, timeout]);
    console.log(`SUCCESS: real messages exchanged both ways in ${Date.now() - start}ms`);
    process.exit(0);
  } catch (e) {
    console.error(`FAILURE: ${e.message}`);
    process.exit(1);
  }
}

main();
