import assert from "node:assert/strict";
import { test } from "node:test";
import { linkedScreen } from "../frontend/app/(faldone)/entry-link.ts";

const w = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const read = (parameters) => {
  const path = linkedScreen(new URLSearchParams(parameters));
  if (!path) return "";
  const url = new URL(path, "http://forma.test");
  return [url.pathname, Object.fromEntries(url.searchParams)];
};

test("saved addresses open the matching screen", () => {
  assert.deepEqual(read({ w }), ["/settimana", { w }]);
  assert.deepEqual(read({ w, note: id }), [
    "/documenti",
    { w, sheet: "note:" + id },
  ]);
  assert.deepEqual(read({ w, meeting_room: id }), [
    "/riunioni",
    { w, room: id },
  ]);
  assert.deepEqual(read({ w, calendar_sync: "success" }), [
    "/agenda",
    { w, sheet: "calendars:", calendar_sync: "success" },
  ]);
  assert.deepEqual(read({ notifications: "1" }), [
    "/profilo",
    { section: "inbox" },
  ]);
});

test("an address without a valid target opens nothing by itself", () => {
  assert.equal(read({}), "");
  assert.equal(read({ w: "//example.test" }), "");
  assert.equal(read({ note: id }), "");
  assert.deepEqual(read({ w, note: "../x" }), ["/settimana", { w }]);
});
