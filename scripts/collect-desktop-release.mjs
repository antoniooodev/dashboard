import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { load } from "js-yaml";
import semver from "semver";

const native = process.argv[2] === "--native";
const [releaseTag, artifactSource, destination] = process.argv.slice(2);
const tag = native
  ? process.env.FORMA_RELEASE_TAG ||
    `v${JSON.parse(await readFile("package.json", "utf8")).version}`
  : releaseTag;
const source = native
  ? join("output", "desktop", `${process.platform}-${process.arch}`)
  : artifactSource;
const version = tag?.slice(1);
assert.ok(
  tag?.startsWith("v") && semver.valid(version) === version,
  "Invalid release tag",
);
assert.ok(
  source && (native || destination),
  "Artifact source and destination are required",
);
const expected = [
  `Forma-${version}-darwin-arm64.dmg`,
  `Forma-${version}-darwin-arm64.zip`,
  `Forma-${version}-win32-x64.exe`,
  `Forma-${version}-linux-x64.AppImage`,
  `Forma-${version}-linux-x64.deb`,
].filter(
  (name) => !native || name.includes(`-${process.platform}-${process.arch}.`),
);
assert.ok(expected.length > 0, "Unsupported release platform");
const files = new Map();
for (const entry of await readdir(source, {
  recursive: !native,
  withFileTypes: true,
})) {
  if (!entry.isFile()) continue;
  const name = entry.name;
  if (
    !expected.includes(name) &&
    !expected.some((file) => name === `${file}.blockmap`) &&
    (!/^[\w.-]+\.yml$/.test(name) || name.startsWith("builder-"))
  )
    continue;
  assert.ok(!files.has(name), `Duplicate asset ${name}`);
  files.set(name, join(entry.parentPath, name));
}
for (const name of expected)
  assert.ok(files.has(name), `Missing installer ${name}`);

async function digest(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

const covered = new Set();
for (const [name, file] of files) {
  if (!name.endsWith(".yml")) continue;
  const info = load(await readFile(file, "utf8"));
  assert.equal(info.version, version, `Version mismatch in ${name}`);
  assert.ok(
    Array.isArray(info.files) && info.files.length > 0,
    `Missing update files in ${name}`,
  );
  for (const metadata of info.files) {
    assert.ok(
      expected.includes(metadata.url) &&
        basename(metadata.url) === metadata.url,
      `Invalid update asset in ${name}`,
    );
    const installer = files.get(metadata.url);
    assert.equal(
      (await stat(installer)).size,
      metadata.size,
      `Incorrect size for ${metadata.url}`,
    );
    assert.equal(
      await digest(installer, "sha512", "base64"),
      metadata.sha512,
      `Incorrect SHA-512 for ${metadata.url}`,
    );
    covered.add(metadata.url);
  }
}
for (const name of expected)
  assert.ok(covered.has(name), `Missing update metadata for ${name}`);

if (!native) {
  await mkdir(destination, { recursive: true });
  const checksums = [];
  for (const name of [...files.keys()].sort()) {
    const output = join(destination, name);
    await copyFile(files.get(name), output);
    checksums.push(`${await digest(output, "sha256", "hex")}  ${name}`);
  }
  await writeFile(join(destination, "SHA256SUMS"), checksums.join("\n") + "\n");
}
console.log(
  `Verified ${expected.length} installers and their update metadata for ${tag}.`,
);
