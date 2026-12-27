// Writes the example orders that Spese offers to download, one for each language.
// Run it again after a change: node scripts/demo/examples.mjs
import { mkdir, writeFile } from "node:fs/promises";
import { workbook } from "./workbook.mjs";
import { orderRows, words } from "./words.mjs";

const folder = "frontend/public/examples";
await mkdir(folder, { recursive: true });
for (const [language, { order }] of Object.entries(words))
  await writeFile(
    `${folder}/order-${language}.xlsx`,
    workbook({ [order[0]]: orderRows(language, "2026-12-14") }),
  );
