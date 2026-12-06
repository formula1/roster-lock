#!/usr/bin/env node

export * from "./handle-room/version-1";

import { join as pathJoin, resolve as pathResolve } from "node:path";
import { mkdir } from "node:fs/promises";
import {
  CONFIG_FILE_NAME, DEFAULT_MATCH_CONIFG, getConfig, setConfig, configExists, resolveConfigFolders, findConfigFile,
} from "./config";
import { generateAuthCode, authMiddleware, validateAuthCode } from "./authentication";
import { corsMiddleware } from "./cors";
import { createEditorV1Router } from "./editor-support";
import { MatchAgentServer } from "./server";
import { createDevClientHandler, createStaticClientHandler } from "./serve-client";
import { program } from "commander";
import { createV1Routers } from "./handle-room/version-1";
import { ensureMainPlugins } from "./handle-room/version-1/plugin-pin";
import { getSQLite3FolderDB } from "./handle-room/version-1/globals/FolderDB";
import { createFileSystemRouter } from "./util-routers/file-system";
import {
  PluginManager, createPluginCommands, syncPluginsToOfficialManifest, DEFAULT_REPO_URL, manifestUrlFromRepo,
} from "@roster-lock/plugin-runtime";


program
  .name("rosterlock-match-agent")
  .description("Runs the match-agent server");

// Resolves the same way `listen` does (sibling config next to the executable,
// falling back to home), so `plugin install` without -d/--plugin-dir lands
// in the folder a mounted USB's config actually points at, instead of
// silently defaulting to plugin-runtime's own ~/roster-lock/plugins.
async function defaultPluginDirFromConfig(): Promise<string> {
  const configFilePath = await findConfigFile();
  const existingConfig = (await configExists(configFilePath)) ? await getConfig(configFilePath) : null;
  return resolveConfigFolders(configFilePath, existingConfig ?? {}).pluginFolder;
}

// Plugin management (install/update/uninstall/list/priority), reused as-is
// from plugin-runtime under its own `plugin` group - mainly here for testing
// convenience, not meant to be the primary way plugins get managed.
const pluginCommand = program
  .command("plugin")
  .description("Manage plugins (install/update/uninstall/list/priority)");
for(const command of createPluginCommands({ getDefaultPluginDir: defaultPluginDirFromConfig })){
  pluginCommand.addCommand(command);
}

program
  .command("listen")
  .description("Runs the match-agent server (leave this running while you play - it can serve multiple games/matches at once)")
  .option("--port <port>", "port to listen on", "58732")
  .option("--auth-code <string>", "authentication code required for access (overrides the config file)")
  .option("--piece-folder <path>", "folder to store downloaded pieces in (overrides the config file)")
  .option("--plugin-folder <path>", "folder to load plugins from (overrides the config file)")
  .option(
    "--roster-lock-folder <path>",
    "folder match-agent-client's roster-lock preview page may browse/read from (overrides the config file)"
  )
  .option(
    "--config-file <path>",
    "config file to read/persist the auth code and folders from " +
    "(defaults to a config next to this executable, falling back to the home directory)"
  )
  .option(
    "--dev",
    "serve the match-agent-client from its Vite dev server (live source, HMR) instead of the prebuilt client/dist",
    false
  )
  .option(
    "--no-plugin-sync",
    "don't install the official plugin versions from the roster-lock repo's main branch before starting " +
    "(e.g. while developing a plugin locally)"
  )
  .action(async (options: {
    port: string, authCode?: string, pieceFolder?: string, pluginFolder?: string, rosterLockFolder?: string,
    configFile?: string, dev: boolean, pluginSync: boolean,
  }) => {
    const port = Number(options.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid port: ${options.port}`);
    }

    const configFilePath = await findConfigFile(options.configFile);
    const existingConfig = (await configExists(configFilePath)) ? await getConfig(configFilePath) : null;

    const authCode = options.authCode || existingConfig?.authCode || generateAuthCode();
    const resolvedFolders = resolveConfigFolders(configFilePath, existingConfig ?? {});
    const pieceFolder = options.pieceFolder ? pathResolve(options.pieceFolder) : resolvedFolders.pieceFolder;
    const pluginFolder = options.pluginFolder ? pathResolve(options.pluginFolder) : resolvedFolders.pluginFolder;
    const rosterLockFolder = options.rosterLockFolder
      ? pathResolve(options.rosterLockFolder) : resolvedFolders.rosterLockFolder;

    // Persist so the auth code stays stable across runs (and a first run
    // against a fresh config writes one out) - keep the config's own
    // relative pieceFolder/pluginFolder/rosterLockFolder untouched so a CLI
    // override on this run doesn't get baked in as this config's permanent
    // setting.
    await setConfig(configFilePath, {
      authCode,
      pieceFolder: existingConfig?.pieceFolder,
      pluginFolder: existingConfig?.pluginFolder,
      rosterLockFolder: existingConfig?.rosterLockFolder,
    });

    await mkdir(pieceFolder, { recursive: true });
    await mkdir(pluginFolder, { recursive: true });
    await mkdir(rosterLockFolder, { recursive: true });

    // Before the plugin runtime loads anything, so the server starts on the
    // versions every relay pin has to match. Offline is fine - rooms re-check
    // their own pin before connecting anyway.
    if(options.pluginSync){
      try {
        const { installed } = await ensureMainPlugins(pluginFolder);
        for(const p of installed){
          console.log(`Installed ${p.package}@${p.pinnedVersion} (was ${p.installedVersion ?? "not installed"})`);
        }
      }catch(e){
        console.warn(`Couldn't sync plugins to the official manifest, starting with what's installed: ${(e as Error).message}`);
      }
    }

    startServer(port, authCode, pluginFolder, pieceFolder, rosterLockFolder, configFilePath, { dev: options.dev });
  });

program
  .command("mount-usb <path>")
  .description(
    "Scaffold a portable config at <path>: creates pieces/plugins folders and a " +
    CONFIG_FILE_NAME + " next to where the match-agent executable will run from " +
    "(e.g. a mounted USB drive), addressing the folders by relative path."
  )
  .option("--piece-folder <name>", "name of the pieces folder to create, relative to <path>", "pieces")
  .option("--plugin-folder <name>", "name of the plugins folder to create, relative to <path>", "plugins")
  .option(
    "--roster-lock-folder <name>",
    "name of the roster-lock preview folder to create, relative to <path>", "roster-locks"
  )
  .option("--auth-code <string>", "auth code to store in the config (a random one is generated if omitted)")
  .option("--force", "overwrite an existing config at <path>, generating a new auth code unless --auth-code is given", false)
  .option(
    "--manifest-url <url>",
    "if given, sync plugins to match the official manifest at this URL right after mounting"
  )
  .action(async (targetPath: string, options: {
    pieceFolder: string, pluginFolder: string, rosterLockFolder: string, authCode?: string, force: boolean,
    manifestUrl?: string,
  }) => {
    const mountFolder = pathResolve(targetPath);
    await mkdir(mountFolder, { recursive: true });

    const configFilePath = pathJoin(mountFolder, CONFIG_FILE_NAME);
    const existingConfig = (await configExists(configFilePath)) ? await getConfig(configFilePath) : null;
    if(existingConfig && !options.force){
      throw new Error(`${configFilePath} already exists - pass --force to overwrite it`);
    }

    const pluginFolder = pathJoin(mountFolder, options.pluginFolder);
    await mkdir(pathJoin(mountFolder, options.pieceFolder), { recursive: true });
    await mkdir(pluginFolder, { recursive: true });
    await mkdir(pathJoin(mountFolder, options.rosterLockFolder), { recursive: true });

    const authCode = options.authCode || existingConfig?.authCode || generateAuthCode();
    await setConfig(configFilePath, {
      authCode,
      pieceFolder: options.pieceFolder,
      pluginFolder: options.pluginFolder,
      rosterLockFolder: options.rosterLockFolder,
    });

    console.log(`Wrote ${configFilePath}`);

    if(options.manifestUrl){
      const { installed, priorityChanges } = await syncPluginsToOfficialManifest(pluginFolder, options.manifestUrl);
      for(const p of installed) console.log(`Installed ${p.package}@${p.version}`);
      for(const p of priorityChanges) console.log(`Set priority of ${p.package} to ${p.priority}`);
      console.log(`Plugin sync complete - ${installed.length} plugin(s) installed/updated, ${priorityChanges.length} priority change(s) applied.`);
    }
  });

program
  .command("install <authCode>")
  .description(
    "Install match-agent for regular (non-USB) use: creates pieces/plugins folders and a " +
    CONFIG_FILE_NAME + " at the default config location, stores the given auth code, and syncs " +
    "plugins to the official manifest. Intended as the one-time setup step before `listen`."
  )
  .option(
    "--config-file <path>",
    "config file to write (defaults to the standard home-directory location)"
  )
  .option("--piece-folder <name>", "name of the pieces folder to create, relative to the config file", "pieces")
  .option("--plugin-folder <name>", "name of the plugins folder to create, relative to the config file", "plugins")
  .option(
    "--roster-lock-folder <name>",
    "name of the roster-lock preview folder to create, relative to the config file", "roster-locks"
  )
  .option("--force", "overwrite an existing config at the target location", false)
  .option("--manifest-url <url>", "URL of the official plugin manifest to sync plugins against", manifestUrlFromRepo(DEFAULT_REPO_URL))
  .action(async (authCode: string, options: {
    configFile?: string, pieceFolder: string, pluginFolder: string, rosterLockFolder: string, force: boolean,
    manifestUrl: string,
  }) => {
    const configFilePath = options.configFile ? pathResolve(options.configFile) : DEFAULT_MATCH_CONIFG;
    const existingConfig = (await configExists(configFilePath)) ? await getConfig(configFilePath) : null;
    if(existingConfig && !options.force){
      throw new Error(`${configFilePath} already exists - pass --force to overwrite it`);
    }

    const resolvedFolders = resolveConfigFolders(configFilePath, {
      pieceFolder: options.pieceFolder, pluginFolder: options.pluginFolder, rosterLockFolder: options.rosterLockFolder,
    });
    await mkdir(resolvedFolders.pieceFolder, { recursive: true });
    await mkdir(resolvedFolders.pluginFolder, { recursive: true });
    await mkdir(resolvedFolders.rosterLockFolder, { recursive: true });

    await setConfig(configFilePath, {
      authCode,
      pieceFolder: options.pieceFolder,
      pluginFolder: options.pluginFolder,
      rosterLockFolder: options.rosterLockFolder,
    });

    console.log(`Wrote ${configFilePath}`);

    const { installed, priorityChanges } = await syncPluginsToOfficialManifest(
      resolvedFolders.pluginFolder, options.manifestUrl
    );
    for(const p of installed) console.log(`Installed ${p.package}@${p.version}`);
    for(const p of priorityChanges) console.log(`Set priority of ${p.package} to ${p.priority}`);
    console.log(`Plugin sync complete - ${installed.length} plugin(s) installed/updated, ${priorityChanges.length} priority change(s) applied.`);
  });

program
  .command("set-auth-code <authCode>")
  .description("Update the auth code stored in a config file (defaults to the same discovery rules as running the server)")
  .option(
    "--config-file <path>",
    "config file to update (defaults to a config next to this executable, falling back to the home directory)"
  )
  .action(async (authCode: string, options: { configFile?: string }) => {
    const configFilePath = await findConfigFile(options.configFile);
    const existingConfig = (await configExists(configFilePath)) ? await getConfig(configFilePath) : null;
    await setConfig(configFilePath, {
      authCode,
      pieceFolder: existingConfig?.pieceFolder,
      pluginFolder: existingConfig?.pluginFolder,
      rosterLockFolder: existingConfig?.rosterLockFolder,
    });
    console.log(`Updated auth code in ${configFilePath}`);
  });

if (require.main === module) {
  program.parse();
}

export async function startServer(
  port: number, authCode: string, pluginFolder: string, piecesFolder: string, rosterLockFolder: string,
  configFilePath: string, options: { dev?: boolean } = {}
){
  const pluginRuntime = await PluginManager.create(pluginFolder);
  const fileDB = getSQLite3FolderDB(piecesFolder, pluginRuntime);

  const server = new MatchAgentServer();
  // "{/*path}" = path-to-regexp v8 catch-all; a bare "/" only matches the
  // root exactly, which would skip CORS on every real route.
  server.httpRouter.use("{/*path}", corsMiddleware);
  server.httpRouter.get("/health", ({ res })=>{
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ "hello": "world" }));
  });
  server.httpRouter.post("/validate-authcode", validateAuthCode(authCode))

  const { httpRouter: v1HttpRouter, wsRouter: v1WsRouter } = createV1Routers(
    fileDB, pluginRuntime, { authCode, getPort: () => port }, configFilePath
  );
  server.httpRouter.use("/v1", authMiddleware(authCode), v1HttpRouter);
  server.wsRouter.use("/v1", authMiddleware(authCode), v1WsRouter);

  // Config-editor support lives on its own version axis (/editor/v1) so the
  // room protocol (/v1) can move to /v2 without dragging the editor API along.
  server.httpRouter.use("/editor/v1", authMiddleware(authCode), createEditorV1Router(pluginRuntime, fileDB));

  // Outside /v1 entirely, same reasoning as /editor/v1 - this doesn't
  // touch the room protocol at all, and is bounded to rosterLockFolder
  // (see util-routers/file-system/resolve-within-root.ts), not anything
  // else match-agent's host filesystem happens to have.
  server.httpRouter.use("/util/file-system", authMiddleware(authCode), createFileSystemRouter(rosterLockFolder));

  // Mounted last so it only ever sees requests the routes above didn't
  // claim - match-agent-client stays Vite's, this just puts it behind the
  // same origin/port as the API instead of a separately-run `vite dev`.
  // .all (not .use) - .use's prefix-mount semantics strip the matched
  // portion off the pathname for nested routing, which for a "{/*path}"
  // catch-all is the entire path, leaving the client handler unable to
  // tell one route from another.
  server.httpRouter.all("{/*path}", options.dev ? createDevClientHandler() : createStaticClientHandler());

  server.listen(port, () => {
    console.log(`match-agent listening on port ${port}`);
  });
}
