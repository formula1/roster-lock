import type { DOStorageLike, FnRef } from "./types";

/*
  Many named timeouts on a Durable Object's one alarm. Each timeout is data,
  an id plus the FnRef to call, all stored under one key, and the alarm is
  kept at the earliest one. Nothing is called from here: takeDue() hands the
  due timeouts back and the DO dispatches them. Everything takes a
  DOStorageLike, so it works on state.storage or on a transaction.

    await DO_TIMEOUTS.add(storage, [{ id: "idle", offset: 60_000, fn: { fnId: "roomIdle" } }]);

    async alarm(){
      for(const timeout of await DO_TIMEOUTS.takeDue(this.state.storage)){
        // dispatch timeout.fn
      }
    }

  storage.deleteAll() removes every timeout but not the alarm itself, so
  call storage.deleteAlarm() as well.
*/

export const DO_TIMEOUTS_KEY = "do-timeouts";

// Name narrows which functions a timeout may name - pass the union of the
// DO's timeout handlers to have a typo caught at compile time.
export type DOTimeout<Name extends string = string> = { id: string, timestamp: number, fn: FnRef<Name> };
export type DOTimeoutInput<Name extends string = string> = { id: string, offset: number, fn: FnRef<Name> };

async function read(storage: DOStorageLike): Promise<Array<DOTimeout>>{
  return (await storage.get<Array<DOTimeout>>(DO_TIMEOUTS_KEY)) ?? [];
}

// Stores the list and points the alarm at its earliest timeout (or clears it).
async function write(storage: DOStorageLike, timeouts: Array<DOTimeout>, nextTimestamp: number){
  if(timeouts.length === 0) await storage.delete([DO_TIMEOUTS_KEY]);
  else await storage.put(DO_TIMEOUTS_KEY, timeouts);
  const current = await storage.getAlarm();
  if(nextTimestamp === Number.POSITIVE_INFINITY){
    if(current !== null) await storage.deleteAlarm();
  }else if(current !== nextTimestamp){
    await storage.setAlarm(nextTimestamp);
  }
}

export const DO_TIMEOUTS = {
  // A timeout added under an id that's already set replaces it.
  async add<Name extends string = string>(storage: DOStorageLike, inputs: Array<DOTimeoutInput<Name>>): Promise<void>{
    if(inputs.length === 0) return;
    const now = Date.now();
    const ids = new Set(inputs.map((input) => input.id));
    const timeouts: Array<DOTimeout> = [];
    // The earliest of everything stored, not just what's being added.
    let nextTimestamp = Number.POSITIVE_INFINITY;
    for(const old of await read(storage)){
      if(ids.has(old.id)) continue;
      timeouts.push(old);
      if(nextTimestamp > old.timestamp) nextTimestamp = old.timestamp;
    }
    for(const { id, offset, fn } of inputs){
      const timestamp = now + offset;
      timeouts.push({ id, timestamp, fn });
      if(nextTimestamp > timestamp) nextTimestamp = timestamp;
    }
    await write(storage, timeouts, nextTimestamp);
  },

  // Returns the ids that were set.
  async cancel(storage: DOStorageLike, ids: Array<string>): Promise<Array<string>>{
    if(ids.length === 0) return [];
    const remove = new Set(ids);
    const timeouts = await read(storage);
    const kept: Array<DOTimeout> = [];
    let nextTimestamp = Number.POSITIVE_INFINITY;
    for(const old of timeouts){
      if(remove.has(old.id)) continue;
      kept.push(old);
      if(nextTimestamp > old.timestamp) nextTimestamp = old.timestamp;
    }
    if(kept.length === timeouts.length) return [];
    await write(storage, kept, nextTimestamp);
    return timeouts.filter((t) => remove.has(t.id)).map((t) => t.id);
  },

  async get(storage: DOStorageLike, id: string): Promise<DOTimeout | null>{
    return (await read(storage)).find((t) => t.id === id) ?? null;
  },

  // Call from the DO's alarm(). Removes and returns every timeout that's
  // due, earliest first, and moves the alarm on to the next one.
  async takeDue(storage: DOStorageLike, now: number = Date.now()): Promise<Array<DOTimeout>>{
    const timeouts = await read(storage);
    const keep: Array<DOTimeout> = [];
    const due: Array<DOTimeout> = []
    let nextTimestamp = Number.POSITIVE_INFINITY;
    for(const to of timeouts){
      if(to.timestamp <= now){
        due.push(to);
        continue;
      }
      // The next alarm is the earliest of what's left, not of what's due.
      keep.push(to);
      if(nextTimestamp > to.timestamp) nextTimestamp = to.timestamp;
    }
    due.sort((a, b) => a.timestamp - b.timestamp);
    await write(storage, keep, nextTimestamp);
    return due;
  },
};
