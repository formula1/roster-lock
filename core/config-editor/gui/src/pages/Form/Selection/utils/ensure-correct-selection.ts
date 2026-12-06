import { useEffect } from "react";
import { cloneJSON } from "@roster-lock/utils";

import { EMPTY_ROSTER_NORMAL_SELECTION } from "@roster-lock/shared";
import { useRosterLock } from "../../Contexts/RosterLock";
import { RosterLockV1Config } from "@roster-lock/types";

import { removePiece, updatePiece } from "./update-piece";
import { isStrategyUnselectable } from "./is-unselectable";

export function useEnsureCorrectSelection(){
  const { value: lock, onChange } = useRosterLock();
  useEffect(()=>{
    // undefined removes the piece's selection config
    const updates: Array<[string, RosterLockV1Config["selection"]["piece"][string] | undefined]> = [];

    for(const [pieceType, def] of Object.entries(lock.engine.pieceDefinitions)){
      const selectionConfig = lock.selection.piece[pieceType];
      const isUnselectable = isStrategyUnselectable(def);
      // Mandatory / on-demand pieces are never selected, so they need no
      // selection config at all.
      if(isUnselectable){
        if(pieceType in lock.selection.piece) updates.push([pieceType, undefined]);
        continue;
      }
      if(!selectionConfig || selectionConfig.type === "unselectable"){
        updates.push([pieceType, cloneJSON(EMPTY_ROSTER_NORMAL_SELECTION)]);
        continue;
      }
    }

    if(updates.length === 0) return;
    onChange((prev) =>
      updates.reduce((acc, [pieceType, config]) => (
        config ? updatePiece(acc, pieceType, config) : removePiece(acc, pieceType)
      ), prev)
    );
  }, [lock])
}


