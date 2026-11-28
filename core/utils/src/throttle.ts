
type ThrottleEntry<T> = {
  lastSent: number,
  // The latest value seen for the key (sent or not) - lets push() skip a
  // repeat of it without the caller having to track it.
  lastValue?: T,
  hasLastValue: boolean,
  pending?: { value: T },
  timer?: ReturnType<typeof setTimeout>,
};

// A per-key trailing-edge throttle: the first value for a key is sent at
// once, values arriving within `intervalMs` of the last send collapse into a
// single send of the latest one when the window closes. Nothing is dropped
// for good - the most recent value always goes out eventually, unless
// cancel() is called.
//
// flush(key) sends a key's pending value immediately and forgets the key -
// for a terminal event (e.g. "finished") that must not be overtaken by a
// stale tick still waiting on its timer.
export function createKeyedThrottle<T>(
  intervalMs: number,
  send: (value: T)=>void,
  isSame: (a: T, b: T)=>boolean = Object.is,
){
  const entries = new Map<string, ThrottleEntry<T>>();

  function fire(entry: ThrottleEntry<T>){
    entry.timer = undefined;
    if(!entry.pending) return;
    const { value } = entry.pending;
    entry.pending = undefined;
    entry.lastSent = Date.now();
    send(value);
  }

  function flushEntry(key: string, entry: ThrottleEntry<T>){
    if(entry.timer) clearTimeout(entry.timer);
    entry.timer = undefined;
    entries.delete(key);
    if(entry.pending) send(entry.pending.value);
  }

  return {
    push(key: string, value: T){
      let entry = entries.get(key);
      if(!entry){
        entry = { lastSent: -Infinity, hasLastValue: false };
        entries.set(key, entry);
      }
      if(entry.hasLastValue && isSame(entry.lastValue as T, value)) return;
      entry.lastValue = value;
      entry.hasLastValue = true;

      if(entry.timer){
        entry.pending = { value };
        return;
      }
      const elapsed = Date.now() - entry.lastSent;
      if(elapsed >= intervalMs){
        entry.lastSent = Date.now();
        send(value);
        return;
      }
      entry.pending = { value };
      const target = entry;
      entry.timer = setTimeout(()=>fire(target), intervalMs - elapsed);
    },
    flush(key: string){
      const entry = entries.get(key);
      if(entry) flushEntry(key, entry);
    },
    flushAll(){
      for(const [key, entry] of [...entries]) flushEntry(key, entry);
    },
    // Drops every pending value without sending it (e.g. the connection it
    // would be sent over is gone).
    cancel(){
      for(const entry of entries.values()){
        if(entry.timer) clearTimeout(entry.timer);
      }
      entries.clear();
    },
  };
}

// The receiving-side counterpart: no timers, no buffering - allow(key)
// answers whether a message for `key` may pass, i.e. at least
// `minIntervalMs` has gone by since the last one it let through. Meant for a
// relay enforcing a rate on senders that already throttle themselves, so set
// `minIntervalMs` a little under the senders' interval to leave room for
// network jitter.
export function createKeyedRateGate(minIntervalMs: number){
  let lastAllowed: RateGateState = {};
  return {
    allow(key: string){
      const result = rateGateAllow(lastAllowed, key, minIntervalMs);
      lastAllowed = result.state;
      return result.allowed;
    },
    forget(key: string){
      delete lastAllowed[key];
    },
  };
}

// Stateless form of createKeyedRateGate for callers that have to keep the
// state somewhere serializable (e.g. a Durable Object's WebSocket
// attachment, so it survives hibernation). Takes the previous state, returns
// whether `key` may pass plus the state to store. Entries older than
// `minIntervalMs` are pruned on every call - they can no longer block
// anything - so the state only ever holds keys seen within the last window.
export type RateGateState = Record<string, number>;
export function rateGateAllow(
  state: RateGateState | undefined, key: string, minIntervalMs: number, now = Date.now(),
): { allowed: boolean, state: RateGateState }{
  const next: RateGateState = {};
  for(const [k, at] of Object.entries(state ?? {})){
    if(now - at < minIntervalMs) next[k] = at;
  }
  if(key in next) return { allowed: false, state: next };
  next[key] = now;
  return { allowed: true, state: next };
}
