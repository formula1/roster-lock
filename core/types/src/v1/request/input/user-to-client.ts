import { RosterLockV1Config } from "../../lock";

import { UserSelection, GameControlledSelections } from "../shared";

export type RosterLockV1SyncDLRequestUserToClient = {
  version: 1,
  relay: {
    url: string,
    roomId: string,
  },
  machine: {
    machineId: string;
    keys: {
      publicKey: string,
      privateKey: string,
    }
  },
  rosterConfig: RosterLockV1Config,
  // Keyed by local player index on this machine (0-based).
  playerSelections: Record<number, UserSelection>,
  // Required when the lock has any "game-controlled" piece type - see
  // GameControlledSelections. Every machine in the room must pass the same value.
  gameControlledSelections?: GameControlledSelections,
};