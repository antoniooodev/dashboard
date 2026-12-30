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

test("Desktop icon keeps the mark on an opaque tile with transparent margins", async () => {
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
    [512, 90],
    [90, 512],
    [933, 512],
    [512, 933],
    [1023, 1023],
  ]) {
    assert.equal(pixel(x, y)[3], 0, `Transparent margin at ${x}, ${y}`);
  }
  // The tile, the arch and the ball must stay opaque on dark and light docks.
  for (const [x, y, light] of [
    [512, 820, false],
    [398, 600, true],
    [600, 340, true],
  ]) {
    const [red, , , alpha] = pixel(x, y);
    assert.equal(alpha, 255);
    assert.equal(red > 200, light, `Unexpected shade at ${x}, ${y}`);
  }
  const [red, green, blue] = pixel(605, 554);
  assert.ok(red > 220 && green > 160 && blue < 120, "The ball is yellow");
});
