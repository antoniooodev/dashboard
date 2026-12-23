// In-memory object storage and antivirus for interface checks on this computer.
// It proves nothing about the real services, which the CI workflow exercises.
import { createServer } from "node:http";
import { createServer as createSocketServer } from "node:net";

/** The scanner double rejects any content with this text. */
export const rejectedText = "SYNTHETIC-REJECTED-CONTENT";
const [objectPort = 4392, scannerPort = 4393] = process.argv
  .slice(2)
  .map(Number);

const objects = new Map();
const storage = createServer((request, response) => {
  const key = new URL(request.url, "http://127.0.0.1").pathname;
  const parts = [];
  request.on("data", (part) => parts.push(part));
  request.on("end", () => {
    if (request.method === "PUT") {
      objects.set(key, Buffer.concat(parts));
      return response.writeHead(200, { etag: '"synthetic"' }).end();
    }
    if (request.method === "DELETE") {
      objects.delete(key);
      return response.writeHead(204).end();
    }
    const bytes = objects.get(key);
    if (!bytes) return response.writeHead(404).end();
    response.writeHead(200, { "content-length": bytes.length });
    response.end(request.method === "HEAD" ? undefined : bytes);
  });
});
const scanner = createSocketServer((socket) => {
  let received = Buffer.alloc(0);
  let answered = false;
  socket.on("error", () => undefined);
  socket.on("data", (part) => {
    received = Buffer.concat([received, part]);
    // Every scan ends with an empty chunk.
    if (answered || !received.subarray(-4).equals(Buffer.alloc(4))) return;
    answered = true;
    socket.end(
      received.includes(rejectedText)
        ? "stream: Synthetic FOUND\0"
        : "stream: OK\0",
    );
  });
});
storage.listen(objectPort, "127.0.0.1");
scanner.listen(scannerPort, "127.0.0.1");
