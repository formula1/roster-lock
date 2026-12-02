// Can the coordinator open a TCP connection to ip:port? While negotiating, a
// match-agent holds a placeholder listener on its game port, so success
// means another player could reach this one's game when it hosts.
// Imported lazily: "cloudflare:sockets" only exists in the Workers runtime,
// and tests inject their own probe instead.
const PROBE_TIMEOUT_MS = 3000;

export async function probeTcp(ip: string, port: number): Promise<boolean> {
  if (!ip || ip === "unknown") return false;
  const { connect } = await import("cloudflare:sockets");
  const socket = connect({ hostname: ip, port });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      socket.opened,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), PROBE_TIMEOUT_MS); }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    socket.close().catch(() => {});
  }
}
