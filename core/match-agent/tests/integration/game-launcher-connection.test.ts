import { describe, it, expect, afterEach } from "vitest";
import { startTestServer, TestServer, errorBody } from "./helpers/server";
import { createFixturePluginDir } from "./helpers/plugin-dir";
import { makeTempFolder, cleanupFolder } from "./helpers/piece";
import { makeValidLockConfig } from "./helpers/validLockConfig";

const HEADLESS = "@roster-lock/game-launcher-headless";

// A start names a coordinator (type + url); match-agent adds this machine's
// own settings for it (connectionArgs) before the plugin runs. Both have to
// fit the plugin's supportedConnectionModes.
describe("game-launcher start - connection mode", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  async function setup(): Promise<TestServer> {
    const fixture = await createFixturePluginDir([HEADLESS]);
    cleanups.push(fixture.cleanup);
    const folder = await makeTempFolder();
    cleanups.push(() => cleanupFolder(folder));
    const server = await startTestServer(folder, undefined, fixture.pluginDir);
    cleanups.push(() => server.close());
    return server;
  }

  const auth = (server: TestServer): HeadersInit => ({ Authorization: `Bearer ${server.authCode}` });
  const settingsUrl = (server: TestServer) => `${server.httpUrl}/v1/game-launcher/${encodeURIComponent(HEADLESS)}/settings`;

  async function saveSettings(server: TestServer, settings: unknown) {
    const res = await fetch(settingsUrl(server), {
      method: "PUT", headers: { ...auth(server), "Content-Type": "application/json" }, body: JSON.stringify(settings),
    });
    expect(res.status).toBe(200);
  }

  function start(server: TestServer, connectionConfig: unknown) {
    return fetch(`${server.httpUrl}/v1/game-launcher/${encodeURIComponent(HEADLESS)}/start`, {
      method: "POST",
      headers: { ...auth(server), "Content-Type": "application/json" },
      body: JSON.stringify({
        connectionConfig,
        currentMachine: { machineId: "m1", publicKey: "pk-a", privateKey: "sk" },
        allMachines: [],
        selectionResult: {},
        rosterConfig: makeValidLockConfig(),
        gameConfig: { winners: [], resultDelayMs: 0 },
        relayRoomId: "room-1",
      }),
    });
  }

  it("starts through a coordinator the plugin supports", async () => {
    const server = await setup();
    await saveSettings(server, { binaryLocation: "headless" });
    expect((await start(server, { type: "headless", url: "http://coordinator.test" })).status).toBe(200);
  });

  it("400s for a coordinator type the plugin doesn't support", async () => {
    const server = await setup();
    await saveSettings(server, { binaryLocation: "headless" });
    const res = await start(server, { type: "carrier-pigeon", url: "http://coordinator.test" });
    expect(res.status).toBe(400);
    const body = await errorBody(res);
    expect(body.error).toMatch(/can't connect through a "carrier-pigeon" coordinator \(supports: headless\)/);
  });

  it("400s when this machine's stored settings for the coordinator don't fit its schema", async () => {
    const server = await setup();
    await saveSettings(server, { binaryLocation: "headless", connectionArgs: { headless: "not an object" } });
    const res = await start(server, { type: "headless", url: "http://coordinator.test" });
    expect(res.status).toBe(400);
    expect((await errorBody(res)).error).toMatch(/settings for .* are invalid/);
  });

  it("keeps connectionArgs in the plugin's settings", async () => {
    const server = await setup();
    await saveSettings(server, { binaryLocation: "headless", connectionArgs: { headless: { anything: 1 } } });
    const res = await fetch(settingsUrl(server), { headers: auth(server) });
    expect(await res.json()).toEqual({ binaryLocation: "headless", connectionArgs: { headless: { anything: 1 } } });
  });
});
