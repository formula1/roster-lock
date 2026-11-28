import { Context, Hono } from "hono";
import { z } from "zod";
import { SIGNATURE, canonicalJSONStringify } from "@roster-lock/utils";

type PrivateKey = Parameters<typeof SIGNATURE.ASYMMETRIC.createSignature>[0];
import { Env } from "./types";
import { CONNECT_QUERY, TCP_PROOF_SERVICE, TcpProofPayload } from "@roster-lock/direct-ip-coordinator-types";
import { RendezvousRoom, iceServers } from "./RendezvousRoom";
import { probeTcp } from "./probe";

// Only the default handler and Durable Object classes may be exported from
// a worker's entry module - workerd refuses to start on anything else.
export { RendezvousRoom };

// The direct-IP game coordinator, as a Cloudflare Worker: a Game Coordinator
// for direct-TCP games (ikemen-go). relay-server doesn't register it - a
// matchmaker that delegates to it names it (these webhook URLs plus the
// shared MATCHMAKER_API_KEY) in each signed create-room call. The client
// half is @roster-lock/direct-ip-coordinator (../client). To deploy it with
// your own wrangler.toml, make that config's main re-export this module:
//   export { default, RendezvousRoom } from "@roster-lock/direct-ip-coordinator-server";
// It serves:
//   POST /webhook/room-complete, /webhook/room-failure - relay-server, signed
//     with the webhook secret this coordinator shares with its matchmaker
//     (so a valid signature also means "a room from our matchmaker"); tells the room which machines (and
//     public keys) to expect
//   GET /rooms/:roomId/ws?machineId=&t=&sig= - each player's match-agent,
//     signed with its per-match key, to be told whether it hosts or which
//     address to dial (see RendezvousRoom, plan.ts and
//     @roster-lock/direct-ip-coordinator-types)
//   GET /network-check?port= - a match-agent checking its own network on
//     joining a room: can it be reached on its game port, and which STUN
//     servers to test UDP/NAT against

type SymmetricKey = Parameters<typeof SIGNATURE.SYMMETRIC.verifySignature>[0];
const MAX_WEBHOOK_AGE_MS = 60 * 1000;

const machineCaster = z.object({
  machineId: z.string(),
  publicKey: z.string(),
  displayName: z.string(),
  playerCount: z.number(),
}).strict();

const roomCompleteCaster = z.object({
  matchmakerId: z.string(),
  roomId: z.string(),
  rosterConfigHash: z.string(),
  machines: z.array(machineCaster),
  timestamp: z.number(),
}).strict();

const roomFailureCaster = roomCompleteCaster.extend({
  failedMachine: z.string(),
  failedReason: z.string(),
});

const app = new Hono<{ Bindings: Env }>();

function roomStub(c: Context<{ Bindings: Env }>, roomId: string) {
  return c.env.RENDEZVOUS_ROOM.get(c.env.RENDEZVOUS_ROOM.idFromName(roomId));
}

async function verifiedWebhookBody(c: Context<{ Bindings: Env }>): Promise<unknown | Response> {
  const signature = c.req.header("x-signature");
  if (!signature) return c.json({ error: "Invalid signature" }, 400);
  const body = await c.req.json().catch(() => null);
  if (body === null) return c.json({ error: "Invalid request body" }, 400);
  const valid = await SIGNATURE.SYMMETRIC.verifySignature(
    c.env.MATCHMAKER_API_KEY as SymmetricKey, canonicalJSONStringify(body), signature,
  );
  if (!valid) return c.json({ error: "Invalid signature" }, 401);
  return body;
}

app.get("/health", (c) => c.json({ status: "ok" }));

// Only ever dials the caller's own address, so it can't be pointed at anyone
// else's machine.
app.get("/network-check", async (c) => {
  const port = Number(c.req.query("port"));
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return c.json({ error: "port must be 1024-65535" }, 400);
  const publicIp = c.req.header("CF-Connecting-IP") ?? "unknown";
  const tcpReachable = await probeTcp(publicIp, port);
  // Signed so the result can travel through the player's own software to a
  // matchmaker without the player being able to change it.
  const payload: TcpProofPayload = { service: TCP_PROOF_SERVICE, publicIp, port, tcpReachable, checkedAt: Date.now() };
  const proof = c.env.COORDINATOR_SIGNING_KEY
    ? { payload, signature: await SIGNATURE.ASYMMETRIC.createSignature(c.env.COORDINATOR_SIGNING_KEY as PrivateKey, payload) }
    : null;
  return c.json({ publicIp, tcpReachable, iceServers: iceServers(c.env), proof });
});

app.post("/webhook/room-complete", async (c) => {
  const body = await verifiedWebhookBody(c);
  if (body instanceof Response) return body;
  const parsed = roomCompleteCaster.safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);
  if (parsed.data.timestamp < Date.now() - MAX_WEBHOOK_AGE_MS) return c.json({ error: "Request too old" }, 400);

  const { roomId, machines } = parsed.data;
  await roomStub(c, roomId).fetch(`https://rendezvous/machines?roomId=${encodeURIComponent(roomId)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ machines }),
  });
  return c.json({ status: "ok" });
});

app.post("/webhook/room-failure", async (c) => {
  const body = await verifiedWebhookBody(c);
  if (body instanceof Response) return body;
  const parsed = roomFailureCaster.safeParse(body);
  if (!parsed.success) return c.json({ error: "Invalid request body" }, 400);
  if (parsed.data.timestamp < Date.now() - MAX_WEBHOOK_AGE_MS) return c.json({ error: "Request too old" }, 400);

  const { roomId, failedReason } = parsed.data;
  await roomStub(c, roomId).fetch(`https://rendezvous/failure?roomId=${encodeURIComponent(roomId)}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: failedReason }),
  });
  return c.json({ status: "ok" });
});

app.get("/rooms/:roomId/ws", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.json({ error: "Expected WebSocket" }, 400);
  const roomId = c.req.param("roomId");
  // The address this player's connection actually came from - what another
  // player would dial over the internet.
  const publicIp = c.req.header("CF-Connecting-IP") ?? "unknown";
  // The room checks the connection signature against its machine list.
  const query = new URLSearchParams({ roomId });
  for (const key of Object.values(CONNECT_QUERY)) {
    const value = c.req.query(key);
    if (value !== undefined) query.set(key, value);
  }
  return await roomStub(c, roomId).fetch(`https://rendezvous/ws?${query}`, {
    headers: { Upgrade: "websocket", "X-Peer-Ip": publicIp },
  }) as unknown as Response;
});

export default app;
