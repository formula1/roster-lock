// The slices of Cloudflare's Durable Object API the DO helpers use, written
// out here so utils doesn't depend on @cloudflare/workers-types. The real
// DurableObjectStorage and DurableObjectTransaction (and WebSocket) satisfy
// them as is, so every helper works inside storage.transaction() too.

export interface DOStorageLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  // Always called with an array - the single-key and array overloads of
  // DurableObjectStorage.delete return different types.
  delete(keys: Array<string>): Promise<unknown>;
  list<T = unknown>(options: { prefix: string }): Promise<Map<string, T>>;
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface DOSocketLike {
  send(message: string): void;
}

// A function the DO owns, named rather than held: storage only ever keeps
// the name (and structured-clonable args), and the DO supplies the actual
// functions, by name, each time it calls in. A woken instance resolves the
// same names to its own functions, so nothing depends on memory surviving
// hibernation.
export type FnRef<AllowedFN extends string = string> = { fnId: AllowedFN, args?: any };
