import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";

export async function runWorker({ name, port, cycle, close }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid worker health port.");
  let ready = false;
  let unavailable = false;
  const stop = new AbortController();
  const requestStop = () => stop.abort();
  const server = createServer((request, response) => {
    const live = request.url === "/internal/health/live";
    const readiness = request.url === "/internal/health/ready";
    const healthy = live || (readiness && ready);
    response.writeHead(
      request.method !== "GET" ? 405 : healthy ? 200 : readiness ? 503 : 404,
      { "Cache-Control": "no-store", "Content-Type": "application/json" },
    );
    response.end(
      JSON.stringify({ status: healthy ? "healthy" : "unavailable" }),
    );
  });
  process.once("SIGINT", requestStop);
  process.once("SIGTERM", requestStop);
  try {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    while (!stop.signal.aborted) {
      let delay;
      try {
        delay = await cycle();
        unavailable = false;
        ready = true;
      } catch {
        if (!unavailable) console.warn(name + " cycle unavailable");
        unavailable = true;
        ready = false;
        delay = 2_000;
      }
      if (!stop.signal.aborted)
        await wait(delay, undefined, { signal: stop.signal }).catch((error) => {
          if (!stop.signal.aborted) throw error;
        });
    }
  } finally {
    process.off("SIGINT", requestStop);
    process.off("SIGTERM", requestStop);
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await close?.();
  }
}
