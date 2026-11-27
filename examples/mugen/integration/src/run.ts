import * as os from "os";
import * as path from "path";
import { ProcessGroup, runToCompletion, waitForHttpOk, cleanSpawnEnv } from "./lib/process-utils";
import { loadEnvVars } from "./lib/env";
import { dockerComposeUp, dockerComposeDown, setupServers } from "./setupServers";
import { installGameLauncherPlugin, setGameLauncherSettings } from "./lib/matchAgentGameLauncher";
import { copyIkemenInstall, setIkemenWindowSize } from "./lib/ikemenInstall";
import * as player from "./players/player";
import { REPO_ROOT, ENV_VARS_DIR, ROSTER_LOCK_PATH } from "./constants";
import { RosterLockV1Config } from "@roster-lock/types";
import { readFileSync } from "fs";

const MATCH_AGENT_CONFIG = {
  port: String(58733), // full-local's own example uses 58732 - kept distinct so both can run at once
  authCode: "mugen-abc123",
};

const IKEMEN_PLUGIN_NAME = "@roster-lock/game-launcher-ikemen-go";
const IKEMEN_PORT = 7500;

/** Full pipeline: docker compose up, match-agent, server setup, two real Ikemen GO processes, teardown. */
export async function runIntegration(binaryLocation: string){
  const processes = new ProcessGroup();
  processes.registerCleanupOnSignals(dockerComposeDown);

  try {
    await dockerComposeUp();

    const piecesFolder = processes.mkTempDir(path.join(os.tmpdir(), "roster-lock-mugen-pieces-"));
    const pluginFolder = processes.mkTempDir(path.join(os.tmpdir(), "roster-lock-mugen-plugins-"));
    const matchAgentUrl = await startMatchAgent(processes, piecesFolder, pluginFolder);

    console.log("Installing required plugin runtime dependencies into match-agent...");
    // Sequential, not Promise.all: installGameLauncherPlugin's arborist-based
    // install writes to match-agent's shared plugin manifest/node_modules -
    // concurrent installs race on that write and corrupt each other's
    // package.json (arborist/npm installs were never designed to run
    // concurrently against the same project directory).
    const requiredPlugins = [
      "plugins/untrusted/script/ts", "plugins/untrusted/config/json",
      // dl-protocol/dl-archive plugins downloadToFolder needs to actually
      // fetch+extract each piece's .tar over http:// (see
      // core/plugin-runtime/src/download/index.ts's getURLProtocol, which
      // throws "No protocol to handle url" without one installed).
      "plugins/download/protocol/http", "plugins/download/archive/tar",
      "plugins/game-launcher/ikemen-go",
      // Lets this harness's real two-machine matches exercise the
      // gameEnded -> handleGameComplete wiring - after a match completes,
      // data/<plugin-name>/stats.sqlite3 under pluginFolder should show
      // updated games/wins counts for the winner.
      "plugins/piece-selection-sort/highest-winrate-locally",
    ];
    for(const pluginPath of requiredPlugins){
      await installGameLauncherPlugin(matchAgentUrl, MATCH_AGENT_CONFIG.authCode, path.join(REPO_ROOT, pluginPath));
    }

    // See copyIkemenInstall's own docs for why every simulated player needs
    // its own copy of the install, not just its own binaryLocation setting -
    // binaryLocation is itself a match-agent-wide setting, and this
    // integration test shares one match-agent between both simulated
    // players (see MATCH_AGENT_CONFIG).
    console.log("Copying the Ikemen install once per simulated player (isolates save/config state)...");
    const [, hostBinaryLocation, clientBinaryLocation] = await Promise.all([
      setupServers(),
      copyIkemenInstall(processes, "host", binaryLocation),
      copyIkemenInstall(processes, "client", binaryLocation),
    ]);

    // Opt-in, for side-by-side recording (e.g. a demo video) - see setIkemenWindowSize's own
    // docs for why this has to happen before launch, not as a post-launch resize. Half-width so
    // xdotool windowmove can then place both windows side by side without overlapping.
    if(process.env.IKEMEN_DEMO_LAYOUT){
      await Promise.all([
        setIkemenWindowSize(hostBinaryLocation, 960, 1040),
        setIkemenWindowSize(clientBinaryLocation, 960, 1040),
      ]);
    }

    await runPlayers(matchAgentUrl, hostBinaryLocation, clientBinaryLocation);

    console.log("\nBoth Ikemen GO windows should now be running - this script leaves them up for you to play.");
    console.log("Press Ctrl+C to stop match-agent and tear down docker compose (the game windows will keep running).");
    await new Promise(() => {}); // keep the process (and match-agent) alive until Ctrl+C
  } catch(err){
    console.error("Integration run failed:", err);
    await processes.cleanup(dockerComposeDown);
    throw err;
  }
}

async function startMatchAgent(processes: ProcessGroup, piecesFolder: string, pluginFolder: string): Promise<string> {
  console.log("Building match-agent...");
  const buildExit = await runToCompletion(
    "build", "pnpm", ["--filter", "@roster-lock/match-agent", "run", "build"], { cwd: REPO_ROOT }
  );
  if(buildExit !== 0) throw new Error("Failed to build match-agent");

  const matchAgentUrl = `http://localhost:${MATCH_AGENT_CONFIG.port}`;
  console.log(`Starting match-agent on ${matchAgentUrl}...`);
  // Explicit --config-file rather than the default ~/roster-lock/match-agent.json - `listen`
  // unconditionally rewrites whatever config file it resolves to on every startup, so leaving
  // this on the shared default risks colliding with any other match-agent instance running on
  // this machine (a second script, a real deployment) rather than staying scoped to this run.
  const configFile = path.join(processes.mkTempDir(path.join(os.tmpdir(), "roster-lock-mugen-config-")), "match-agent.json");
  processes.spawnBackground(
    "match-agent", process.execPath,
    [
      path.join(REPO_ROOT, "core/match-agent/dist/index.js"),
      "listen",
      "--port", MATCH_AGENT_CONFIG.port,
      "--auth-code", MATCH_AGENT_CONFIG.authCode,
      "--piece-folder", piecesFolder,
      "--plugin-folder", pluginFolder,
      "--config-file", configFile,
    ],
    { env: cleanSpawnEnv() }
  );
  await waitForHttpOk(matchAgentUrl, 15_000);
  console.log("match-agent is up.");
  return matchAgentUrl;
}

async function runPlayers(matchAgentUrl: string, hostBinaryLocation: string, clientBinaryLocation: string){
  const env = loadEnvVars(ENV_VARS_DIR);
  const authServiceUrl = requireEnv(env, "PUBLIC_AUTH_SERVICE_URL");
  const titledRoomUrl = requireEnv(env, "PUBLIC_TITLED_ROOM_URL");
  const publicRelayServerUrl = requireEnv(env, "PUBLIC_RELAY_SERVER_URL");

  const rosterConfig = JSON.parse(readFileSync(ROSTER_LOCK_PATH, "utf-8")) as RosterLockV1Config;
  // teamMode/roundTime/rounds are all schema-required (see ikemen-go's gameConfigSchema.ts) -
  // an empty {} here used to reach titled-room's /room/create fine, but now fails outright
  // since assertGameConfigValid actually runs the schema check server-side. A real browser
  // client never hits this: rjsf pre-fills these from the schema's own "default"s before a
  // room-creation submit is even possible. teamMode explicitly matches ROSTER_LOCK_PATH's own
  // "tag" officialSelections entry - could be left as an override-free {} once teamMode alone
  // is optional, but it isn't (see selectionValidation.test.ts's own required-fields coverage).
  const gameConfig = { teamMode: "tag", roundTime: -1, rounds: 3 };

  console.log("Registering and logging in both simulated players...");
  const runId = Date.now();
  const [host, client] = await Promise.all([
    player.setupIdentity(authServiceUrl, `host-${runId}`, "Password1"),
    player.setupIdentity(authServiceUrl, `client-${runId}`, "Password1"),
  ]);

  console.log("Host creating room, client joining...");
  const roomId = await player.hostCreateRoom(titledRoomUrl, host, rosterConfig, gameConfig);
  await player.clientJoinRoom(titledRoomUrl, client, roomId);

  console.log("Both players making a selection and marking ready...");
  const [hostSelection, clientSelection] = await Promise.all([
    player.selectAndReady(titledRoomUrl, host, roomId, rosterConfig),
    player.selectAndReady(titledRoomUrl, client, roomId, rosterConfig),
  ]);

  console.log("Starting the match once both are ready...");
  const started = await player.startRoomWhenReady(titledRoomUrl, host, roomId, 2);
  console.log(`Relay room ready: ${started.relayUrl} / ${started.roomId}`);

  console.log("Both players syncing selections and downloading pieces via the relay...");
  const relay = { url: publicRelayServerUrl, roomId: started.roomId };
  const [hostSync, clientSync] = await Promise.all([
    player.relayAndDownload(host, relay, rosterConfig, hostSelection, MATCH_AGENT_CONFIG.authCode, matchAgentUrl),
    player.relayAndDownload(client, relay, rosterConfig, clientSelection, MATCH_AGENT_CONFIG.authCode, matchAgentUrl),
  ]);

  console.log("Launching Ikemen GO for both players...");
  // Overlapping, not one after the other: each start negotiates with the
  // coordinator, which only answers once both players have registered, so
  // the host's start can't finish before the client's has begun.
  // Settings are match-agent-wide (both simulated players share one
  // match-agent), and match-agent reads them as a start request arrives,
  // before negotiating - so set the host's (its own install copy, and
  // "Likes Hosting" so the coordinator picks it), start the host, give
  // match-agent a moment to read them, then switch to the client's.
  const settingsFor = (binaryLocation: string, hostPreference: string) => ({
    binaryLocation,
    connectionArgs: { [started.coordinator.type]: { hostPort: IKEMEN_PORT, hostPreference } },
  });
  await setGameLauncherSettings(matchAgentUrl, MATCH_AGENT_CONFIG.authCode, IKEMEN_PLUGIN_NAME, settingsFor(hostBinaryLocation, "Likes Hosting"));
  const hostLaunch = player.launchIkemen(
    matchAgentUrl, MATCH_AGENT_CONFIG.authCode, host, "host", started.coordinator,
    hostSync.users, hostSync.downloadResult, rosterConfig, gameConfig, started.roomId,
  );
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  await setGameLauncherSettings(matchAgentUrl, MATCH_AGENT_CONFIG.authCode, IKEMEN_PLUGIN_NAME, settingsFor(clientBinaryLocation, "Willing to Host"));
  const clientLaunch = player.launchIkemen(
    matchAgentUrl, MATCH_AGENT_CONFIG.authCode, client, "client", started.coordinator,
    clientSync.users, clientSync.downloadResult, rosterConfig, gameConfig, started.roomId,
  );
  await Promise.all([hostLaunch, clientLaunch]);
}

function requireEnv(env: Record<string, string>, name: string): string {
  const value = env[name];
  if(!value) throw new Error(`${name} is not defined in examples/mugen/services/env-vars/*.env`);
  return value;
}
