import z from "zod";
import { jsonBody, HTTPRequestHandler, HTTPError } from "../../../utils/http-router";
import { V1Env } from "../globals/types";
import { requirePluginName } from "./shared";
import { connectionSetupSchema, startOrExplain } from "./start";

const bodySchema = z.object({ connectionConfig: connectionSetupSchema }).strict();

// Runs the plugin's connection mode test (ConnectionModeOption
// ["testConnection"]) for the coordinator a caller names, with this machine's
// own settings for it. match-agent knows nothing about networks itself: the
// coordinator's connection mode does the checking, and its result goes back
// untouched for the caller (a matchmaker) to read. { tested: false } when the
// mode has no test.
export const testGameLauncherConnection: HTTPRequestHandler = async function(
  this: V1Env, { req, res }, routeInfo
){
  const pluginName = requirePluginName(routeInfo);
  const parsed = bodySchema.safeParse(await jsonBody(req));
  if(!parsed.success) throw new HTTPError(400, "Bad Form", parsed.error);
  const result = await startOrExplain(
    ()=>this.pluginRuntime.gameLauncher.testConnection(pluginName, parsed.data.connectionConfig)
  );
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(result));
}
