import { createRequire } from "node:module";

const requireNext = createRequire(
  createRequire(new URL("../frontend/package.json", import.meta.url)).resolve(
    "next/package.json",
  ),
);
const sharp = requireNext("sharp");

/** The mark fills the 824 px shape that macOS expects inside a 1024 px icon. */
export function createDesktopIcon(mark) {
  return sharp(mark)
    .resize(824, 824)
    .extend({
      top: 100,
      bottom: 100,
      left: 100,
      right: 100,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();
}
