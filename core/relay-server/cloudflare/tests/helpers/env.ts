import { vi } from "vitest";
import { Env, RoomCoordinator } from "../../src/version-1/types";

export const TEST_WEBHOOK_SECRET = "test-webhook-secret-0123456789abcdefABCDEF";

// The coordinator a test room's matchmaker delegates to - it lives in the
// room's own config (see RoomCoordinator), so there's no DB row behind it.
export function makeFakeCoordinator(overrides: Partial<RoomCoordinator> = {}): RoomCoordinator {
  return {
    successWebhookUrl: "http://webhook.invalid/success",
    webhookSecret: TEST_WEBHOOK_SECRET,
    ...overrides,
  };
}

// Room.completeRoom/failRoom write room_stats through env.DB - this records
// those statements so tests can assert on them.
export function makeFakeEnv(){
  const statements: Array<{ sql: string, args: Array<any> }> = [];

  const DB = {
    prepare: (sql: string) => ({
      bind: (...args: Array<any>) => {
        statements.push({ sql, args });
        return {
          first: async <T>() => null as unknown as T,
          run: async () => ({ success: true }),
        };
      },
    }),
  } as any;

  const env = { DB } as unknown as Env;

  return { env, statements };
}

// successWebhook/failWebhook both end up calling the real (global) `fetch` to
// deliver the webhook - stub it so tests don't hit the network. Returns the
// list of calls so tests can assert on webhook delivery if they want to.
export function stubWebhookFetch(){
  const calls: Array<{ url: string, body: any, rawBody?: string, signature?: string }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const rawBody = init?.body as string | undefined;
    const signature = (init?.headers as Record<string, string> | undefined)?.["X-Signature"];
    calls.push({ url, body: rawBody ? JSON.parse(rawBody) : undefined, rawBody, signature });
    return new Response(null, { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}
