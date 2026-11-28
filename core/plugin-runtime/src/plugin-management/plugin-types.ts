import {
  UntrustedScript, UntrustedConfig, ArchiveHandler, Decompressor, ProtocolHandler, PieceSelectionSortPlugin,
  AnyGameLauncherPlugin,
} from "@roster-lock/types";

export type PluginType = (
  | "dl-protocol" | "dl-compression" | "dl-archive"
  | "untrusted-script" | "untrusted-config"
  | "piece-selection-sort"
  | "game-launcher"
);

export const PLUGIN_TYPES = new Set<PluginType>([
  "dl-protocol", "dl-compression", "dl-archive",
  "untrusted-script", "untrusted-config",
  "piece-selection-sort",
  "game-launcher"
]);

export type PluginTypeMap = {
  "dl-protocol": ProtocolHandler;
  "dl-compression": Decompressor;
  "dl-archive": ArchiveHandler;
  "untrusted-script": UntrustedScript<any>;
  "untrusted-config": UntrustedConfig
  "piece-selection-sort": PieceSelectionSortPlugin;
  "game-launcher": AnyGameLauncherPlugin;
};

export const PLUGIN_TYPE_VALIDATORS: Record<PluginType, (p: Record<string, unknown>) => boolean> = {
  "dl-protocol": (p) =>{
    if(typeof p.name !== "string") return false;
    if(typeof p.validateURL !== "function") return false;
    if(typeof p.download !== "function") return false;
    return true;
  },
  "dl-compression": (p) =>{
    if(typeof p.name !== "string") return false;
    if(!isStringArray(p.extensions)) return false;
    if(typeof p.decompress !== "function") return false;
    return true;

  },
  "dl-archive": (p) =>{
    if(typeof p.name !== "string") return false;
    if(!isStringArray(p.extensions)) return false;
    if(typeof p.extractFiles !== "function") return false;
    return true;
  },
  "untrusted-script": (p) =>{
    if(typeof p.name !== "string") throw new Error("\"name\" should be a string");
    if(!isStringArray(p.extensions)) throw new Error("\"extensions\" should be a string[]");
    if(!isStringArray(p.directoryFile)) throw new Error("\"directoryFile\" should be a string[]");
    if(typeof p.runScript !== "function") throw new Error("\"runScript\" should be a function");
    return true;
  },
  "untrusted-config": (p) =>{
    if(typeof p.name !== "string") throw new Error("\"name\" should be a string");
    if(!isStringArray(p.extensions)) throw new Error("\"extensions\" should be a string[]");
    if(typeof p.runConfig !== "function") throw new Error("\"runConfig\" should be a function");
    return true;
  },
  "piece-selection-sort": (p) =>{
    if(typeof p.name !== "string") throw new Error("\"name\" should be a string");
    if(typeof p.publicInfo !== "object" || p.publicInfo === null) throw new Error("\"publicInfo\" should be an object");
    const publicInfo = p.publicInfo as Record<string, unknown>;
    if(typeof publicInfo.title !== "string") throw new Error("\"publicInfo.title\" should be a string");
    if(typeof publicInfo.description !== "string") throw new Error("\"publicInfo.description\" should be a string");
    if(typeof p.sortPieces !== "function") throw new Error("\"sortPieces\" should be a function");
    if(typeof p.handleFullSelection !== "function") throw new Error("\"handleFullSelection\" should be a function");
    if(typeof p.handleGameComplete !== "function") throw new Error("\"handleGameComplete\" should be a function");
    return true;
  },
  "game-launcher": (p) =>{
    if(typeof p.name !== "string") throw new Error("\"name\" should be a string");
    if(typeof p.publicInfo !== "object" || p.publicInfo === null) throw new Error("\"publicInfo\" should be an object");
    const publicInfo = p.publicInfo as Record<string, unknown>;
    if(typeof publicInfo.title !== "string") throw new Error("\"publicInfo.title\" should be a string");
    if(typeof publicInfo.description !== "string") throw new Error("\"publicInfo.description\" should be a string");
    if(!Array.isArray(publicInfo.supportedPlatforms)){
      throw new Error("\"publicInfo.supportedPlatforms\" should be an array of { platform, arch }");
    }
    if(typeof p.canSupport !== "function") throw new Error("\"canSupport\" should be a function");
    const modes = p.supportedConnectionModes;
    if(typeof modes !== "object" || modes === null || Array.isArray(modes)){
      throw new Error("\"supportedConnectionModes\" should be a record of coordinator type to connection mode");
    }
    for(const [type, mode] of Object.entries(modes as Record<string, unknown>)){
      const m = mode as Record<string, unknown> | null;
      if(typeof m !== "object" || m === null) throw new Error(`"supportedConnectionModes.${type}" should be an object`);
      if(typeof m.title !== "string") throw new Error(`"supportedConnectionModes.${type}.title" should be a string`);
      if(typeof m.description !== "string") throw new Error(`"supportedConnectionModes.${type}.description" should be a string`);
      if(typeof m.userArgs !== "object" || m.userArgs === null){
        throw new Error(`"supportedConnectionModes.${type}.userArgs" should be a JSON Schema (use {} if it takes none)`);
      }
      if(!("defaultArgs" in m)) throw new Error(`"supportedConnectionModes.${type}.defaultArgs" should be set`);
      if(typeof m.testConnection !== "undefined" && typeof m.testConnection !== "function"){
        throw new Error(`"supportedConnectionModes.${type}.testConnection" should be a function when set`);
      }
    }
    if(typeof p.engineSha !== "string") throw new Error("\"engineSha\" should be a string");
    if(typeof p.gameConfigSchema === "undefined") throw new Error("\"gameConfigSchema\" should be set (use {} if the game takes no shared config)");
    if(typeof p.localConfigSchema === "undefined") throw new Error("\"localConfigSchema\" should be set (use {} if the game takes no per-machine config)");
    if(typeof p.getLocalVersion !== "function") throw new Error("\"getLocalVersion\" should be a function");
    if(typeof p.getSupportedVersion !== "function") throw new Error("\"getSupportedVersion\" should be a function");
    if(typeof p.getBinary !== "undefined" && typeof p.getBinary !== "function"){
      throw new Error("\"getBinary\" should be a function when set");
    }
    if(typeof p.startGame !== "function") throw new Error("\"startGame\" should be a function");
    return true;
  },
};

function isStringArray(v: unknown){
  if(!Array.isArray(v)) return false;
  for(const item of v)
    if(typeof item !== "string") return false;
  return true;
}
