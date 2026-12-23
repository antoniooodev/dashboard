import { createRequire } from "node:module";

const requireNext = createRequire(
  createRequire(new URL("../frontend/package.json", import.meta.url)).resolve(
    "next/package.json",
  ),
);
const sharp = requireNext("sharp");

const tile = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
    <rect x="66" y="66" width="892" height="892" rx="206" fill="#ffffff" stroke="#d3d3e0" stroke-width="4"/>
  </svg>
`);

export async function createDesktopIcon(mark) {
  // Rasterize the small favicon at native-icon resolution before scaling it.
  const foreground = await sharp(mark, { density: 1536 })
    .resize(576, 576)
    .png()
    .toBuffer();
  return sharp(tile)
    .composite([{ input: foreground, gravity: "centre" }])
    .png()
    .toBuffer();
}
