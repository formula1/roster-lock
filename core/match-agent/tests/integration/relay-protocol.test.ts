import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { SIGNATURE_ASYMMETRIC } from "@roster-lock/utils";
import {
  RosterLockV1Config, RosterLockV1SyncDLRequestClientToAgent, GameControlledSelections, SelectedPiece, UserSelection,
} from "@roster-lock/types";
import {
  RelayHarness, CONFORMANCE_CONFIG, generateMachineDef, registerMatchmaker, createRoom, MachineDef,
} from "@roster-lock/relay-conformance";
import { exchangeAndDownloadSelections } from "../../src/handle-room/version-1/room-handler-bridge/exchange-and-download-selections";
import { FakeFolderDB } from "./helpers/fakeFolderDB";
import { FakePluginManager } from "./helpers/fakePluginRuntime";
import { createSingleHostHarness } from "./helpers/relayHarness";
import { makeLockConfig } from "./helpers/lockConfig";
import { assertLocalPlayerIndexes } from "../../src/handle-room/version-1/room-handler-bridge/steps";

// A schema-valid RosterLockV1Config with zero piece types. runSelection
// (core/shared/.../validate-select) iterates config.engine.pieceDefinitions -
// empty means it resolves to an empty FinalSelection without ever calling
// runUntrustedScript, and handleDownloads then iterates that empty
// FinalSelection without ever touching fileDB. That's what lets this test
// drive match-agent's *real* relay-facing client - the actual signing,
// fetch, WebSocket, MessageBridge, encryption, and step state machine - while
// staying entirely out of match-agent's plugin/download machinery, which
// already has its own coverage (e.g. piece-ensure-ws.test.ts).
const EMPTY_LOCK_CONFIG: RosterLockV1Config = {
  configIdentity: { namespace: "roster-lock", purpose: "lock", version: 1 },
  author: "match-agent-conformance",
  title: "match-agent-conformance-empty-config",
  version: "1.0.0",
  engine: { name: "conformance-engine", version: "1.0.0", pieceDefinitions: {} },
  rosters: {},
  selection: { piece: {}, globalValidation: [], scriptDictionary: {} },
  pieceMeta: {},
};

// The room protocol has every machine decrypt every other machine's
// contribution (steps.ts's "all-decryption-for-user-final"), so both sides
// of this test must submit genuine ciphertext - @roster-lock/relay-conformance's
// wireHonestMachine deliberately returns fixed placeholder strings instead
// (it exists to prove the *relay* drives the protocol correctly without
// caring about payload contents), which the real client would then try to
// decrypt as if they were real. So this test pairs two real match-agent
// clients against each other over a real relay, rather than a real client
// against that fake one.
async function buildRoomRequest(
  baseUrl: string, roomId: string, machine: MachineDef,
  overrides: Partial<Pick<
    RosterLockV1SyncDLRequestClientToAgent, "rosterConfig" | "playerSelections" | "gameControlledSelections"
  >> = {},
): Promise<RosterLockV1SyncDLRequestClientToAgent> {
  const timestamp = Date.now();
  const signature = await SIGNATURE_ASYMMETRIC.createSignature(machine.keys.privateSigningKey, {
    service: "room-ws",
    roomId,
    publicKey: machine.keys.publicVerificationKey,
    timestamp,
  });
  return {
    relay: { url: baseUrl, roomId },
    machine: { timestamp, publicKey: machine.keys.publicVerificationKey, signature },
    rosterConfig: EMPTY_LOCK_CONFIG,
    playerSelections: { 0: {} },
    ...overrides,
  };
}

// makeLockConfig's "character" (a personal piece type requiring a mandatory
// weapon), switched to game-controlled - the game picks every player's
// character itself, like a pick/ban phase, and hands the result in.
function makeGameControlledLockConfig(): RosterLockV1Config {
  const config = makeLockConfig();
  config.selection.piece.character = { type: "game-controlled" };
  return config;
}

const HERO: SelectedPiece = {
  id: "hero-1",
  required: { weapon: { mandatory: [{ id: "sword-1", required: {} }], selectable: [] } },
};

// A room's outcome as one settled value - a failed room can reject with
// either an Error (socket closed with a reason) or the relay's raw "error"
// event string, depending on which arrives first.
async function settle<T>(promise: Promise<T>){
  try {
    return { ok: true as const, value: await promise };
  }catch(e){
    return { ok: false as const, reason: e instanceof Error ? e.message : String(e) };
  }
}

// Proves a real relay-server (single-host) and match-agent's real client
// (exchangeAndDownloadSelections/bindStepsToBridge) actually agree on the
// room protocol end to end - real signing, fetch, WebSocket, MessageBridge,
// encryption, and step state machine, driven against a real relay process.
describe("match-agent real client vs a real single-host relay", () => {
  let harness: RelayHarness;
  let baseUrl: string;

  beforeAll(async () => {
    harness = createSingleHostHarness();
    // Unpinned: plugin pinning has its own tests (plugin-pin.test.ts).
    ({ baseUrl } = await harness.start({ ...CONFORMANCE_CONFIG, pluginManifestCommit: undefined }));
  }, 60_000);

  async function newMatchmaker(){
    const loginRes = await fetch(`${baseUrl}/api/v1/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(CONFORMANCE_CONFIG.initialAdmin),
    });
    const { token: adminToken } = await loginRes.json() as { token: string };
    return registerMatchmaker(baseUrl, adminToken, `match-agent-conformance-${Math.random().toString(36).slice(2)}`);
  }

  // Two real machines in one room, each with its own request overrides.
  async function runTwoMachineRoom(
    overrides: (machine: MachineDef, machines: [MachineDef, MachineDef])=>Parameters<typeof buildRoomRequest>[3],
  ){
    const matchmakerKeys = await newMatchmaker();
    const machines: [MachineDef, MachineDef] = [
      await generateMachineDef("machine-a", "Machine A"),
      await generateMachineDef("machine-b", "Machine B"),
    ];
    const roomId = await createRoom(baseUrl, matchmakerKeys, machines);
    const fileDBs = machines.map(()=>new FakeFolderDB());
    const results = await Promise.all(machines.map(async (machine, i) => {
      const roomRequest = await buildRoomRequest(baseUrl, roomId, machine, overrides(machine, machines));
      return settle(exchangeAndDownloadSelections(fileDBs[i], new FakePluginManager(), roomRequest));
    }));
    return { machines, results, fileDBs };
  }

  function playerIdsOf(machines: Array<MachineDef>){
    return machines.map((machine)=>`${machine.keys.publicVerificationKey}:0`);
  }

  it("machines agreeing on a game-controlled personal selection converge on it", async () => {
    const lock = makeGameControlledLockConfig();
    const { machines, results, fileDBs } = await runTwoMachineRoom((_machine, all) => ({
      rosterConfig: lock,
      gameControlledSelections: {
        character: Object.fromEntries(playerIdsOf(all).map((playerId)=>[playerId, [HERO]])),
      } satisfies GameControlledSelections,
    }));

    const expected = {
      character: {
        type: "personal",
        value: Object.fromEntries(playerIdsOf(machines).map((playerId)=>[playerId, [HERO]])),
      },
    };
    for(const result of results){
      expect(result.ok).toBe(true);
      if(!result.ok) continue;
      expect(result.value.finalSelection).toEqual(expected);
    }
    // The game-controlled picks drive downloads like any other selection,
    // nested mandatory requirement included.
    for(const fileDB of fileDBs){
      expect(fileDB.calls).toEqual(expect.arrayContaining([
        { pieceType: "character", pieceId: "hero-1" },
        { pieceType: "weapon", pieceId: "sword-1" },
      ]));
    }
  }, 20_000);

  it("machines disagreeing on a game-controlled selection fail the room", async () => {
    const lock = makeGameControlledLockConfig();
    const { results } = await runTwoMachineRoom((machine, all) => {
      const [playerA, playerB] = playerIdsOf(all);
      const isA = machine === all[0];
      return {
        rosterConfig: lock,
        gameControlledSelections: {
          // Machine B believes player B didn't pick anything.
          character: { [playerA]: [HERO], [playerB]: isA ? [HERO] : [] },
        },
      };
    });
    for(const result of results){
      expect(result.ok).toBe(false);
      if(result.ok) continue;
      expect(result.reason).toContain("Final Selection Mismatch");
    }
  }, 20_000);

  it("a lock with a game-controlled piece fails without gameControlledSelections", async () => {
    const lock = makeGameControlledLockConfig();
    const { results } = await runTwoMachineRoom(() => ({ rosterConfig: lock }));
    for(const result of results){
      expect(result.ok).toBe(false);
      if(result.ok) continue;
      expect(result.reason).toContain("Missing selections for character");
    }
  }, 20_000);

  it("a machine whose player indexes aren't 0..playerCount-1 fails the room", async () => {
    const { results } = await runTwoMachineRoom((machine, all) => ({
      // playerCount is 1, so the only valid key is "0".
      playerSelections: (machine === all[0] ? { 1: {} } : { 0: {} }) as Record<number, UserSelection>,
    }));
    for(const result of results){
      expect(result.ok).toBe(false);
      if(result.ok) continue;
      expect(result.reason).toContain("Invalid Player Indexes");
    }
  }, 20_000);

  afterAll(async () => {
    await harness.stop();
  });

  it("two real machines converge on an empty final selection", async () => {
    const loginRes = await fetch(`${baseUrl}/api/v1/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(CONFORMANCE_CONFIG.initialAdmin),
    });
    const { token: adminToken } = await loginRes.json() as { token: string };

    const matchmakerKeys = await registerMatchmaker(baseUrl, adminToken, "match-agent-conformance");
    const machineA = await generateMachineDef("machine-a", "Machine A");
    const machineB = await generateMachineDef("machine-b", "Machine B");

    const roomId = await createRoom(baseUrl, matchmakerKeys, [machineA, machineB]);

    const [resultA, resultB] = await Promise.all([machineA, machineB].map(async (machine) => {
      const roomRequest = await buildRoomRequest(baseUrl, roomId, machine);
      return exchangeAndDownloadSelections(new FakeFolderDB(), new FakePluginManager(), roomRequest);
    }));

    expect(resultA.finalSelection).toEqual({});
    expect(resultA.downloadResults).toEqual({});
    expect(resultB.finalSelection).toEqual({});
    expect(resultB.downloadResults).toEqual({});
  }, 20_000);
});

describe("assertLocalPlayerIndexes", () => {
  it("accepts exactly 0..n-1 in any order", () => {
    expect(()=>assertLocalPlayerIndexes([])).not.toThrow();
    expect(()=>assertLocalPlayerIndexes(["0"])).not.toThrow();
    expect(()=>assertLocalPlayerIndexes(["1", "0", "2"])).not.toThrow();
  });
  it("rejects gaps, duplicates and other spellings", () => {
    for(const keys of [["1"], ["0", "2"], ["0", "0"], ["00"], ["-0"], ["0.0"], ["0", "1.0"]]){
      expect(()=>assertLocalPlayerIndexes(keys)).toThrow("Invalid Player Indexes");
    }
  });
});
