import { fileExtension } from "@roster-lock/utils";
import { RosterLockV1Config, UntrustedConfig, UntrustedScript, RequiredSource } from "@roster-lock/types";

type ScriptDictionary = RosterLockV1Config["selection"]["scriptDictionary"];

export class ScriptImportError extends Error {
  constructor(
    public readonly importPath: string,
    public readonly fromPath: string,
    cause: unknown,
  ) {
    const causeMessage = cause instanceof Error ? cause.message : String(cause);
    super(`Cannot import "${importPath}" from "${fromPath}": ${causeMessage}`);
    this.name = "ScriptImportError";
  }
}

// Script dictionary keys are paths relative to the lock's script root, "/"
// separated ("lib/limits.lua"). Older keys may carry a leading "/" or "./",
// and Windows-authored ones backslashes - all of those name the same file.
export function canonicalScriptPath(key: string): string {
  return key.replace(/\\/g, "/").replace(/^(\.?\/)+/, "");
}

// Resolves `target` as written in a require/import in the script at
// `fromPath`, inside the dictionary's own root. It never touches the real
// filesystem or the process's working directory. A leading "/" means the
// dictionary root; ".." can't climb above it.
export function resolveScriptPath(
  dictionary: ScriptDictionary,
  scriptType: Pick<UntrustedScript<any>, "extensions" | "directoryFile">,
  fromPath: string,
  target: string,
): string {
  const keys = new Map(Object.keys(dictionary).map((key) => [canonicalScriptPath(key), key]));
  const normalizedTarget = target.replace(/\\/g, "/");
  if(!normalizedTarget) throw new ScriptImportError(target, fromPath, "Empty path");

  const segments = normalizedTarget.startsWith("/")
    ? []
    : canonicalScriptPath(fromPath).split("/").slice(0, -1);
  for(const segment of normalizedTarget.split("/")){
    if(segment === "" || segment === ".") continue;
    if(segment === ".."){
      if(segments.length === 0){
        throw new ScriptImportError(target, fromPath, "Path climbs above the script root");
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  const base = segments.join("/");

  const candidates = [
    base,
    ...scriptType.extensions.map((extension) => base + extension),
    ...scriptType.directoryFile.map((file) => base ? `${base}/${file}` : file),
  ];
  for(const candidate of candidates){
    if(candidate && keys.has(candidate)) return candidate;
  }
  throw new ScriptImportError(target, fromPath, "Script Not Found");
}

// Config files (json, json5, ...) are parsed once, before the script runs,
// so requireScript can stay synchronous. A config that fails to parse only
// fails the script that requires it.
export type ParsedConfigs = Map<string, { ok: true, value: unknown } | { ok: false, error: string }>;

export async function parseScriptConfigs(
  dictionary: ScriptDictionary,
  scriptType: Pick<UntrustedScript<any>, "extensions">,
  untrustedConfigs: Array<UntrustedConfig>,
): Promise<ParsedConfigs> {
  const parsed: ParsedConfigs = new Map();
  await Promise.all(Object.entries(dictionary).map(async ([key, { content }]) => {
    const extension = fileExtension(key);
    if(!extension || scriptType.extensions.includes(extension)) return;
    const handler = untrustedConfigs.find((config) => config.extensions.includes(extension));
    if(!handler) return;
    try {
      parsed.set(canonicalScriptPath(key), { ok: true, value: await handler.runConfig(content) });
    }catch(e){
      parsed.set(canonicalScriptPath(key), { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }));
  return parsed;
}

export function createRequireScript(
  dictionary: ScriptDictionary,
  scriptType: Pick<UntrustedScript<any>, "extensions" | "directoryFile">,
  configs: ParsedConfigs,
){
  const contentByPath = new Map(Object.entries(dictionary).map(([key, { content }]) => [canonicalScriptPath(key), content]));
  return function requireScript(target: string, fromPath: string): RequiredSource {
    const path = resolveScriptPath(dictionary, scriptType, fromPath, target);
    const extension = fileExtension(path);
    if(extension && scriptType.extensions.includes(extension)){
      return { type: "script", path, content: contentByPath.get(path)! };
    }
    const config = configs.get(path);
    if(!config){
      const supported = Array.from(new Set([
        ...scriptType.extensions,
        ...Array.from(configs.keys()).map((key) => fileExtension(key)).filter(Boolean),
      ]));
      throw new ScriptImportError(target, fromPath,
        `Unsupported extension "${extension}", supports: ${JSON.stringify(supported)}`
      );
    }
    if(!config.ok) throw new ScriptImportError(target, fromPath, config.error);
    return { type: "config", path, value: config.value };
  };
}
