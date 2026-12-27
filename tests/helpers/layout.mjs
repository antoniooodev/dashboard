// Accessibility and overflow rules that every Faldone screen follows.
// Set TEST_SCREENSHOTS to a folder to keep an image of each state.
import assert from "node:assert/strict";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";

const images = process.env.TEST_SCREENSHOTS;

export async function checkLayout(page, name) {
  // The edge of the board cuts what is only partly in view, so it shows all.
  const board = page
    .frames()
    .find((frame) => frame.url().endsWith("/todotree"));
  if (
    await board
      ?.evaluate(() => {
        const fit =
          document.querySelector(".node") && document.querySelector("#fit");
        fit?.click();
        return Boolean(fit);
      })
      .catch(() => false)
  )
    await page.waitForTimeout(400);
  // Slides and color changes must finish first.
  await page.waitForTimeout(500);
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter(
          ({ effect }) => effect?.getComputedTiming().endTime !== Infinity,
        )
        .map(({ finished }) => finished),
    ),
  );
  if (images) await page.screenshot({ path: join(images, name + ".png") });
  const { violations } = await new AxeBuilder({ page })
    // What is inside a document is the work of its author.
    .exclude("[data-docx-page-surface]")
    .exclude(".rpv-thumbnail")
    // Nobody can reach the screen that waits behind a window.
    .exclude(".app-screen:has(> [inert])")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  assert.deepEqual(
    violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map(({ target }) => target),
    })),
    [],
    name,
  );
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
    name + " must not scroll sideways.",
  );
}
