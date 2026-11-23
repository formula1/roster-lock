import z from "zod";
import { checkNetwork } from "@roster-lock/direct-ip-coordinator";
import { jsonBody, HTTPRequestHandler, HTTPError } from "../../utils/http-router";
import { V1Env } from "./globals/types";

const bodySchema = z.object({
  // A direct-ip coordinator's public URL: it dials this machine's port back
  // (can it host?) and names the STUN servers to test WebRTC against.
  coordinatorUrl: z.string().url(),
  port: z.number().int().min(1024).max(65535),
}).strict();

// What this machine's network allows for direct-TCP games - checked by
// match-agent-client before it opens a matchmaker, since a player who can
// neither host nor use WebRTC can't be connected to anyone. The port is held
// open for the duration of the check, so nothing else may be using it.
export const networkCheckRoute: HTTPRequestHandler = async function(
  this: V1Env, { req, res }
){
  const parsed = bodySchema.safeParse(await jsonBody(req));
  if(!parsed.success) throw new HTTPError(400, "Bad Form", parsed.error);
  const report = await checkNetwork(parsed.data);
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(report));
}
