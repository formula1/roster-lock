import { RosterLockV1Config, RosterLockV1Draft } from "@roster-lock/types";
import { cloneJSON } from "@roster-lock/utils";

export const EMPTY_ROSTER_LOCK: RosterLockV1Config = {
  configIdentity: { namespace: "roster-lock", purpose: "lock", version: 1 },
  author: "",
  title: "",
  version: "0.0.0",
  engine: { name: "", version: "", pieceDefinitions: {} },
  rosters: {},
  selection: { piece: {}, globalValidation: [], scriptDictionary: {}, },
  pieceMeta: {},
}

export const EMPTY_ROSTER_DRAFT: RosterLockV1Draft = {
  configIdentity: { namespace: "roster-lock", purpose: "draft", version: 1 },
  previousLock: cloneJSON(EMPTY_ROSTER_LOCK),
  stagedLock: cloneJSON(EMPTY_ROSTER_LOCK),
  draft: {
    rosterPieceInfo: {},
    selectionScriptInfo: {},
  }
};

import {
  SelectionGameControlledConfig,
  SelectionNormalConfig,
  SelectionPreselectedConfig,
  SelectionUnselectableConfig,
  SelectionPieceMeta,
  JSONShallowObject,
} from "@roster-lock/types";
export const EMPTY_ROSTER_GAME_SELECTION: SelectionGameControlledConfig = {
  type: "game-controlled",
}

export const EMPTY_ROSTER_NORMAL_SELECTION: SelectionNormalConfig = {
  type: "normal",
  validation: {
    count: "*",
    unique: false,
    banList: [],
    customValidation: []
  },
  mergeAlgorithm: void 0
}

export const EMPTY_ROSTER_PRESELECTED_SELECTION: SelectionPreselectedConfig = {
  type: "preselected",
  pieces: []
}

export const EMPTY_ROSTER_UNSELECTABLE_SELECTION: SelectionUnselectableConfig = {
  type: "unselectable",
}

export const EMPTY_PIECE_META: SelectionPieceMeta<JSONShallowObject> = {
  schema: {},
  defaultMeta: {},
  values: {},
}

// Brings each piece type's selection config in line with its engine
// selectionStrategy, the same way the editor GUI does as you edit: mandatory
// and on-demand pieces get the "unselectable" placeholder, and shared or
// personal pieces with no config (or the placeholder) get an empty "normal"
// config to fill in. Real configs on selectable pieces are left alone.
// Editing tools call this after changing a strategy, so the lock still
// passes the selectionMatchesStrategy check.
export function fitSelectionToStrategies(lock: RosterLockV1Config): RosterLockV1Config {
  const piece = { ...lock.selection.piece };
  for(const [pieceType, definition] of Object.entries(lock.engine.pieceDefinitions)){
    const unselectable = definition.selectionStrategy === "mandatory" || definition.selectionStrategy === "on demand";
    const current = piece[pieceType];
    if(unselectable){
      if(current?.type !== "unselectable") piece[pieceType] = cloneJSON(EMPTY_ROSTER_UNSELECTABLE_SELECTION);
    } else if(!current || current.type === "unselectable"){
      piece[pieceType] = cloneJSON(EMPTY_ROSTER_NORMAL_SELECTION);
    }
  }
  return { ...lock, selection: { ...lock.selection, piece } };
}
