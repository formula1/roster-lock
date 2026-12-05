import { UntrustedScript } from "@roster-lock/types";
import { runLuaScript } from "./run-script";

const LUA_RUNNER: UntrustedScript<any> = {
  name: "lua",
  runtimeVersion: 1,
  extensions: [".lua"],
  directoryFile: ["init.lua"],
  runScript: runLuaScript,
  exportConfig: (config)=>(config)
}

export default LUA_RUNNER;
