import { ScriptStarter } from "@roster-lock/types";
import { getUntrustedScriptByFileExtension } from "./get-by-extension";
import { getScriptGlobals, parseScriptConfigs, canonicalScriptPath } from "./globals";
import { fileExtension } from "@roster-lock/utils";

import { getPluginModulesOfType } from "../plugin-management"

export { ScriptStarter };
export async function runUntrustedScript(
  pluginDir: string,
  scriptStarter: ScriptStarter,
) {
  const entryScriptPath = scriptStarter.entryScript.src;
  const script = scriptStarter.config.selection.scriptDictionary[entryScriptPath];
  if(!script){
    throw new Error("Missing entry script " + entryScriptPath);
  }
  const [untrustedScripts, untrustedConfigs] = await Promise.all([
    getPluginModulesOfType(pluginDir, "untrusted-script"),
    getPluginModulesOfType(pluginDir, "untrusted-config")
  ])
  const runner = getUntrustedScriptByFileExtension(entryScriptPath, untrustedScripts);
  if(!runner){
    throw new Error("Cannot run script of type " + fileExtension(entryScriptPath));
  }
  const configs = await parseScriptConfigs(
    scriptStarter.config.selection.scriptDictionary, runner, untrustedConfigs
  );
  const globals = getScriptGlobals(scriptStarter, runner, configs);
  return await runner.runScript(
    globals,
    scriptStarter.purpose,
    script.content,
    scriptStarter.entryScript.method || "main",
    canonicalScriptPath(entryScriptPath),
  );
}

export class ScriptError extends Error {
  constructor(e: unknown){
    const message = (
      typeof e === "string" ? e :
      e instanceof Error ? e.message :
      "Unknown Error"
    );
    super(message)
  }
}
