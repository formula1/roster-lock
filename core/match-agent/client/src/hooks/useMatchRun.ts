import { useEffect, useRef, useState } from "react";
import { syncDownloadOverWebSocket, getMachines, UserKeyPair } from "@roster-lock/ts-client";
import {
  ROSTERLOCK_DOWNLOAD_STATE, RosterLockDownloadUpdate, RosterLockV1Config, RosterLockV1SyncDLRequestUserToClient,
  UserSelection, MatchStatusEvent, GameEndedResult,
} from "@roster-lock/types";
import { useIdentity } from "../context/IdentityContext";
import { useMatchAgent } from "../context/MatchAgentContext";
import { startGameLauncher, subscribeToGameProcesses } from "../api/matchAgent";
import { DIRECT_TCP_PORT } from "../constants";

// What a match needs to run the sync-dl protocol and start the game, handed
// off by bridge/hostBridge.ts's initiateRelay handler once the matchmaker
// loaded in /match-making's <iframe> hands off a relay room.
export type MatchSession = {
  relay: { url: string, roomId: string },
  rosterConfig: RosterLockV1Config,
  gameLauncherPlugin: string,
  gameConfig: unknown,
  playerSelections: Record<number, UserSelection>,
  // Which side of a direct-tcp connection this machine is.
  isHost: boolean,
  // A direct-tcp game launcher's rendezvous coordinator address, resolved by
  // the matchmaker the same way it resolves `relay` (see
  // core/types's InitiateRelayEvent and
  // docs/v2/ikemen-go/game-coordinator.md) - null for game launchers that
  // don't use one.
  // { url } is a negotiating coordinator - isHost is then a preference.
  coordinator: { host: string, port: number } | { url: string } | null,
  // A per-match relay identity the matchmaker minted (InitiateRelayEvent
  // ["machine"]); absent means this machine's own identity.
  machine?: { machineId: string, keys: UserKeyPair },
};

export type MatchPhase = MatchStatusEvent["status"];
export type PieceProgress = { pieceType: string, status: ROSTERLOCK_DOWNLOAD_STATE, progress: number, error?: string };
export type MachineRow = { machineId: string, publicKey: string, displayName: string, playerCount: number, connected: boolean };

export type MatchRunState = {
  phase: MatchPhase,
  error: string | null,
  roomState: string | null,
  machines: Array<MachineRow>,
  pieces: Record<string, PieceProgress>,
  // 0-100, averaged over every piece seen so far.
  overall: number,
};


function initialState(): MatchRunState {
  return { phase: "downloading", error: null, roomState: null, machines: [], pieces: {}, overall: 0 };
}

function averageProgress(pieces: Record<string, PieceProgress>): number {
  const entries = Object.values(pieces);
  if (entries.length === 0) return 0;
  return entries.reduce((sum, p) => sum + p.progress, 0) / entries.length;
}

// Runs one match end to end: sync-dl (agreeing on selections and downloading
// pieces), then starting the game launcher, then watching the game process
// until it exits. Lives in pages/MatchMaking (not a page of its own) so the
// matchmaker iframe stays loaded the whole time - the progress view is just
// a lightbox the player can hide.
//
// A new session (different relay room) restarts everything; work still in
// flight for the previous one is ignored once it resolves.
export function useMatchRun(
  session: MatchSession | null,
  callbacks: {
    onStatus: (status: MatchStatusEvent) => void,
    onTrustedResult: (relayRoomId: string, result: GameEndedResult) => void,
  },
): MatchRunState | null {
  const identity = useIdentity();
  const matchAgent = useMatchAgent();
  const [state, setState] = useState<MatchRunState | null>(null);

  const latestCallbacks = useRef(callbacks);
  latestCallbacks.current = callbacks;

  const roomId = session?.relay.roomId ?? null;

  useEffect(() => {
    if (!session) {
      setState(null);
      return;
    }
    let cancelled = false;
    const relayRoomId = session.relay.roomId;
    const { url: agentUrl, authCode } = matchAgent.settings;
    const machine = session.machine ?? { machineId: identity.machineId, keys: identity.keys };

    let resultSent = false;
    let ended = false;

    const update = (fn: (prev: MatchRunState) => MatchRunState) => {
      if (cancelled) return;
      setState((prev) => fn(prev ?? initialState()));
    };
    const setPhase = (phase: MatchPhase, error?: string, connectionFailure?: MatchStatusEvent["connectionFailure"]) => {
      if (cancelled) return;
      update((prev) => ({ ...prev, phase, error: error ?? null }));
      latestCallbacks.current.onStatus({
        relayRoomId, status: phase, ...(error ? { error } : {}), ...(connectionFailure ? { connectionFailure } : {}),
      });
    };
    const sendResult = (result: GameEndedResult) => {
      if (cancelled || resultSent) return;
      resultSent = true;
      latestCallbacks.current.onTrustedResult(relayRoomId, result);
    };

    setState(initialState());
    latestCallbacks.current.onStatus({ relayRoomId, status: "downloading" });

    // Subscribed before the game starts so a result can't slip past between
    // the start response and the subscription. The snapshot's `result` is the
    // fallback for a trustedResult event missed while reconnecting.
    const unsubscribe = subscribeToGameProcesses(
      agentUrl, authCode,
      (processes) => {
        const own = processes.find((p) => p.relayRoomId === relayRoomId);
        if (!own) return;
        if (own.result) sendResult(own.result);
        // Matched by relay room, not handleId: the exit can land before the
        // start request's response does.
        if (own.exited && !ended) {
          ended = true;
          setPhase("ended");
        }
      },
      () => {},
      (result) => {
        if (result.relayRoomId === relayRoomId) sendResult(result.result);
      },
    );

    const request: RosterLockV1SyncDLRequestUserToClient = {
      version: 1,
      relay: session.relay,
      machine,
      rosterConfig: session.rosterConfig,
      playerSelections: session.playerSelections,
    };

    const onDownloadProgress = (dl: RosterLockDownloadUpdate) => {
      if (dl.type === ROSTERLOCK_DOWNLOAD_STATE.downloadFullFailure) {
        setPhase("error", dl.error);
        return;
      }
      if (dl.type === ROSTERLOCK_DOWNLOAD_STATE.downloadAllComplete) return;
      const key = `${dl.pieceType}:${dl.pieceVersions.logic}:${dl.pieceVersions.media}`;
      update((prev) => {
        const existing = prev.pieces[key];
        const progress = dl.type === ROSTERLOCK_DOWNLOAD_STATE.downloadProgress
          ? dl.progress
          : dl.type === ROSTERLOCK_DOWNLOAD_STATE.downloadFinished ? 100 : (existing?.progress ?? 0);
        const pieces = {
          ...prev.pieces,
          [key]: {
            pieceType: dl.pieceType,
            status: dl.type,
            progress,
            error: dl.type === ROSTERLOCK_DOWNLOAD_STATE.downloadFailure ? dl.error : undefined,
          },
        };
        return { ...prev, pieces, overall: averageProgress(pieces) };
      });
    };

    Promise.all([
      getMachines({ machine: request.machine, relay: request.relay })
        .catch((e) => { throw new Error(`getMachines (relay ${request.relay.url}) failed: ${(e as Error).message}`); }),
      syncDownloadOverWebSocket(
        request, authCode,
        { onState: (roomState) => update((prev) => ({ ...prev, roomState })), onDownloadProgress },
        agentUrl,
      ).catch((e) => { throw new Error(`syncDownloadOverWebSocket (match-agent ${agentUrl}) failed: ${(e as Error).message}`); }),
    ])
      .then(async ([users, downloadResult]) => {
        if (cancelled) return;
        const machines = users.map((u) => ({
          machineId: u.machineId, publicKey: u.publicKey, displayName: u.displayName,
          playerCount: u.playerCount, connected: u.connected,
        }));
        update((prev) => ({ ...prev, machines, overall: 100 }));

        if (!session.coordinator) {
          throw new Error(`No rendezvous coordinator available for "${session.gameLauncherPlugin}" - the matchmaker didn't provide one`);
        }
        setPhase("starting");
        const coordinator = session.coordinator;
        const connectionConfig = "url" in coordinator
          ? {
            type: "direct-tcp" as const, party: "negotiate" as const, port: DIRECT_TCP_PORT,
            coordinatorUrl: coordinator.url, preferHost: session.isHost,
          }
          : session.isHost
            ? { type: "direct-tcp" as const, party: "host" as const, port: DIRECT_TCP_PORT, coordinator }
            : { type: "direct-tcp" as const, party: "client" as const, port: DIRECT_TCP_PORT, coordinator };

        await startGameLauncher(agentUrl, authCode, session.gameLauncherPlugin, {
          connectionConfig,
          currentMachine: { machineId: machine.machineId, publicKey: machine.keys.publicKey, privateKey: machine.keys.privateKey },
          allMachines: machines,
          selectionResult: downloadResult,
          rosterConfig: session.rosterConfig,
          gameConfig: session.gameConfig,
          relayRoomId,
        });
        if (!ended) setPhase("playing");
      })
      .catch((e) => {
        // match-agent tags a failure to connect the players' machines (see
        // its start route) so the matchmaker can tell it from anything else.
        const context = (e as { context?: { code?: string, stage?: string } }).context;
        const failure = context?.code === "connection_failed"
          ? { stage: context.stage as NonNullable<MatchStatusEvent["connectionFailure"]>["stage"] }
          : undefined;
        setPhase("error", (e as Error).message, failure);
      });

    return () => {
      cancelled = true;
      unsubscribe();
    };
    // Keyed on the relay room: a new session object for the same room (a
    // re-render) must not restart the download.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  return state;
}
