import { uniqueId } from "../string";
import { castMessage, type MessageBridgeMessage } from "../MessageBridge/types";
import { DO_TIMEOUTS, type DOTimeout } from "./DOTimeouts";
import type { DOSocketLike, DOStorageLike, FnRef } from "./types";

/*
  MessageBridge for a Durable Object with hibernatable WebSockets. It speaks
  the same wire protocol as @roster-lock/utils' MessageBridge, so a plain
  MessageBridge on the other end works with it unchanged.

  The bridge holds no state and no functions. Everything it remembers is in
  storage, and every function it calls is a named FnRef looked up in the
  `listeners` the DO passes in with each call:
  - Routing is per socket and stored: onEvent / onRequest record which
    listener answers which path on that socket, so different sockets can
    accept different messages, and that can change as the DO's state does.
  - sendRequest stores who handles the answer (resolve / reject FnRefs) and
    adds a DO_TIMEOUTS entry, so a request still times out after hibernation.
    A timed-out, closed or refused request calls reject with the reason.
  - deleteSocket, from webSocketClose, drops the socket's routes and rejects
    its pending requests.
  - In alarm(), handleTimeouts deals with the bridge's own timeouts and
    returns the DO's.

  Listeners are called as listener(value, args, ctx), where args comes from
  the FnRef and ctx is the bridge context, so ctx.ws is the socket.
  Streams aren't supported: a stream attempt is refused.
*/

export const DO_BRIDGE_TIMEOUT_FN = "do-message-bridge:timeout";
export const DO_BRIDGE_DEFAULT_TIMEOUT_MS = 30 * 1000;
export const DO_BRIDGE_TIMED_OUT = "Request timed out";
export const DO_BRIDGE_CONNECTION_CLOSED = "Connection closed";

const PREFIX = "do-message-bridge";

// Name: the union of the DO's listener names. Every FnRef handed to the
// bridge (a route, a request's resolve/reject) has to name one of them, so a
// typo or a removed listener is a compile error instead of a message that
// silently goes nowhere. (Refs read back from storage were checked when they
// were stored; the bridge still checks at runtime, for code that changed
// while a ref sat in storage.)
export type DOBridgeListener<WS extends DOSocketLike = DOSocketLike, Name extends string = string> =
  (value: any, args: any, ctx: DOBridgeContext<WS, Name>) => any;

export type DOBridgeListeners<WS extends DOSocketLike = DOSocketLike, Name extends string = string> =
  Record<Name, DOBridgeListener<WS, Name>>;

// What every call needs: where state lives, which socket, and the DO's
// functions. storage may be a transaction.
export type DOBridgeContext<WS extends DOSocketLike = DOSocketLike, Name extends string = string> = {
  storage: DOStorageLike,
  ws: WS,
  // Stable across hibernation (e.g. from the socket's attachment) and unique
  // among the DO's open sockets.
  socketId: string,
  listeners: DOBridgeListeners<WS, Name>,
};

// handleTimeouts runs outside any one socket, so it gets the sockets.
export type DOBridgeSockets<WS extends DOSocketLike = DOSocketLike, Name extends string = string> = {
  storage: DOStorageLike,
  sockets: Array<WS>,
  socketId: (ws: WS) => string,
  listeners: DOBridgeListeners<WS, Name>,
};

// Inside the bridge, names are only strings read back from storage.
type AnyContext = DOBridgeContext<any, any>;

export type DOPendingRequest = {
  socketId: string,
  id: string,
  path: string,
  resolve: FnRef,
  reject: FnRef,
};

type RouteKind = "event" | "request";

function routeKey(socketId: string, kind: RouteKind, path: string){
  return `${PREFIX}:route:${socketId}:${kind}:${path}`;
}
function pendingKey(socketId: string, id: string){
  return `${PREFIX}:pending:${socketId}:${id}`;
}
// The pending request's timeout has the same id as its storage key.
const timeoutId = pendingKey;

function errorString(e: unknown){
  return typeof e === "string" ? e : e instanceof Error ? e.message : "Unknown Error";
}

function assertListener(ctx: AnyContext, ref: FnRef){
  if(!(ref.fnId in ctx.listeners)) throw new Error(`Listener ${ref.fnId} doesn't exist`);
}

function send(ctx: AnyContext, message: MessageBridgeMessage){
  ctx.ws.send(JSON.stringify(message));
}

// Runs a listener that isn't answering anyone (an event, or a response
// handler). Its failure is logged, and doesn't stop the caller.
async function runQuietly(ctx: AnyContext, ref: FnRef, value: any){
  const listener = ctx.listeners[ref.fnId];
  if(!listener){
    console.error(`DOMessageBridge: listener ${ref.fnId} isn't available`);
    return;
  }
  try { await listener(value, ref.args, ctx); }
  catch(e){ console.error(`DOMessageBridge: listener ${ref.fnId} failed`, e); }
}

async function addRoute(ctx: AnyContext, kind: RouteKind, path: string, ref: FnRef){
  assertListener(ctx, ref);
  const key = routeKey(ctx.socketId, kind, path);
  if(await ctx.storage.get(key)) throw new Error(`Duplicate path for ${kind} ${path}`);
  await ctx.storage.put(key, ref);
}

async function settle(
  ctx: AnyContext, pending: DOPendingRequest, outcome: { ok: true, value: any } | { ok: false, error: string },
){
  if(outcome.ok) await runQuietly(ctx, pending.resolve, outcome.value);
  else await runQuietly(ctx, pending.reject, outcome.error);
}

export const DO_MESSAGE_BRIDGE = {
  // ---- routing (stored per socket) ----

  onEvent<WS extends DOSocketLike, Name extends string>(ctx: DOBridgeContext<WS, Name>, path: string, ref: FnRef<NoInfer<Name>>){
    return addRoute(ctx, "event", path, ref);
  },
  onRequest<WS extends DOSocketLike, Name extends string>(ctx: DOBridgeContext<WS, Name>, path: string, ref: FnRef<NoInfer<Name>>){
    return addRoute(ctx, "request", path, ref);
  },
  async offEvent<WS extends DOSocketLike, Name extends string>(ctx: DOBridgeContext<WS, Name>, path: string){
    await ctx.storage.delete([routeKey(ctx.socketId, "event", path)]);
  },
  async offRequest<WS extends DOSocketLike, Name extends string>(ctx: DOBridgeContext<WS, Name>, path: string){
    await ctx.storage.delete([routeKey(ctx.socketId, "request", path)]);
  },

  // ---- sending ----

  sendEvent<WS extends DOSocketLike, Name extends string>(ctx: DOBridgeContext<WS, Name>, path: string, value: any){
    send(ctx, { messageType: "event", path, value });
  },

  // The answer goes to `resolve` (with the value) or `reject` (with the
  // error, including a timeout or the socket closing). Returns the id.
  async sendRequest<WS extends DOSocketLike, Name extends string>(
    ctx: DOBridgeContext<WS, Name>, path: string, value: any,
    options: { resolve: FnRef<NoInfer<Name>>, reject: FnRef<NoInfer<Name>>, timeoutMs?: number },
  ): Promise<string>{
    assertListener(ctx, options.resolve);
    assertListener(ctx, options.reject);
    const id = uniqueId();
    const pending: DOPendingRequest = { socketId: ctx.socketId, id, path, resolve: options.resolve, reject: options.reject };
    // Stored before sending, so a fast answer can't beat it.
    await ctx.storage.put(pendingKey(ctx.socketId, id), pending);
    await DO_TIMEOUTS.add(ctx.storage, [{
      id: timeoutId(ctx.socketId, id),
      offset: options.timeoutMs ?? DO_BRIDGE_DEFAULT_TIMEOUT_MS,
      fn: { fnId: DO_BRIDGE_TIMEOUT_FN, args: { socketId: ctx.socketId, id } },
    }]);
    send(ctx, { id, path, messageType: "request", value });
    return id;
  },

  // ---- receiving ----

  // Call from the DO's webSocketMessage. A message nothing is routed to is
  // dropped, except a request, which gets an error response.
  async handleMessage<WS extends DOSocketLike, Name extends string>(ctx: DOBridgeContext<WS, Name>, raw: string | ArrayBuffer): Promise<void>{
    let message: MessageBridgeMessage;
    try {
      message = castMessage(JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)));
    }catch{
      return;
    }
    switch(message.messageType){
      case "event": {
        const ref = await ctx.storage.get<FnRef>(routeKey(ctx.socketId, "event", message.path));
        if(ref) await runQuietly(ctx, ref, message.value);
        return;
      }
      case "request": {
        const { id } = message;
        try {
          const ref = await ctx.storage.get<FnRef>(routeKey(ctx.socketId, "request", message.path));
          if(!ref) throw new Error(`no request listener at ${message.path}`);
          // A stored name, so a plain string - looked up loosely.
          const listener = (ctx as AnyContext).listeners[ref.fnId];
          if(!listener) throw new Error(`Listener ${ref.fnId} isn't available`);
          const result = await listener(message.value, ref.args, ctx);
          send(ctx, { id, messageType: "response", valueType: "result", value: result ?? null });
        }catch(e){
          send(ctx, { id, messageType: "response", valueType: "error", value: errorString(e) });
        }
        return;
      }
      case "response": {
        const key = pendingKey(ctx.socketId, message.id);
        const pending = await ctx.storage.get<DOPendingRequest>(key);
        // Never sent, already answered, or already timed out.
        if(!pending) return;
        await ctx.storage.delete([key]);
        await DO_TIMEOUTS.cancel(ctx.storage, [timeoutId(ctx.socketId, message.id)]);
        await settle(ctx, pending, message.valueType === "result"
          ? { ok: true, value: message.value }
          : { ok: false, error: errorString(message.value) });
        return;
      }
      case "stream-attempt":
        send(ctx, { id: message.id, messageType: "stream-response", value: "error" });
        return;
      default:
        return;
    }
  },

  // Call from the DO's webSocketClose / webSocketError: forgets the socket's
  // routes and rejects its pending requests.
  async deleteSocket<WS extends DOSocketLike, Name extends string>(ctx: DOBridgeContext<WS, Name>): Promise<void>{
    const routes = await ctx.storage.list({ prefix: `${PREFIX}:route:${ctx.socketId}:` });
    const pending = await ctx.storage.list<DOPendingRequest>({ prefix: `${PREFIX}:pending:${ctx.socketId}:` });
    const keys = [...routes.keys(), ...pending.keys()];
    if(keys.length > 0) await ctx.storage.delete(keys);
    await DO_TIMEOUTS.cancel(ctx.storage, [...pending.values()].map((p) => timeoutId(p.socketId, p.id)));
    for(const request of pending.values()){
      await settle(ctx, request, { ok: false, error: DO_BRIDGE_CONNECTION_CLOSED });
    }
  },

  // Call from the DO's alarm() with what DO_TIMEOUTS.takeDue returned.
  // Rejects the requests that timed out and returns the rest - the DO's own
  // timeouts - for the DO to dispatch.
  async handleTimeouts<WS extends DOSocketLike, Name extends string>(base: DOBridgeSockets<WS, Name>, due: Array<DOTimeout>): Promise<Array<DOTimeout>>{
    const others: Array<DOTimeout> = [];
    for(const timeout of due){
      if(timeout.fn.fnId !== DO_BRIDGE_TIMEOUT_FN){
        others.push(timeout);
        continue;
      }
      const { socketId, id } = timeout.fn.args as { socketId: string, id: string };
      const key = pendingKey(socketId, id);
      const pending = await base.storage.get<DOPendingRequest>(key);
      if(!pending) continue;
      await base.storage.delete([key]);
      // No socket: it closed, and deleteSocket already rejected the request.
      const ws = base.sockets.find((socket) => base.socketId(socket) === socketId);
      if(!ws) continue;
      await settle(
        { storage: base.storage, ws, socketId, listeners: base.listeners },
        pending, { ok: false, error: DO_BRIDGE_TIMED_OUT },
      );
    }
    return others;
  },
};
