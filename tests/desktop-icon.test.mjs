import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createDesktopIcon } from "../scripts/desktop-icon.mjs";

const requireNext = createRequire(
  createRequire(new URL("../frontend/package.json", import.meta.url)).resolve(
    "next/package.json",
  ),
);
const sharp = requireNext("sharp");

test("Desktop icon preserves the Forme mark on an opaque tile with transparent margins", async () => {
  const mark = fileURLToPath(
    new URL("../frontend/app/icon.svg", import.meta.url),
  );
  const icon = await createDesktopIcon(mark);
  const { data, info } = await sharp(icon)
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 1024);
  assert.equal(info.height, 1024);
  assert.equal(info.channels, 4);

  function pixel(x, y) {
    const offset = (y * info.width + x) * info.channels;
    return Array.from(data.subarray(offset, offset + info.channels));
  }

  for (const [x, y] of [
    [0, 0],
    [512, 32],
    [32, 512],
    [991, 512],
    [512, 991],
    [1023, 1023],
  ]) {
    assert.equal(pixel(x, y)[3], 0, `Transparent margin at ${x}, ${y}`);
  }
  // The gaps between the four shapes must remain opaque on dark and light docks.
  assert.deepEqual(pixel(512, 512), [255, 255, 255, 255]);
  assert.deepEqual(pixel(358, 358), [91, 91, 214, 255]);
  assert.deepEqual(pixel(666, 358), [20, 20, 30, 255]);
  assert.equal(pixel(666, 666)[3], 255);
});
