import { inspect } from "util";
import { RosterLockV1Config, PieceType, UntrustedScript, ScriptStarter } from "@roster-lock/types";
import { ScriptGlobals } from "@roster-lock/types";
import { MultiSeedPRNG } from "./random";
import { AvailablePieces } from "./available-pieces";
import { createPieceMetaGetter } from "./get-piece-meta";
import { createRequireScript, ParsedConfigs } from "./require-script";
export { parseScriptConfigs, resolveScriptPath, canonicalScriptPath, ScriptImportError } from "./require-script";
export type { ParsedConfigs } from "./require-script";

export function getScriptGlobals<ScriptModule>(
  { config, randomSeeds, purpose, debugLog }: ScriptStarter,
  scriptType: UntrustedScript<any>,
  // From parseScriptConfigs - config files parsed up front, so require stays synchronous.
  configs: ParsedConfigs,
): ScriptGlobals<ScriptModule> {
  const scripts = config.selection.scriptDictionary;
  const availablePieces = new AvailablePieces(config);
  const { pieceType, seeds } = (()=>{
    if(purpose.type === "piece-user-validation"){
      return {
        pieceType: purpose.pieceType,
        seeds: ["validation", purpose.pieceType, purpose.userId],
      };
    }
    if(purpose.type === "piece-merge"){
      return {
        pieceType: purpose.pieceType,
        seeds: ["merge", purpose.pieceType],
      };
    }
    if(purpose.type === "global-validation"){
      return {
        pieceType: undefined,
        seeds: ["global-validation"],
      };
    }
    throw new Error("Unknown Purpose");
  })();
  const allowedPieces = getAllowedPieces(config, pieceType);
  randomSeeds.sort();
  const rng = new MultiSeedPRNG(seeds.concat(randomSeeds));
  const requireScript = createRequireScript(scripts, scriptType, configs);
  return {
    randomFloat: ()=>rng.nextFloat(),
    randomInt: (min: number, max: number)=>rng.nextInt(min, max),
    shuffleIndexes: (length: number, startOffset: number = 0)=>rng.shuffleIndexes(length, startOffset),
    getPieceMeta: createPieceMetaGetter(config, allowedPieces),
    getAvailablePieces: (p: PieceType)=>{
      if(!allowedPieces.has(p)) return [];
      return availablePieces.get(p);
    },
    requireScript,
    log(...args: any[]){
      if(!debugLog) return;
      debugLog.push(args.map(a => inspect(a, { depth: 4, compact: true })).join(" "));
    }
  };
}

/*
  We can make it so that in a script, the writer only has access to relevent piece meta
  For example, if a piece type requires another piece type, the writer has access to both piece types
  If a piece type doesn't require another piece type, the writer does not have access to that piece type's meta

  This may be overkill but we can do it for now
  */

function getAllowedPieces(
  config: RosterLockV1Config,
  pieceType?: PieceType,
){
  if(pieceType) return getAllowedPiecesAndRequired(config, pieceType);
  const allowedPieces = new Set<PieceType>();
  for(const pieceType of Object.keys(config.engine.pieceDefinitions)){
    allowedPieces.add(pieceType);
  }
  return allowedPieces;
}

function getAllowedPiecesAndRequired(
  config: RosterLockV1Config,
  pieceType: PieceType,
  allowedPieces: Set<PieceType> = new Set()
){
  allowedPieces.add(pieceType);
  const pieceDefinition = config.engine.pieceDefinitions[pieceType];
  for(const requiredPieceType of pieceDefinition.requires){
    getAllowedPiecesAndRequired(config, requiredPieceType, allowedPieces);
  }
  return allowedPieces;
}
