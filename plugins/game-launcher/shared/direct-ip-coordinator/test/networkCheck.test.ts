import { connect, createServer } from "node:net";
import { describe, it, expect, afterEach } from "vitest";
import { checkNetwork, judgeNat, parseCandidate } from "../src/networkCheck";

describe("parseCandidate", () => {
  it("reads the address and type out of an ICE candidate line", () => {
    expect(parseCandidate("candidate:1 1 udp 1686052607 203.0.113.9 54321 typ srflx raddr 192.168.1.5 rport 5000"))
      .toEqual({ ip: "203.0.113.9", port: 54321, type: "srflx" });
    expect(parseCandidate("garbage")).toBeNull();
  });
});

describe("judgeNat", () => {
  it("calls UDP blocked when no STUN server answered", () => {
    expect(judgeNat([])).toEqual({ udpReachable: false, symmetricNat: null });
  });
  it("can't tell the NAT type from a single answer", () => {
    expect(judgeNat([{ ip: "203.0.113.9", port: 5000 }])).toEqual({ udpReachable: true, symmetricNat: null });
  });
  it("spots a different public port per STUN server as symmetric NAT", () => {
    expect(judgeNat([{ ip: "203.0.113.9", port: 5000 }, { ip: "203.0.113.9", port: 5001 }]).symmetricNat).toBe(true);
    expect(judgeNat([{ ip: "203.0.113.9", port: 5000 }, { ip: "203.0.113.9", port: 5000 }]).symmetricNat).toBe(false);
  });
});

describe("checkNetwork", () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

  // A coordinator stand-in whose TCP probe really dials the port back.
  function fakeCoordinator() {
    const http = require("node:http").createServer((req: any, res: any) => {
      const port = Number(new URL(req.url, "http://x").searchParams.get("port"));
      const socket = connect({ host: "127.0.0.1", port });
      const reply = (tcpReachable: boolean) => {
        socket.destroy();
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ publicIp: "127.0.0.1", tcpReachable, iceServers: [] }));
      };
      socket.once("connect", () => reply(true));
      socket.once("error", () => reply(false));
    });
    return new Promise<string>((resolve) => http.listen(0, "127.0.0.1", () => {
      cleanups.push(() => new Promise((r) => http.close(r)));
      resolve(`http://127.0.0.1:${http.address().port}`);
    }));
  }

  it("holds the game port so the coordinator's probe can reach it", async () => {
    const report = await checkNetwork({ coordinatorUrl: await fakeCoordinator(), port: 19040 });
    expect(report).toMatchObject({ publicIp: "127.0.0.1", tcpReachable: true, portBusy: false });
  });

  it("says nothing about TCP when the port is already taken", async () => {
    const busy = createServer().listen(19041);
    cleanups.push(() => new Promise((r) => busy.close(r)));
    const report = await checkNetwork({ coordinatorUrl: await fakeCoordinator(), port: 19041 });
    expect(report).toMatchObject({ tcpReachable: null, portBusy: true });
  });

  it("reports unknown when the coordinator can't be reached", async () => {
    const report = await checkNetwork({ coordinatorUrl: "http://127.0.0.1:1", port: 19042, timeoutMs: 500 });
    expect(report).toMatchObject({ tcpReachable: null, udpReachable: false });
  });
});
