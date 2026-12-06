import { RosterLockV1Config } from "@roster-lock/types";
import { defineKeyword } from "../../../../../util-types/json-schema";

type PieceSelections = RosterLockV1Config["selection"]["piece"];

// Each piece type's selection config has to fit its engine selectionStrategy:
// - "mandatory" / "on demand" pieces are never selected, so they have no
//   selection config (the editor leaves it empty); the legacy "unselectable"
//   placeholder is still accepted.
// - "shared" / "personal" pieces are selected, so they need a real one
//   (runSelection throws "Missing selection config" otherwise), and it can't
//   be "unselectable".
export function validateSelectionStrategies(
  pieceSelections: PieceSelections,
  config: RosterLockV1Config,
){
  const pieceDefinitions = config.engine.pieceDefinitions;
  for(const [pieceType, selection] of Object.entries(pieceSelections)){
    const pieceDefinition = pieceDefinitions[pieceType];
    if(!pieceDefinition){
      throw new Error(`Selection config for ${pieceType}, which is not defined in the engine`);
    }
    const strategy = pieceDefinition.selectionStrategy;
    const isSelected = strategy === "shared" || strategy === "personal";
    if(isSelected && selection.type === "unselectable"){
      throw new Error(`${pieceType} is ${strategy}, so its selection can't be unselectable`);
    }
    if(!isSelected && selection.type !== "unselectable"){
      throw new Error(`${pieceType} is ${strategy}, so its selection must be unselectable or absent`);
    }
  }
  for(const [pieceType, pieceDefinition] of Object.entries(pieceDefinitions)){
    const strategy = pieceDefinition.selectionStrategy;
    if(strategy !== "shared" && strategy !== "personal") continue;
    if(!(pieceType in pieceSelections)){
      throw new Error(`${pieceType} is ${strategy} but has no selection config`);
    }
  }
}

export const selectionStrategySchemaValidator = defineKeyword({
  keyword: "selectionMatchesStrategy",
  type: "object",
  validate: function(
    pieceSelections: PieceSelections,
    config: RosterLockV1Config,
  ){
    validateSelectionStrategies(pieceSelections, config);
  }
});
