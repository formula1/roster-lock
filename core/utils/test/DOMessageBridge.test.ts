import { describe, it, expect } from "vitest";
import { MessageBridge } from "../src/MessageBridge";
import {
  DO_MESSAGE_BRIDGE, DO_TIMEOUTS, DO_BRIDGE_TIMED_OUT, DO_BRIDGE_CONNECTION_CLOSED,
  DOBridgeContext, DOBridgeListeners,
} from "../src/DOMessageBridge";

// The DurableObjectStorage calls the helpers use, structured-cloned like the
// real thing.
class FakeStorage {
  map = new Map<string, any>();
  alarmAt: number | null = null;
  async get<T>(key: string){ return structuredClone(this.map.get(key)) as T | undefined; }
  async put(key: string, value: unknown){ this.map.set(key, structuredClone(value)); }
  async delete(keys: Array<string>){ for(const key of keys) this.map.delete(key); }
  async list<T>({ prefix }: { prefix: string }){
    return new Map([...this.map].filter(([key])=>key.startsWith(prefix)).map(([key, value])=>[key, structuredClone(value) as T]));
  }
  async getAlarm(){ return this.alarmAt; }
  async setAlarm(at: number){ this.alarmAt = at; }
  async deleteAlarm(){ this.alarmAt = null; }
}

type Socket = { send(raw: string): void };
type Fn = "hello" | "add" | "askBack" | "unlock" | "doubled" | "failed";
const tick = () => new Promise((r)=>setTimeout(r, 0));

// One DO's worth of state (storage, a socket) and a client MessageBridge on
// the far end. There's no bridge instance to rebuild: every call gets a
// fresh listeners record, the way a woken DO would supply its functions.
function setup(){
  const storage = new FakeStorage();
  const log: Array<any> = [];
  let client!: MessageBridge;
  let pending: Promise<void> = Promise.resolve();
  const ws: Socket = { send(raw){ Promise.resolve().then(()=>client.handleMessage(JSON.parse(raw))); } };

  const listeners = (): DOBridgeListeners<Socket, Fn> => ({
    hello: (value, args)=>{ log.push(["hello", value, args]); },
    add: ({ a, b })=>a + b,
    askBack: async (value, args, ctx)=>{
      await DO_MESSAGE_BRIDGE.sendRequest(ctx, "client-double", value, {
        resolve: { fnId: "doubled", args: { from: "ask-back" } },
        reject: { fnId: "failed", args: { from: "ask-back" } },
        timeoutMs: args?.timeoutMs,
      });
      return "asked";
    },
    // Changes this socket's routing from inside a handler.
    unlock: async (_value, _args, ctx)=>{
      await DO_MESSAGE_BRIDGE.onRequest(ctx, "add", { fnId: "add" });
      return "unlocked";
    },
    doubled: (value, args)=>{ log.push(["doubled", value, args]); },
    failed: (error, args)=>{ log.push(["failed", error, args]); },
  });
  const ctx = (): DOBridgeContext<Socket, Fn> => ({ storage, ws, socketId: "sock-1", listeners: listeners() });

  client = new MessageBridge((msg)=>{
    pending = pending.then(()=>DO_MESSAGE_BRIDGE.handleMessage(ctx(), JSON.stringify(msg)));
  });
  return {
    storage, log, client, ws, ctx, listeners,
    flush: async()=>{ for(let i=0;i<5;i++){ await pending; await tick(); } },
    // Runs the alarm as the runtime would: at its scheduled time.
    alarm: async (sockets: Array<Socket> = [ws])=>{
      const due = await DO_TIMEOUTS.takeDue(storage, storage.alarmAt!);
      return DO_MESSAGE_BRIDGE.handleTimeouts({ storage, sockets, socketId: ()=>"sock-1", listeners: listeners() }, due);
    },
  };
}

describe("DO_MESSAGE_BRIDGE", ()=>{
  it("routes events and requests the socket registered for", async ()=>{
    const { client, log, ctx, flush } = setup();
    await DO_MESSAGE_BRIDGE.onEvent(ctx(), "hello", { fnId: "hello", args: { bound: 1 } });
    await DO_MESSAGE_BRIDGE.onRequest(ctx(), "unlock", { fnId: "unlock" });
    client.sendEvent("hello", "world");
    await flush();
    expect(log).toEqual([["hello", "world", { bound: 1 }]]);

    // Not routed yet, then routed by a handler.
    await expect(client.sendRequest("add", { a: 2, b: 3 })).rejects.toThrow("no request listener at add");
    expect(await client.sendRequest("unlock", null)).toBe("unlocked");
    expect(await client.sendRequest("add", { a: 2, b: 3 })).toBe(5);

    await DO_MESSAGE_BRIDGE.offRequest(ctx(), "add");
    await expect(client.sendRequest("add", { a: 2, b: 3 })).rejects.toThrow("no request listener at add");
  });

  it("refuses to route to a listener the DO doesn't have", async ()=>{
    const { ctx } = setup();
    // A compile error (tsconfig.test.json) as well as a runtime one.
    // @ts-expect-error "nope" isn't one of the context's listeners
    await expect(DO_MESSAGE_BRIDGE.onEvent(ctx(), "x", { fnId: "nope" })).rejects.toThrow("Listener nope doesn't exist");
    await expect(DO_MESSAGE_BRIDGE.sendRequest(ctx(), "x", null, {
      resolve: { fnId: "doubled" },
      // @ts-expect-error "nope" isn't one of the context's listeners
      reject: { fnId: "nope" },
    })).rejects.toThrow("Listener nope doesn't exist");
    await DO_MESSAGE_BRIDGE.onEvent(ctx(), "x", { fnId: "hello" });
    await expect(DO_MESSAGE_BRIDGE.onEvent(ctx(), "x", { fnId: "hello" })).rejects.toThrow("Duplicate path");
  });

  it("sends the answer to the stored resolve ref, and clears its timeout", async ()=>{
    const { client, log, storage, ctx, flush } = setup();
    await DO_MESSAGE_BRIDGE.onRequest(ctx(), "ask-back", { fnId: "askBack" });
    client.onRequest("client-double", (n: number)=>n * 2);
    expect(await client.sendRequest("ask-back", 21)).toBe("asked");
    await flush();
    expect(log).toEqual([["doubled", 42, { from: "ask-back" }]]);
    expect([...storage.map.keys()].filter((k)=>!k.includes(":route:"))).toEqual([]);
    expect(storage.alarmAt).toBeNull();
  });

  it("sends an error answer to the reject ref", async ()=>{
    const { client, log, ctx, flush } = setup();
    await DO_MESSAGE_BRIDGE.onRequest(ctx(), "ask-back", { fnId: "askBack" });
    client.onRequest("client-double", ()=>{ throw new Error("can't"); });
    await client.sendRequest("ask-back", 1);
    await flush();
    expect(log).toEqual([["failed", "can't", { from: "ask-back" }]]);
  });

  it("times a request out on the alarm and ignores a late answer", async ()=>{
    const { client, log, storage, ctx, flush, alarm } = setup();
    await DO_MESSAGE_BRIDGE.onRequest(ctx(), "ask-back", { fnId: "askBack", args: { timeoutMs: 1000 } });
    let answer!: (n: number) => void;
    client.onRequest("client-double", ()=>new Promise((resolve)=>{ answer = resolve; }));
    const before = Date.now();
    await client.sendRequest("ask-back", 4);
    await flush();
    expect(storage.alarmAt).toBeGreaterThanOrEqual(before + 1000);
    expect(storage.alarmAt).toBeLessThan(before + 5000);

    expect(await alarm()).toEqual([]);
    expect(log).toEqual([["failed", DO_BRIDGE_TIMED_OUT, { from: "ask-back" }]]);
    expect(storage.alarmAt).toBeNull();

    answer(8);
    await flush();
    expect(log).toHaveLength(1);
  });

  it("rejects pending requests and forgets routes when the socket closes", async ()=>{
    const { client, log, storage, ctx, flush } = setup();
    await DO_MESSAGE_BRIDGE.onRequest(ctx(), "ask-back", { fnId: "askBack" });
    client.onRequest("client-double", ()=>new Promise(()=>{}));
    await client.sendRequest("ask-back", 1);
    await flush();
    await DO_MESSAGE_BRIDGE.deleteSocket(ctx());
    expect(log).toEqual([["failed", DO_BRIDGE_CONNECTION_CLOSED, { from: "ask-back" }]]);
    expect(storage.map.size).toBe(0);
    expect(storage.alarmAt).toBeNull();
  });

  it("hands the DO back its own timeouts", async ()=>{
    const { storage, alarm } = setup();
    await DO_TIMEOUTS.add(storage, [{ id: "idle", offset: 0, fn: { fnId: "roomIdle", args: { n: 1 } } }]);
    const mine = await alarm();
    expect(mine).toMatchObject([{ id: "idle", fn: { fnId: "roomIdle", args: { n: 1 } } }]);
  });

  it("refuses streams", async ()=>{
    const { client } = setup();
    const stream = client.sendStream("anything");
    await expect(stream.waitForOpen).rejects.toBeDefined();
  });
});

describe("DO_TIMEOUTS", ()=>{
  it("keeps the alarm at the earliest timeout", async ()=>{
    const storage = new FakeStorage();
    const now = Date.now();
    await DO_TIMEOUTS.add(storage, [
      { id: "a", offset: 5000, fn: { fnId: "a" } },
      { id: "b", offset: 1000, fn: { fnId: "b" } },
    ]);
    expect(storage.alarmAt).toBeGreaterThanOrEqual(now + 1000);
    expect(storage.alarmAt).toBeLessThan(now + 5000);

    const due = await DO_TIMEOUTS.takeDue(storage, storage.alarmAt!);
    expect(due.map((t)=>t.id)).toEqual(["b"]);
    expect(storage.alarmAt).toBe((await DO_TIMEOUTS.get(storage, "a"))!.timestamp);

    expect(await DO_TIMEOUTS.cancel(storage, ["a", "missing"])).toEqual(["a"]);
    expect(storage.alarmAt).toBeNull();
    expect(storage.map.size).toBe(0);
  });

  it("doesn't move the alarm later when adding a later timeout", async ()=>{
    const storage = new FakeStorage();
    await DO_TIMEOUTS.add(storage, [{ id: "soon", offset: 1000, fn: { fnId: "soon" } }]);
    const soon = storage.alarmAt;
    await DO_TIMEOUTS.add(storage, [{ id: "later", offset: 9000, fn: { fnId: "later" } }]);
    expect(storage.alarmAt).toBe(soon);
  });

  it("keeps each remaining timeout once when cancelling", async ()=>{
    const storage = new FakeStorage();
    await DO_TIMEOUTS.add(storage, [
      { id: "a", offset: 1000, fn: { fnId: "a" } },
      { id: "b", offset: 2000, fn: { fnId: "b" } },
    ]);
    expect(await DO_TIMEOUTS.cancel(storage, ["missing"])).toEqual([]);
    expect(await DO_TIMEOUTS.cancel(storage, ["a"])).toEqual(["a"]);
    expect((await storage.get<Array<{ id: string }>>("do-timeouts"))!.map((t)=>t.id)).toEqual(["b"]);
  });

  it("replaces a timeout added again under the same id", async ()=>{
    const storage = new FakeStorage();
    await DO_TIMEOUTS.add(storage, [{ id: "a", offset: 1000, fn: { fnId: "first" } }]);
    await DO_TIMEOUTS.add(storage, [{ id: "a", offset: 9000, fn: { fnId: "second" } }]);
    expect((await DO_TIMEOUTS.get(storage, "a"))!.fn.fnId).toBe("second");
    expect(await DO_TIMEOUTS.takeDue(storage, Date.now() + 2000)).toEqual([]);
  });
});
