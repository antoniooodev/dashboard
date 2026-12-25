import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("the front end and the back end accept the same note documents", async () => {
  const [client, server] = await Promise.all(
    ["../frontend/app/note-schema.ts", "../backend/src/note-schema.ts"].map(
      (file) => readFile(new URL(file, import.meta.url), "utf8"),
    ),
  );
  assert.equal(client, server);
});
