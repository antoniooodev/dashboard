// Reads a calendar file apart from the service, with its own time and memory.
import { parentPort, workerData } from "node:worker_threads";
import { feedEvents } from "./calendar-feed-events.js";

const { source, feed, from, through, zone } = workerData as Record<
  string,
  string
>;
try {
  parentPort!.postMessage(feedEvents(source, feed, from, through, zone));
} catch {
  parentPort!.postMessage(null);
}
