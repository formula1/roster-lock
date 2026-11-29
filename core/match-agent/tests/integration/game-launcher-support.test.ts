import { describe, it, expect, afterEach } from "vitest";
import { startTestServer, TestServer } from "./helpers/server";
import { createFixturePluginDir } from "./helpers/plugin-dir";
import { makeTempFolder, cleanupFolder } from "./helpers/piece";

const HEADLESS = "@roster-lock/game-launcher-headless";

// Whether a game runs on a machine is the plugin's canSupport - answered
// before anything is installed. The machines it runs on at all are
// publicInfo.supportedPlatforms, for display.
describe("game-launcher support", () => {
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

  it("answers for this machine with no binaryLocation configured", async () => {
    const server = await setup();
    const res = await fetch(`${server.httpUrl}/v1/game-launcher/${encodeURIComponent(HEADLESS)}/support`, { headers: auth(server) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ supported: true });
  });

  it("lists this machine's answer and the machines the game runs on", async () => {
    const server = await setup();
    const res = await fetch(`${server.httpUrl}/v1/game-launcher/available`, { headers: auth(server) });
    const [launcher] = await res.json() as Array<Record<string, any>>;
    expect(launcher.support).toEqual({ supported: true });
    expect(launcher.publicInfo.supportedPlatforms).toContainEqual({ platform: "linux", arch: "x64" });
    expect(launcher).not.toHaveProperty("supportedPlatforms");
  });
});
