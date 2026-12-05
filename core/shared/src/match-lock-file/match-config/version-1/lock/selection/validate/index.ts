import { RosterLockV1Config } from "@roster-lock/types";

import { validateNormal } from "./selections/normal";
import { validatePreselected } from "./selections/preselected";

import { validateUntrustedScript } from "./script";
import { validateSelectionStrategies } from "../caster-json-schema/strategy";

export function validateSelectionConfig(
  selectionConfig: RosterLockV1Config["selection"],
  config: RosterLockV1Config
){
  validateSelectionStrategies(selectionConfig.piece, config);
  for(const [pieceType, selection] of Object.entries(selectionConfig.piece)){
    switch(selection.type){
      case "preselected":
        validatePreselected(selection.pieces, pieceType, config);
        break;
      case "normal":
        validateNormal(selection, pieceType, config);
        break;
      case "game-controlled":
        break;
      case "unselectable":
        break;
    }
  }
  if(selectionConfig.globalValidation){
    for(const script of selectionConfig.globalValidation){
      validateUntrustedScript(script, config);
    }
  }
}

