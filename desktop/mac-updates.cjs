const { spawn, execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { EventEmitter } = require("node:events");
const { constants, createReadStream } = require("node:fs");
const { access, mkdir, stat } = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");

const repository = "antoniooodev/dashboard";
const bundleId = "com.forma.workspace";
const run = promisify(execFile);
/** Applications opened from the Finder do not know the folders of the shell. */
const places = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"];

/** GitHub CLI is missing or signed out, so the private releases stay closed. */
class SignedOut extends Error {}

/**
 * The GitHub CLI reads the private releases with the sign-in of the person.
 * Forma never sees or stores the credential.
 */
async function github(args, timeout = 60_000) {
  for (const command of places) {
    try {
      const { stdout } = await run(command, args, {
        timeout,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1" },
      });
      return stdout;
    } catch (error) {
      if (error.code === "ENOENT") continue;
      // The CLI ends with 4 when it needs a sign-in.
      if (error.code === 4) throw new SignedOut();
      throw error;
    }
  }
  throw new SignedOut();
}

/** The newest published release that this computer can install. */
function newestRelease(releases, version, arch, semver) {
  return releases
    .filter(
      ({ draft, tag_name: tag }) =>
        !draft && tag.startsWith("v") && semver.valid(tag) === tag.slice(1),
    )
    .map((release) => {
      const next = release.tag_name.slice(1);
      const name = `Forma-${next}-darwin-${arch}.zip`;
      return {
        version: next,
        tag: release.tag_name,
        file: release.assets.find((asset) => asset.name === name),
      };
    })
    .filter(
      (release) =>
        release.file?.state === "uploaded" &&
        /^sha256:[0-9a-f]{64}$/.test(release.file.digest ?? "") &&
        semver.gt(release.version, version) &&
        (semver.prerelease(version) || !semver.prerelease(release.version)),
    )
    .sort((a, b) => semver.rcompare(a.version, b.version))[0];
}

async function checksum(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return "sha256:" + hash.digest("hex");
}

// Waits for Forma to end, then puts the new application in the place of the
// old one. The old one comes back if the new one cannot take its place.
const swap = `
pid=$1; target=$2; folder=$3; reopen=$4; tries=0
while kill -0 "$pid" 2>/dev/null; do
  tries=$((tries + 1)); [ "$tries" -gt 600 ] && exit 1
  sleep 0.2
done
if mv "$target" "$folder/previous.app"; then
  mv "$folder/new/Forma.app" "$target" || mv "$folder/previous.app" "$target"
fi
[ "$reopen" = yes ] && open "$target"
[ -d "$target" ] && rm -rf "$folder"
`;

/**
 * Updates an application without an Apple signature, which the updater of
 * macOS refuses. It offers the same steps as `electron-updater`.
 */
function createMacUpdater({
  version,
  bundle,
  semver,
  arch = process.arch,
  gh = github,
}) {
  const parent = path.dirname(bundle);
  // On the same disk as the application, so that a rename is enough.
  const folder = path.join(parent, ".Forma-update");
  const unpacked = path.join(folder, "new");
  const app = path.join(unpacked, "Forma.app");
  let release;
  const events = new EventEmitter();

  /** Electron reads an `asar` file as a folder, so its own `fs` cannot remove an application. */
  const discard = () => run("/bin/rm", ["-rf", folder]);

  /** The files are whole, and they are Forma. Returns their version. */
  async function verify() {
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    const read = async (key) =>
      (
        await run("/usr/bin/plutil", [
          "-extract",
          key,
          "raw",
          "-o",
          "-",
          path.join(app, "Contents", "Info.plist"),
        ])
      ).stdout.trim();
    if ((await read("CFBundleIdentifier")) !== bundleId)
      throw new Error("The download is not the expected application.");
    return read("CFBundleShortVersionString");
  }
  async function verifyRelease() {
    if ((await verify()) !== release.version)
      throw new Error("The download is not the expected application.");
  }

  return {
    on: (name, listener) => events.on(name, listener),
    /** The newer version that an earlier visit downloaded and checked. */
    async waiting() {
      if (!(await stat(app).catch(() => undefined))) return undefined;
      const found = await verify().catch(() => undefined);
      return found && semver.valid(found) && semver.gt(found, version)
        ? found
        : undefined;
    },
    /** macOS can stop the script of an update before it removes the previous version. */
    async clean() {
      const previous = path.join(folder, "previous.app");
      if (await stat(previous).catch(() => undefined)) await discard();
    },
    async checkForUpdates() {
      release = newestRelease(
        JSON.parse(await gh(["api", `repos/${repository}/releases`])),
        version,
        arch,
        semver,
      );
      return {
        isUpdateAvailable: Boolean(release),
        updateInfo: { version: release?.version ?? version },
      };
    },
    /** Puts the new application beside the current one, and checks it. */
    async downloadUpdate() {
      const { file, tag } = release;
      await access(parent, constants.W_OK);
      // An earlier download that nobody installed is still good.
      if (
        await verifyRelease().then(
          () => true,
          () => false,
        )
      )
        return;
      await discard();
      let follow;
      try {
        await mkdir(unpacked, { recursive: true, mode: 0o700 });
        const archive = path.join(folder, file.name);
        // The CLI reports no progress when no terminal reads it.
        follow = setInterval(async () => {
          const size = (await stat(archive).catch(() => undefined))?.size ?? 0;
          events.emit("download-progress", {
            percent: (size / file.size) * 100,
          });
        }, 1000);
        await gh(
          [
            "release",
            "download",
            tag,
            `--repo=${repository}`,
            `--pattern=${file.name}`,
            `--dir=${folder}`,
          ],
          60 * 60_000,
        );
        clearInterval(follow);
        if (
          (await stat(archive)).size !== file.size ||
          (await checksum(archive)) !== file.digest
        )
          throw new Error("The download does not match the release.");
        await run("/usr/bin/ditto", ["-x", "-k", archive, unpacked]);
        await run("/bin/rm", [archive]);
        await verifyRelease();
      } catch (error) {
        await discard();
        throw error;
      } finally {
        clearInterval(follow);
      }
    },
    /** The new application takes the place of this one after it ends. */
    install({ pid = process.pid, reopen = true } = {}) {
      spawn(
        "/bin/sh",
        [
          "-c",
          swap,
          "forma-update",
          String(pid),
          bundle,
          folder,
          reopen ? "yes" : "no",
        ],
        {
          detached: true,
          stdio: "ignore",
        },
      ).unref();
    },
  };
}

/** The place of the application, or nothing where macOS cannot replace it. */
function installedBundle(executable) {
  const bundle = path.resolve(executable, "../../..");
  return bundle.endsWith(".app") &&
    !bundle.startsWith("/Volumes/") &&
    !bundle.includes("/AppTranslocation/")
    ? bundle
    : undefined;
}

module.exports = {
  createMacUpdater,
  installedBundle,
  newestRelease,
  SignedOut,
};
