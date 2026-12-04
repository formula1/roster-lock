import { createServer, IncomingMessage, ServerResponse } from "http";
import { AddressInfo } from "net";
import { createOAuthServer, OAuthServer, OAuthServerOptions } from "./server.js";

export type StartOAuthServerOptions = Omit<OAuthServerOptions, "issuer"> & {
  /** 0 (the default) picks a free port. */
  port?: number;
  host?: string;
  /** Defaults to http://{host}:{port}. Set it when behind a proxy or another hostname. */
  issuer?: string;
};

export type RunningOAuthServer = OAuthServer & { stop(): Promise<void> };

async function toRequest(req: IncomingMessage, origin: string): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
    else if (value !== undefined) headers.set(key, value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD" && chunks.length > 0;
  return new Request(new URL(req.url ?? "/", origin), {
    method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined,
  });
}

async function sendResponse(res: ServerResponse, response: Response) {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

// Runs the example server on a real port. The issuer (and so every URL in
// the metadata) is only known once the port is, so the handler is created
// after listening.
export async function startOAuthServer(options: StartOAuthServerOptions): Promise<RunningOAuthServer> {
  const host = options.host ?? "127.0.0.1";
  let oauth: OAuthServer | undefined;
  let origin = "";

  const server = createServer(async (req, res) => {
    try {
      await sendResponse(res, await oauth!.fetch(await toRequest(req, origin)));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(error));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  origin = `http://${host}:${port}`;
  oauth = createOAuthServer({ ...options, issuer: options.issuer ?? origin });

  return {
    ...oauth,
    stop: () => new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    }),
  };
}
