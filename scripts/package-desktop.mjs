import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import {
  cp,
  chmod,
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { build, Platform, Arch } from "electron-builder";
import semver from "semver";
import { createDesktopIcon } from "./desktop-icon.mjs";
import { buildVault } from "./package-vault.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= "3";
for (const name of [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
]) {
  if (process.env[name] === "") delete process.env[name];
}
const { values } = parseArgs({
  options: {
    platform: { type: "string" },
    arch: { type: "string" },
    format: { type: "string" },
    all: { type: "boolean" },
    run: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "pnpm desktop:build [--platform darwin|linux|win32] [--arch arm64|x64] [--format dir|dmg|zip|AppImage|deb|tar.gz|nsis] [--all]",
  );
  process.exit(0);
}
const targets = values.all
  ? [
      ["darwin", "arm64"],
      ["darwin", "x64"],
      ["linux", "x64"],
      ["linux", "arm64"],
      ["win32", "x64"],
    ]
  : [[values.platform ?? process.platform, values.arch ?? process.arch]];
for (const [platform, arch] of targets) {
  if (
    !["darwin", "linux", "win32"].includes(platform) ||
    !["x64", "arm64"].includes(arch) ||
    (platform === "win32" && arch !== "x64")
  )
    throw new Error("Unsupported desktop platform or architecture.");
}
const meta = JSON.parse(
  await readFile(path.join(root, "package.json"), "utf8"),
);
const releaseTag = process.env.FORMA_RELEASE_TAG;
if (releaseTag) {
  const version = releaseTag.slice(1);
  if (!releaseTag.startsWith("v") || semver.valid(version) !== version)
    throw new Error(
      "Release tags must use vMAJOR.MINOR.PATCH with an optional prerelease.",
    );
  meta.version = version;
}
const macSigned = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
const output = path.join(root, "output", "desktop");
await mkdir(output, { recursive: true });
const stage = await mkdtemp(path.join(tmpdir(), "forma-desktop-build-"));
const appDir = path.join(stage, "app");
await cp(path.join(root, "desktop"), appDir, { recursive: true });
await writeFile(
  path.join(appDir, "package.json"),
  JSON.stringify({
    name: "forma-desktop",
    productName: "Forma",
    version: meta.version,
    description: "Forma workspace desktop application",
    main: "main.cjs",
    author: "Forma",
    homepage: "https://github.com/antoniooodev/dashboard",
    macSigned,
    private: true,
  }),
);
const mark = path.join(root, "frontend/app/icon.svg");
await cp(mark, path.join(appDir, "icon.svg"));
await writeFile(path.join(appDir, "icon.png"), await createDesktopIcon(mark));
await cp(
  path.join(
    root,
    "frontend/node_modules/@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2",
  ),
  path.join(appDir, "archivo.woff2"),
);
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    cwd: root,
    shell: process.platform === "win32" && command === "pnpm",
    ...options,
  });
  if (result.status !== 0)
    throw new Error(
      `${command} failed (${result.status ?? result.error?.code}).`,
    );
}
run("pnpm", ["build"], {
  env: {
    ...process.env,
    NODE_ENV: "production",
    CORE_API_ORIGIN: "http://127.0.0.1:55391",
    CHAT_API_ORIGIN: "http://127.0.0.1:55392",
    CUSTOM_DOMAIN_ROUTING: "0",
    NEXT_TELEMETRY_DISABLED: "1",
  },
});
const packageVault = await buildVault();

const nodeVersion = "24.24.0";
const nodeChecksums = {
  "darwin-arm64":
    "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
  "darwin-x64":
    "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
  "linux-arm64":
    "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8",
  "linux-x64":
    "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937",
  "win32-x64":
    "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e",
};
async function download(url, file, checksum) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(180_000),
    redirect: "error",
  });
  if (!response.ok || !response.body)
    throw new Error(`Node runtime download failed (${response.status}).`);
  await pipeline(response.body, createWriteStream(file));
  const digest = createHash("sha256")
    .update(await readFile(file))
    .digest("hex");
  if (digest !== checksum) throw new Error("Node runtime checksum mismatch.");
}
async function packageNode(runtime, platform, arch) {
  const base = `https://nodejs.org/dist/v${nodeVersion}/`;
  const checksum = nodeChecksums[`${platform}-${arch}`];
  if (platform === "win32") {
    await download(
      base + "win-x64/node.exe",
      path.join(runtime, "node.exe"),
      checksum,
    );
    await download(
      `https://raw.githubusercontent.com/nodejs/node/v${nodeVersion}/LICENSE`,
      path.join(runtime, "NODE-LICENSE.txt"),
      "0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b",
    );
  } else {
    const name = `node-v${nodeVersion}-${platform}-${arch}`;
    const archive = path.join(stage, name + ".tar.gz");
    await download(base + name + ".tar.gz", archive, checksum);
    run("tar", [
      "-xzf",
      archive,
      "-C",
      stage,
      `${name}/bin/node`,
      `${name}/LICENSE`,
    ]);
    await cp(path.join(stage, name, "bin/node"), path.join(runtime, "node"));
    await chmod(path.join(runtime, "node"), 0o755);
    await cp(
      path.join(stage, name, "LICENSE"),
      path.join(runtime, "NODE-LICENSE.txt"),
    );
  }
}

/**
 * The media server of the calls comes from this computer, because its authors
 * publish none for macOS. It needs the macOS that Homebrew built it for.
 */
const mediaVersion = "1.14.1";
async function packageMediaServer(runtime, platform, arch) {
  if (
    platform !== "darwin" ||
    platform !== process.platform ||
    arch !== process.arch
  ) {
    console.warn(`Calls are left out of the package for ${platform}-${arch}.`);
    return;
  }
  const found = spawnSync("which", ["livekit-server"], { encoding: "utf8" });
  const program = found.status === 0 && (await realpath(found.stdout.trim()));
  const version =
    program && spawnSync(program, ["--version"], { encoding: "utf8" }).stdout;
  if (version?.trim() !== `livekit-server version ${mediaVersion}`)
    throw new Error(
      `Calls need LiveKit ${mediaVersion} on this computer: brew install livekit`,
    );
  const libraries = spawnSync("otool", ["-L", program], { encoding: "utf8" })
    .stdout.trim()
    .split("\n")
    .slice(1);
  if (!libraries.every((line) => /^\s+\/(usr\/lib|System)\//.test(line)))
    throw new Error("The media server needs libraries of this computer.");
  const copy = path.join(runtime, "livekit-server");
  await cp(program, copy);
  await chmod(copy, 0o755);
  for (const name of ["LICENSE", "NOTICE"])
    await cp(
      path.join(path.dirname(program), "..", name),
      path.join(runtime, `LIVEKIT-${name}.txt`),
    );
}

for (const [platform, arch] of targets) {
  const runtime = path.join(stage, `runtime-${platform}-${arch}`);
  await mkdir(runtime, { recursive: true });
  await packageNode(runtime, platform, arch);
  await packageMediaServer(runtime, platform, arch);
  const packages = [".", "backend", "frontend"];
  for (const directory of packages) {
    const target = path.join(runtime, directory);
    await mkdir(target, { recursive: true });
    for (const name of [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
    ])
      await cp(path.join(root, directory, name), path.join(target, name));
    run(
      "pnpm",
      [
        "install",
        "--prod",
        "--frozen-lockfile",
        "--ignore-scripts",
        "--node-linker=hoisted",
        `--os=${platform}`,
        `--cpu=${arch}`,
      ],
      { cwd: target },
    );
  }
  // Package a real platform-specific PostgreSQL distribution. Preserve the
  // upstream symlink manifest in archives whose operating system supports it.
  const binary = path.join(
    runtime,
    "node_modules",
    "@embedded-postgres",
    `${platform === "win32" ? "windows" : platform}-${arch}`,
  );
  for (const executable of ["postgres", "pg_ctl", "initdb"]) {
    await access(
      path.join(
        binary,
        "native",
        "bin",
        executable + (platform === "win32" ? ".exe" : ""),
      ),
    );
  }
  const manifest = path.join(binary, "native/pg-symlinks.json");
  const links = JSON.parse(
    await readFile(manifest, "utf8").catch(async (error) => {
      if (platform !== "win32" || error.code !== "ENOENT") throw error;
      await writeFile(manifest, "[]");
      return "[]";
    }),
  );
  for (const link of links) {
    const target = path.join(binary, link.target);
    const source = path.join(binary, link.source);
    await mkdir(path.dirname(target), { recursive: true });
    await symlink(path.relative(path.dirname(target), source), target).catch(
      (error) => {
        if (error.code !== "EEXIST") throw error;
      },
    );
    await access(target);
  }
  for (const directory of packages)
    await rm(path.join(runtime, directory, "node_modules/.bin"), {
      recursive: true,
      force: true,
    });
  for (const name of [
    "backend/dist",
    "backend/migrations",
    "frontend/.next",
    "frontend/public",
    "frontend/todotree",
    "frontend/next.config.mjs",
    "scripts/desktop-standalone.mjs",
    "scripts/desktop-conversations.mjs",
    "scripts/demo/colleague.mjs",
    "scripts/demo/voice.mjs",
    "scripts/demo/words.mjs",
    "backend/scripts/chat-access.mjs",
    "backend/services/chat/server.mjs",
    "scripts/desktop-vault.mjs",
    "scripts/loopback-only.mjs",
    "backend/scripts/migrate-release.mjs",
    "scripts/staging-seed-project.mjs",
  ]) {
    await mkdir(path.dirname(path.join(runtime, name)), { recursive: true });
    await cp(path.join(root, name), path.join(runtime, name), {
      recursive: true,
      filter: (source) => !source.includes(`${path.sep}.next${path.sep}cache`),
    });
  }
  await packageVault(runtime);
  const nativePlatform = platform === process.platform;
  const format =
    values.format ??
    (values.run
      ? "dir"
      : platform === "darwin"
        ? "dmg,zip"
        : platform === "win32"
          ? nativePlatform
            ? "nsis"
            : "zip"
          : nativePlatform
            ? "AppImage,deb"
            : "tar.gz");
  const platformOptions =
    platform === "darwin"
      ? Platform.MAC
      : platform === "win32"
        ? Platform.WINDOWS
        : Platform.LINUX;
  const destination = path.join(output, `${platform}-${arch}`);
  const types = format.split(",");
  let afterInstall;
  if (platform === "linux" && types.includes("deb")) {
    const builderRequire = createRequire(
      createRequire(import.meta.url).resolve("electron-builder/package.json"),
    );
    const builderRoot = path.dirname(
      builderRequire.resolve("app-builder-lib/package.json"),
    );
    const upstream = await readFile(
      path.join(builderRoot, "templates/linux/after-install.tpl"),
      "utf8",
    );
    afterInstall = path.join(stage, "linux-after-install.sh");
    await writeFile(
      afterInstall,
      upstream +
        "\n# Keep Chromium's sandbox usable on Ubuntu when unprivileged user namespaces are restricted.\nchown root:root '/opt/${sanitizedProductName}/chrome-sandbox'\nchmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox'\n",
      { mode: 0o755 },
    );
  }
  const config = {
    appId: "com.forma.workspace",
    productName: "Forma",
    electronVersion: meta.devDependencies.electron,
    ...(macSigned && platform === "darwin" ? { forceCodeSigning: true } : {}),
    directories: { app: appDir, output: destination },
    artifactName: `Forma-${meta.version}-${platform}-${arch}.\${ext}`,
    files: ["**/*", "!**/node_modules/**"],
    afterPack: async (context) => {
      const resources =
        platform === "darwin"
          ? path.join(context.appOutDir, "Forma.app", "Contents", "Resources")
          : path.join(context.appOutDir, "resources");
      await cp(runtime, path.join(resources, "runtime"), {
        recursive: true,
        verbatimSymlinks: true,
      });
    },
    npmRebuild: false,
    asar: true,
    electronFuses: {
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      onlyLoadAppFromAsar: true,
      grantFileProtocolExtraPrivileges: false,
      ...(platform !== "linux"
        ? { enableEmbeddedAsarIntegrityValidation: true }
        : {}),
    },
    publish: {
      provider: "github",
      owner: "antoniooodev",
      repo: "dashboard",
      private: true,
    },
    mac: {
      icon: path.join(appDir, "icon.png"),
      category: "public.app-category.business",
      entitlements: path.join(appDir, "entitlements.plist"),
      entitlementsInherit: path.join(appDir, "entitlements.plist"),
      ...(macSigned ? {} : { identity: "-", notarize: false }),
      extendInfo: {
        NSCameraUsageDescription: "Forma uses the camera during meetings.",
        NSMicrophoneUsageDescription:
          "Forma uses the microphone during meetings.",
      },
    },
    win: {
      icon: path.join(appDir, "icon.png"),
      ...(nativePlatform ? {} : { signAndEditExecutable: false }),
    },
    linux: {
      icon: path.join(appDir, "icon.png"),
      category: "Office",
      executableName: "forma",
      maintainer: "Forma <desktop@forma.invalid>",
    },
    ...(afterInstall ? { deb: { afterInstall } } : {}),
  };
  await build({
    projectDir: root,
    targets: platformOptions.createTarget(types, Arch[arch]),
    publish: "never",
    config,
  });
  if (values.run) {
    if (!nativePlatform || arch !== process.arch)
      throw new Error("Run requires the host platform and architecture.");
    const entries = await readdir(destination);
    const nativeDir = entries.find(
      (name) => name.endsWith("-unpacked") || name.startsWith("mac"),
    );
    const executable =
      platform === "darwin"
        ? path.join(destination, nativeDir, "Forma.app/Contents/MacOS/Forma")
        : path.join(
            destination,
            nativeDir,
            platform === "win32" ? "Forma.exe" : "forma",
          );
    run(executable, []);
  }
}
await rm(stage, { recursive: true, force: true });
