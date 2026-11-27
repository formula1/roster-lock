import { GameLauncherPlugin } from "@roster-lock/types";
import { readLocalVersion, fetchSupportedVersion } from "./version";
import { getBinary } from "./getBinary";
import { IKEMEN_ENGINE_SHA } from "./engineConfig";
import { startGame, IkemenGameConfig } from "./startGame";
import { validateBinaryLocation } from "./validateBinaryLocation";
import { gameConfigSchema } from "./gameConfigSchema";
import { validateGameConfig } from "./selectionValidation";
import { getPreview, useDefaultPreview } from "./preview";
import { DIRECT_IP_COORDINATOR, directIpConnectionMode } from "@roster-lock/direct-ip-coordinator";

const IkemenGo: GameLauncherPlugin<IkemenGameConfig> = {
  name: "ikemen-go",
  publicInfo: {
    title: "Ikemen GO",
    description: "Launches Ikemen GO straight into a match via its Quick-VS command line, skipping its own menus and select screen.",
  },
  // Ikemen netplays over plain TCP: players connect through the direct-IP
  // coordinator (see startGame). Its settings (hosting port, hosting
  // preference) are each player's own.
  supportedConnectionModes: { [DIRECT_IP_COORDINATOR]: directIpConnectionMode },
  // What Ikemen GO's current release (v1.0.0) ships 64-bit builds for -
  // see docs/v2/binary-location.md. macOS is Apple Silicon only: its .app
  // holds a thin arm64 binary and nothing for Intel. No 32-bit entries: the
  // Go toolchain build it ships from doesn't produce them.
  supportedPlatforms: [
    { platform: "win32", arch: "x64" },
    { platform: "linux", arch: "x64" },
    { platform: "darwin", arch: "arm64" },
  ],
  engineSha: IKEMEN_ENGINE_SHA,
  gameConfigSchema,
  // Nothing beyond binaryLocation is configurable yet - a preferred port only
  // matters once "room" mode has a real bridge (direct-tcp's port is chosen
  // at room-creation time and arrives via connectionConfig, not here).
  localConfigSchema: {},

  // Ikemen has no CLI flag for either of these - both are answered without
  // starting the engine, by reading the executable and by asking GitHub what
  // the current release is. See this package's readme.
  getLocalVersion: readLocalVersion,
  getSupportedVersion: fetchSupportedVersion,
  // Downloads+extracts the official release zip for `target` into its own
  // folder under match-agent's own data dir - a player never points this
  // at an external install themselves (no file dialog needed at all,
  // native or on-screen).
  getBinary,
  validateBinaryLocation: validateBinaryLocation,

  startGame: startGame,
  validateGameConfig,
  getPreview,
  useDefaultPreview,
};

export default IkemenGo;
