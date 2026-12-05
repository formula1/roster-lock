export interface Call { method: string, url: string, body?: string, auth?: string | null }

// Answers fetch by "METHOD url" (no query string); unrouted requests fail.
export function stubFetch(routes: Record<string, (call: Call) => unknown>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = input.toString();
    const headers = new Headers(init.headers);
    const call: Call = {
      method: init.method ?? "GET", url,
      body: typeof init.body === "string" ? init.body : init.body?.toString(),
      auth: headers.get("Authorization"),
    };
    calls.push(call);
    const handler = routes[`${call.method} ${url.split("?")[0]}`];
    if (!handler) return new Response(JSON.stringify({ error: `unrouted ${call.method} ${url}` }), { status: 500 });
    return new Response(JSON.stringify(handler(call)), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  return calls;
}

export const MATCHMAKER = {
  id: "mm1", name: "Winner Stays", public_key: "ab".repeat(32), registered_at: "2026-12-01",
  status: "active", updated_at: "2026-12-02",
};
