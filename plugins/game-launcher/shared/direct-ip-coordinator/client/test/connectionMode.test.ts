import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { WebSocketServer } from "ws";
import { MessageBridge, SIGNATURE } from "@roster-lock/utils";
import { signedConnection } from "@roster-lock/direct-ip-coordinator-types";
import { connectDirectIp, directIpConnectionMode, DIRECT_IP_COORDINATOR } from "../src/connectionMode";

type PublicKey = Parameters<typeof SIGNATURE.ASYMMETRIC.verifySignature>[0];

// A coordinator that records each connection's URL and register body, then
// assigns it host.
function fakeCoordinator() {
  const seen: Array<{ url: URL, register: any }> = [];
  const server = new WebSocketServer({ port: 0 });
  server.on("connection", (ws, request) => {
    const url = new URL(request.url ?? "/", "ws://coordinator");
    const bridge = new MessageBridge((message) => ws.send(JSON.stringify(message)));
    ws.on("message", (data) => { bridge.handleMessage(JSON.parse(String(data))).catch(() => {}); });
    ws.on("close", () => bridge.destroy());
    bridge.onRequest("register", async (register: any) => {
      seen.push({ url, register });
      setTimeout(() => bridge.sendEvent("assigned", { party: "host", port: register.listenPort }), 0);
      return null;
    });
  });
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, seen, close: () => server.close() };
}

describe("connectDirectIp", () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

  // The match key as plugin-runtime hands it to a plugin: a file.
  async function machine() {
    const keys = await SIGNATURE.ASYMMETRIC.generateKeyPair();
    const dir = await mkdtemp(join(tmpdir(), "connect-direct-ip-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const privateKeyFile = join(dir, "key");
    await writeFile(privateKeyFile, keys.privateSigningKey);
    return { keys, currentMachine: { machineId: "m1", publicKey: keys.publicVerificationKey, privateKeyFile } };
  }

  function coordinator() {
    const fake = fakeCoordinator();
    cleanups.push(fake.close);
    return fake;
  }

  it("signs in with the match key and registers this machine's own settings", async () => {
    const fake = coordinator();
    const { keys, currentMachine } = await machine();
    const connection = await connectDirectIp(
      { type: DIRECT_IP_COORDINATOR, url: fake.url, userArgs: { hostPort: 19031, hostPreference: "Do not Host" } },
      { relayRoomId: "room-1", currentMachine },
    );
    cleanups.push(() => connection.close());
    expect(connection).toMatchObject({ party: "host", port: 19031 });

    const [{ url, register }] = fake.seen;
    expect(register).toMatchObject({ listenPort: 19031, hostPreference: "Do not Host" });
    const timestamp = Number(url.searchParams.get("t"));
    const valid = await SIGNATURE.ASYMMETRIC.verifySignature(
      keys.publicVerificationKey as PublicKey, url.searchParams.get("sig")!,
      signedConnection({ roomId: "room-1", machineId: "m1", timestamp }),
    );
    expect(valid).toBe(true);
  });

  it("falls back to the mode's defaults for settings it wasn't given", async () => {
    const fake = coordinator();
    const { currentMachine } = await machine();
    const connection = await connectDirectIp(
      { type: DIRECT_IP_COORDINATOR, url: fake.url, userArgs: {} },
      { relayRoomId: "room-1", currentMachine },
    );
    cleanups.push(() => connection.close());
    expect(fake.seen[0].register).toMatchObject({
      listenPort: directIpConnectionMode.defaultArgs.hostPort,
      hostPreference: directIpConnectionMode.defaultArgs.hostPreference,
    });
  });

  it("refuses a connection meant for another coordinator", async () => {
    const { currentMachine } = await machine();
    await expect(connectDirectIp(
      { type: "carrier-pigeon", url: "http://coordinator.test", userArgs: {} },
      { relayRoomId: "room-1", currentMachine },
    )).rejects.toThrow(/Expected a "direct-ip" connection/);
  });
});
