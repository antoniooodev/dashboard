import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import semver from "semver";
import {
  createMacUpdater,
  installedBundle,
  newestRelease,
  SignedOut,
} from "../desktop/mac-updates.cjs";
import { createUpdateController } from "../desktop/updates.cjs";

test("Updates arrive in the background and restart Forma only on request", async () => {
  const updater = new EventEmitter();
  const seen = [];
  let downloads = 0;
  let installations = 0;
  let messages = 0;
  updater.checkForUpdates = async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: "0.2.1" },
  });
  updater.downloadUpdate = async () => {
    downloads++;
    for (const percent of [50, 50.2, 250])
      updater.emit("download-progress", { percent });
  };
  const updates = createUpdateController({
    updater,
    version: "0.2.0",
    changed: ({ phase, progress }) => seen.push([phase, progress]),
    showMessage: async () => {
      messages++;
      return { response: 0 };
    },
    install: async () => {
      installations++;
    },
  });
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(updater.allowDowngrade, false);
  await updates.install();
  assert.equal(installations, 0, "Nothing is ready yet.");
  await updates.check();
  await updates.check();
  assert.deepEqual(seen, [
    ["checking", undefined],
    ["downloading", undefined],
    ["downloading", 0.5],
    ["downloading", 1],
    ["ready", undefined],
  ]);
  const { checkedAt, ...state } = updates.state();
  assert.ok(Date.parse(checkedAt));
  assert.deepEqual(state, {
    phase: "ready",
    next: "0.2.1",
    version: "0.2.0",
    automatic: true,
  });
  assert.deepEqual([downloads, installations, messages], [1, 0, 0]);
  updates.setAutomatic(false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updates.state().automatic, false);
  assert.equal(updates.state().phase, "ready");
  await updates.check(true);
  assert.deepEqual([downloads, installations], [1, 1]);
  await updates.install();
  assert.equal(installations, 2);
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
  assert.equal(updates.state().phase, "failed");
  await updates.check(true);
  assert.equal(messages, 1);
  updater.checkForUpdates = async () => ({ isUpdateAvailable: false });
  await updates.check(true);
  assert.equal(messages, 2);
  assert.equal(updates.state().phase, "current");
});

test("Without a GitHub sign-in only a manual check explains what to do", async () => {
  let explained = 0;
  const updates = createUpdateController({
    updater: {
      checkForUpdates: async () => {
        throw new SignedOut();
      },
    },
    showMessage: async () => assert.fail("No warning is due."),
    signIn: async () => {
      explained++;
    },
  });
  await updates.check();
  assert.equal(explained, 0);
  assert.equal(updates.state().phase, "signed-out");
  await updates.check(true);
  assert.equal(explained, 1);
});

const digest = "sha256:" + "0".repeat(64);
const published = (version, changes = {}, file = {}) => ({
  tag_name: "v" + version,
  draft: false,
  assets: [
    {
      name: `Forma-${version}-darwin-arm64.zip`,
      state: "uploaded",
      size: 1,
      digest,
      ...file,
    },
  ],
  ...changes,
});

test("The newest release that this Mac can install is offered", () => {
  const newest = (releases, version = "0.2.0-beta.4") =>
    newestRelease(releases, version, "arm64", semver)?.version;
  assert.equal(
    newest(
      ["0.2.0-beta.5", "0.2.0-beta.10", "0.2.0-beta.3"].map((v) =>
        published(v),
      ),
    ),
    "0.2.0-beta.10",
  );
  assert.equal(newest([published("0.2.0-beta.4")]), undefined);
  assert.equal(newest([published("0.2.0", { draft: true })]), undefined);
  assert.equal(newest([published("0.2.0", { assets: [] })]), undefined);
  assert.equal(newest([published("0.2.0", {}, { digest: null })]), undefined);
  assert.equal(
    newest([published("0.2.0", { tag_name: "../0.2.0" })]),
    undefined,
  );
  assert.equal(newest([published("0.3.0-beta.1")], "0.2.0"), undefined);
  assert.equal(newest([published("0.3.0")], "0.2.0"), "0.3.0");
});

test("Forma is replaced only where macOS lets it stay", () => {
  const inside = "/Contents/MacOS/Forma";
  assert.equal(
    installedBundle("/Applications/Forma.app" + inside),
    "/Applications/Forma.app",
  );
  for (const place of [
    "/Volumes/Forma/Forma.app",
    "/private/var/folders/x/AppTranslocation/1/d/Forma.app",
  ])
    assert.equal(installedBundle(place + inside), undefined);
});

test(
  "A verified release takes the place of the application after it ends",
  { skip: process.platform !== "darwin" && "macOS only" },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "forma-update-test-"));
    /** A small signed application that says its version. */
    async function application(folder, version, id = "com.forma.workspace") {
      const app = join(folder, "Forma.app");
      const contents = join(app, "Contents");
      await mkdir(join(contents, "MacOS"), { recursive: true });
      await writeFile(
        join(contents, "Info.plist"),
        `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleShortVersionString</key><string>${version}</string><key>CFBundleExecutable</key><string>Forma</string><key>LSUIElement</key><true/></dict></plist>`,
      );
      const program = join(contents, "MacOS", "Forma");
      await writeFile(program, "#!/bin/sh\nexit 0\n");
      await chmod(program, 0o755);
      execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", app], {
        stdio: "ignore",
      });
      return app;
    }
    async function release(version, id) {
      const made = await application(
        join(directory, "made-" + version + id),
        version,
        id,
      );
      const archive = join(directory, `Forma-${version}-darwin-arm64.zip`);
      execFileSync("/usr/bin/ditto", [
        "-c",
        "-k",
        "--keepParent",
        made,
        archive,
      ]);
      const bytes = await readFile(archive);
      return published(
        version,
        {},
        {
          size: bytes.length,
          digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
        },
      );
    }
    let releases;
    let downloads = 0;
    const gh = async (args) => {
      if (args[0] === "api") return JSON.stringify(releases);
      downloads++;
      const value = (option) =>
        args
          .find((arg) => arg.startsWith(option + "="))
          .slice(option.length + 1);
      const name = value("--pattern");
      await copyFile(join(directory, name), join(value("--dir"), name));
    };
    const place = join(directory, "Applications");
    const bundle = await application(place, "0.2.0-beta.5");
    const updater = (version = "0.2.0-beta.5") =>
      createMacUpdater({ version, bundle, semver, arch: "arm64", gh });
    const version = async () =>
      (await readFile(join(bundle, "Contents", "Info.plist"), "utf8")).match(
        /0\.2\.0-beta\.\d+/,
      )[0];
    try {
      const good = await release("0.2.0-beta.6");
      // A changed download and another application leave nothing behind.
      for (const refused of [
        { ...good, assets: [{ ...good.assets[0], digest }] },
        await release("0.2.0-beta.7", "com.example.other"),
      ]) {
        releases = [refused];
        const wrong = updater();
        await wrong.checkForUpdates();
        await assert.rejects(wrong.downloadUpdate(), /release|expected/);
        assert.deepEqual(await readdir(place), ["Forma.app"]);
      }

      releases = [good];
      const first = updater();
      assert.equal(await first.waiting(), undefined);
      assert.deepEqual(await first.checkForUpdates(), {
        isUpdateAvailable: true,
        updateInfo: { version: "0.2.0-beta.6" },
      });
      await first.downloadUpdate();
      assert.equal(await version(), "0.2.0-beta.5");
      // The next start finds the same download ready.
      const count = downloads;
      const next = updater();
      assert.equal(await next.waiting(), "0.2.0-beta.6");
      assert.equal(
        await updater("0.2.0-beta.6").waiting(),
        undefined,
        "The version in use is not an update.",
      );
      await next.checkForUpdates();
      await next.downloadUpdate();
      assert.equal(downloads, count);

      const running = spawn("/bin/sleep", ["60"]);
      next.install({ pid: running.pid, reopen: false });
      await new Promise((resolve) => setTimeout(resolve, 600));
      assert.equal(await version(), "0.2.0-beta.5", "It waits for the end.");
      running.kill();
      for (let tries = 100; tries; tries--) {
        if (!(await stat(join(place, ".Forma-update")).catch(() => undefined)))
          break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(await version(), "0.2.0-beta.6");
      assert.deepEqual(await readdir(place), ["Forma.app"]);
      // The next start finishes a removal that macOS stopped.
      await mkdir(join(place, ".Forma-update", "previous.app", "Contents"), {
        recursive: true,
      });
      await updater("0.2.0-beta.6").clean();
      assert.deepEqual(await readdir(place), ["Forma.app"]);
      assert.equal(
        (await updater("0.2.0-beta.6").checkForUpdates()).isUpdateAvailable,
        false,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("Every part of Forma has the same version, and the settings tell what it brought", async () => {
  const read = async (file) =>
    readFile(new URL("../" + file, import.meta.url), "utf8");
  const versions = await Promise.all(
    ["", "frontend/", "backend/"].map(
      async (folder) => JSON.parse(await read(folder + "package.json")).version,
    ),
  );
  assert.equal(new Set(versions).size, 1);
  const newest = /version: "(.+?)"/.exec(
    await read("frontend/app/(faldone)/profilo/releases.ts"),
  )[1];
  assert.equal(newest, versions[0]);
});
