import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createUpdateController,
  downloadMacInstaller,
} from "../apps/desktop/updates.cjs";

test("Desktop updates are downloaded once and installed only on request", async () => {
  const updater = new EventEmitter();
  let downloads = 0;
  let installations = 0;
  let response = 1;
  updater.checkForUpdates = async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: "0.2.1" },
  });
  updater.downloadUpdate = async () => {
    downloads++;
  };
  const updates = createUpdateController({
    updater,
    showMessage: async () => ({ response }),
    install: async () => {
      installations++;
    },
  });
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowDowngrade, false);
  await updates.check();
  await updates.check();
  assert.equal(downloads, 1);
  assert.equal(installations, 0);
  response = 0;
  await updates.check(true);
  assert.equal(downloads, 1);
  assert.equal(installations, 1);
});

test("An offline update check leaves the application usable and can be retried", async () => {
  const updater = new EventEmitter();
  let messages = 0;
  updater.checkForUpdates = async () => {
    throw new Error("offline");
  };
  const updates = createUpdateController({
    updater,
    showMessage: async () => {
      messages++;
      return { response: 1 };
    },
  });
  await updates.check();
  assert.equal(messages, 0);
  await updates.check(true);
  assert.equal(messages, 1);
  updater.checkForUpdates = async () => ({ isUpdateAvailable: false });
  await updates.check(true);
  assert.equal(messages, 2);
});

test("The macOS disk image download verifies size and SHA-512 before opening", async () => {
  const directory = await mkdtemp(join(tmpdir(), "forma-update-test-"));
  const fixture = Buffer.from("synthetic installer");
  const name = `Forma-0.2.1-darwin-${process.arch}.dmg`;
  const assetUrl =
    "https://api.github.com/repos/antoniooodev/dashboard/releases/assets/12345";
  const token = "synthetic-read-only-token";
  const info = {
    version: "0.2.1",
    files: [
      {
        url: name,
        size: fixture.length,
        sha512: createHash("sha512").update(fixture).digest("base64"),
      },
    ],
    assets: [{ name, size: fixture.length, url: assetUrl }],
  };
  const response = (bytes) => ({
    ok: true,
    url: "https://release-assets.githubusercontent.com/fixture",
    body: new Response(bytes).body,
  });
  try {
    await assert.rejects(
      downloadMacInstaller(info, directory, token, async () =>
        response(Buffer.alloc(fixture.length)),
      ),
      /does not match/,
    );
    assert.deepEqual(await readdir(directory), []);
    await assert.rejects(
      downloadMacInstaller(
        {
          ...info,
          assets: [
            { name, size: fixture.length, url: "https://example.com/asset" },
          ],
        },
        directory,
        token,
        async () => {
          throw new Error("Unexpected request");
        },
      ),
      /Invalid private release asset/,
    );
    const file = await downloadMacInstaller(
      info,
      directory,
      token,
      async (url, options) => {
        assert.equal(url, assetUrl);
        assert.equal(options.headers.Authorization, `Bearer ${token}`);
        assert.equal(options.headers.Accept, "application/octet-stream");
        return response(fixture);
      },
    );
    assert.deepEqual(await readFile(file), fixture);
    assert.equal(
      await downloadMacInstaller(info, directory, token, async () => {
        throw new Error("Unexpected download");
      }),
      file,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
