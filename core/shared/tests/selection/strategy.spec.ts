import { describe, it, expect } from "vitest";
import { cloneJSON } from "@roster-lock/utils";
import { RosterLockV1Config } from "@roster-lock/types";

import { ROSTERLOCK_V1_CASTER_JSONSCHEMA } from "../../src/match-lock-file/match-config/version-1/lock/index.js";
import { ROSTERLOCK_V1_DRAFT_CASTER_JSONSCHEMA } from "../../src/match-lock-file/match-config/version-1/draft/index.js";
import { EMPTY_ROSTER_LOCK, fitSelectionToStrategies } from "../../src/match-lock-file/match-config/version-1/usage/empty-configs.js";

type Strategy = RosterLockV1Config["engine"]["pieceDefinitions"][string]["selectionStrategy"];

function lockWith(strategy: Strategy, selection?: RosterLockV1Config["selection"]["piece"][string]){
  const lock = cloneJSON(EMPTY_ROSTER_LOCK);
  lock.engine.pieceDefinitions["stage"] = {
    selectionStrategy: strategy, requires: [], pathVariables: [], assets: [],
  };
  lock.rosters["stage"] = [];
  if(selection) lock.selection.piece["stage"] = selection;
  return lock;
}

function errorsOf(lock: RosterLockV1Config){
  const result = ROSTERLOCK_V1_CASTER_JSONSCHEMA.safeCast(lock);
  if(result.valid) return [];
  return result.error.map((e) => e.message ?? "");
}

const NORMAL = {
  type: "normal" as const,
  validation: { count: 1, unique: false, banList: [], customValidation: [] },
};

describe("selection config must fit the engine's selectionStrategy", () => {
  for(const strategy of ["mandatory", "on demand"] as const){
    it(`accepts a ${strategy} piece with an unselectable or absent selection`, () => {
      expect(errorsOf(lockWith(strategy, { type: "unselectable" }))).toEqual([]);
      expect(errorsOf(lockWith(strategy))).toEqual([]);
    });
    it(`rejects a ${strategy} piece with a real selection config`, () => {
      expect(errorsOf(lockWith(strategy, { type: "game-controlled" })).join("\n"))
        .toMatch(/must be unselectable or absent/);
    });
  }

  for(const strategy of ["shared", "personal"] as const){
    it(`accepts a ${strategy} piece with a real selection config`, () => {
      expect(errorsOf(lockWith(strategy, { type: "game-controlled" }))).toEqual([]);
      expect(errorsOf(lockWith(strategy, NORMAL))).toEqual([]);
    });
    it(`rejects a ${strategy} piece marked unselectable`, () => {
      expect(errorsOf(lockWith(strategy, { type: "unselectable" })).join("\n"))
        .toMatch(/can't be unselectable/);
    });
    it(`rejects a ${strategy} piece with no selection config`, () => {
      expect(errorsOf(lockWith(strategy)).join("\n")).toMatch(/has no selection config/);
    });
  }

  it("rejects a selection config for a piece type the engine doesn't define", () => {
    const lock = lockWith("mandatory");
    lock.selection.piece["ghost"] = { type: "unselectable" };
    expect(errorsOf(lock).join("\n")).toMatch(/not defined in the engine/);
  });

  it("doesn't apply to drafts", () => {
    // A draft is work in progress, so the editor can save one mid-edit.
    const draft = {
      configIdentity: { namespace: "roster-lock", purpose: "draft", version: 1 },
      previousLock: lockWith("shared", NORMAL),
      stagedLock: lockWith("shared", { type: "unselectable" }),
      draft: { rosterPieceInfo: {}, selectionScriptInfo: {} },
    };
    const result = ROSTERLOCK_V1_DRAFT_CASTER_JSONSCHEMA.safeCast(draft);
    expect(result.valid ? [] : result.error.map((e) => e.message)).toEqual([]);
  });
});

describe("fitSelectionToStrategies", () => {
  it("leaves mandatory and on-demand pieces with no selection config", () => {
    for(const strategy of ["mandatory", "on demand"] as const){
      for(const fitted of [
        fitSelectionToStrategies(lockWith(strategy)),
        fitSelectionToStrategies(lockWith(strategy, NORMAL)),
        fitSelectionToStrategies(lockWith(strategy, { type: "unselectable" })),
      ]){
        expect("stage" in fitted.selection.piece).toBe(false);
        expect(errorsOf(fitted)).toEqual([]);
      }
    }
  });

  it("gives shared and personal pieces an empty normal config in place of a missing one or the placeholder", () => {
    for(const strategy of ["shared", "personal"] as const){
      for(const fitted of [fitSelectionToStrategies(lockWith(strategy)), fitSelectionToStrategies(lockWith(strategy, { type: "unselectable" }))]){
        expect(fitted.selection.piece["stage"].type).toBe("normal");
        expect(errorsOf(fitted).join("\n")).not.toMatch(/unselectable|no selection config/);
      }
    }
  });

  it("leaves a real config on a selectable piece alone, and doesn't modify its input", () => {
    const lock = lockWith("shared", { type: "game-controlled" });
    const before = JSON.stringify(lock);
    expect(fitSelectionToStrategies(lock).selection.piece["stage"]).toEqual({ type: "game-controlled" });
    expect(JSON.stringify(lock)).toBe(before);
  });
});
