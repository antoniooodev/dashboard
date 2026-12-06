import assert from "node:assert/strict";
import { test } from "node:test";
import { vaultPreviewUrl } from "../apps/api/dist/vault-preview.js";

const dashboard = "http://127.0.0.1:3100";
const vault = "http://localhost:55336";

test("VAULT-01 · the dashboard exposes the Vault preview only in local mode", () => {
  assert.equal(vaultPreviewUrl(undefined, dashboard, true), undefined);
  assert.equal(vaultPreviewUrl(vault, dashboard, false), undefined);
  assert.equal(vaultPreviewUrl(vault, dashboard, true), vault);
});

test("VAULT-01 · require a distinct loopback hostname to isolate cookies", () => {
  for (const invalid of [
    "http://127.0.0.1:55336",
    "https://vault.example.test",
    "http://localhost:55336/?token=sample",
    "http://localhost:55336/#sample",
    "http://localhost:55336/signin",
    "http://synthetic@localhost:55336",
    "file://localhost/",
  ]) {
    assert.throws(() => vaultPreviewUrl(invalid, dashboard, true));
  }
});
