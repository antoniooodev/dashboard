import { spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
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

const root = fileURLToPath(new URL("../", import.meta.url));
process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= "3";
const requireNext = createRequire(
  createRequire(import.meta.url).resolve("next/package.json"),
);
const sharp = requireNext("sharp");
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
const output = path.join(root, "output", "desktop");
await mkdir(output, { recursive: true });
const stage = await mkdtemp(path.join(tmpdir(), "forma-desktop-build-"));
const appDir = path.join(stage, "app");
await cp(path.join(root, "apps/desktop"), appDir, { recursive: true });
await writeFile(
  path.join(appDir, "package.json"),
  JSON.stringify({
    name: "forma-desktop",
    productName: "Forma",
    version: meta.version,
    description: "Forma workspace desktop application",
    main: "main.cjs",
    author: "Forma",
    private: true,
  }),
);
for (const name of ["tokens", "base", "components"])
  await cp(
    path.join(root, `apps/web/app/styles/${name}.css`),
    path.join(appDir, `${name}.css`),
  );
const mark = path.join(root, "apps/web/app/icon.svg");
await cp(mark, path.join(appDir, "icon.svg"));
await sharp(mark)
  .resize(384, 384)
  .extend({ top: 64, bottom: 64, left: 64, right: 64, background: "#ffffff" })
  .png()
  .toFile(path.join(appDir, "icon.png"));
await cp(
  path.join(
    root,
    "node_modules/@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2",
  ),
  path.join(appDir, "host-grotesk.woff2"),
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
    CHAT_API_ORIGIN: "",
    CUSTOM_DOMAIN_ROUTING: "0",
    NEXT_TELEMETRY_DISABLED: "1",
  },
});

for (const [platform, arch] of targets) {
  const runtime = path.join(stage, `runtime-${platform}-${arch}`);
  await mkdir(runtime, { recursive: true });
  for (const name of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"])
    await cp(path.join(root, name), path.join(runtime, name));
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
    { cwd: runtime },
  );
  // Package a real platform-specific PostgreSQL distribution. Preserve the
  // upstream symlink manifest in archives whose operating system supports it.
  const binary = path.join(
    runtime,
    "node_modules",
    "@embedded-postgres",
    `${platform}-${arch}`,
  );
  const links = JSON.parse(
    await readFile(path.join(binary, "native/pg-symlinks.json"), "utf8").catch(
      (error) => {
        if (platform === "win32" && error.code === "ENOENT") return "[]";
        throw error;
      },
    ),
  );
  for (const link of links) {
    await mkdir(path.dirname(path.join(binary, link.target)), {
      recursive: true,
    });
    await symlink(link.source, path.join(binary, link.target)).catch(
      (error) => {
        if (error.code !== "EEXIST") throw error;
      },
    );
  }
  await rm(path.join(runtime, "node_modules/.bin"), {
    recursive: true,
    force: true,
  });
  for (const name of [
    "apps/api/dist",
    "apps/api/migrations",
    "apps/web/.next",
    "apps/web/public",
    "apps/web/next.config.mjs",
    "scripts/desktop-standalone.mjs",
    "scripts/migrate-release.mjs",
    "scripts/staging-seed-project.mjs",
  ]) {
    await mkdir(path.dirname(path.join(runtime, name)), { recursive: true });
    await cp(path.join(root, name), path.join(runtime, name), {
      recursive: true,
      filter: (source) => !source.includes(`${path.sep}.next${path.sep}cache`),
    });
  }
  const nativePlatform = platform === process.platform;
  const format =
    values.format ??
    (values.run
      ? "dir"
      : platform === "darwin"
        ? "dmg"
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
    publish: null,
    mac: {
      icon: path.join(appDir, "icon.png"),
      category: "public.app-category.business",
      ...(process.env.CSC_LINK || process.env.CSC_NAME
        ? {}
        : { identity: "-", notarize: false }),
      extendInfo: {
        NSCameraUsageDescription:
          "Forma utilizza la fotocamera durante le riunioni.",
        NSMicrophoneUsageDescription:
          "Forma utilizza il microfono durante le riunioni.",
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
