import { readFile } from "node:fs/promises";
import type { ConnectionConfig, ConnectionModeOption, StartGameArgs } from "@roster-lock/types";
import { SIGNATURE } from "@roster-lock/utils";
import { DIRECT_IP_COORDINATOR, HOST_PREFERENCES, HostPreference } from "@roster-lock/direct-ip-coordinator-types";
import { negotiateDirectConnection } from "./negotiate";
import { checkNetwork } from "./networkCheck";

type PrivateKey = Parameters<typeof SIGNATURE.ASYMMETRIC.createSignature>[0];

export { DIRECT_IP_COORDINATOR };

// This machine's own settings for the direct-IP coordinator.
export type DirectIpUserArgs = {
  // The port this machine's game listens on when it hosts - the one others
  // connect to, so the one to forward in a router. Different games (or two
  // matches at once) can use different ports.
  hostPort: number,
  hostPreference: HostPreference,
};

export const DEFAULT_HOST_PORT = 7000;

// For a game launcher's supportedConnectionModes:
//   supportedConnectionModes: { [DIRECT_IP_COORDINATOR]: directIpConnectionMode }
export const directIpConnectionMode: ConnectionModeOption<DirectIpUserArgs> = {
  title: "Direct connection",
  description: "Players' games connect straight to one another: over this computer, the local network, "
    + "the internet (to whoever can accept a connection), or a peer-to-peer tunnel when nobody can.",
  userArgs: {
    type: "object",
    properties: {
      hostPort: {
        type: "integer", minimum: 1024, maximum: 65535, default: DEFAULT_HOST_PORT,
        title: "Hosting port",
        description: "The TCP port your game listens on when you host. To host for players outside your network, forward this port in your router.",
      },
      hostPreference: {
        type: "string", enum: [...HOST_PREFERENCES], default: "Willing to Host",
        title: "Hosting",
        description: "Whether other players may connect straight to your port. \"Do not Host\" keeps your port closed to them even when it's reachable; you can still connect over a peer-to-peer tunnel.",
      },
    },
    required: ["hostPort", "hostPreference"],
    additionalProperties: false,
  },
  defaultArgs: { hostPort: DEFAULT_HOST_PORT, hostPreference: "Willing to Host" },
  // The network check (./networkCheck): can the coordinator reach this
  // machine's hosting port (signed, when the coordinator signs), and does
  // UDP/STUN work for a peer-to-peer tunnel. Resolves with a NetworkReport.
  // The port is held open for the check, so nothing else may be using it.
  testConnection: (config) => checkNetwork({
    coordinatorUrl: config.url,
    port: readUserArgs(config.userArgs).hostPort,
  }),
};

// Connects this machine through the direct-IP coordinator for a game
// launcher's startGame: signs in with the match key, and resolves with this
// machine's role - host (listen on `port`) or client (dial hostIp:port).
// Call close() once the game exits (it ends a tunnel, if there is one).
// Rejects with a connection-failed error (isConnectionFailedError) when the
// players can't be connected.
export async function connectDirectIp(
  config: ConnectionConfig,
  args: Pick<StartGameArgs<unknown>, "relayRoomId" | "currentMachine">,
) {
  if (config.type !== DIRECT_IP_COORDINATOR) {
    throw new Error(`Expected a "${DIRECT_IP_COORDINATOR}" connection, got "${config.type}"`);
  }
  const userArgs = readUserArgs(config.userArgs);
  const privateKey = (await readFile(args.currentMachine.privateKeyFile, "utf8")).trim() as PrivateKey;
  return negotiateDirectConnection({
    coordinatorUrl: config.url,
    roomId: args.relayRoomId,
    machineId: args.currentMachine.machineId,
    listenPort: userArgs.hostPort,
    hostPreference: userArgs.hostPreference,
    // The same per-match key the relay room knows this machine by.
    sign: (payload) => SIGNATURE.ASYMMETRIC.createSignature(privateKey, payload),
  });
}

// match-agent already checked userArgs against the schema; this only fills
// gaps, for a caller that didn't.
function readUserArgs(value: unknown): DirectIpUserArgs {
  const given = (typeof value === "object" && value !== null ? value : {}) as Partial<DirectIpUserArgs>;
  const hostPort = Number.isInteger(given.hostPort) ? given.hostPort! : DEFAULT_HOST_PORT;
  const hostPreference = HOST_PREFERENCES.includes(given.hostPreference as HostPreference)
    ? given.hostPreference! : "Willing to Host";
  return { hostPort, hostPreference };
}
