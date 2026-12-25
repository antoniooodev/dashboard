/**
 * Above 840px the account, administration and platform entries live in the
 * account panel above the sidebar footer. Entries outside the panel, such as
 * the theme switch, are returned as they are. For panel entries the panel's
 * open state decides, not visibility: a closing panel stays on screen during
 * its exit transition but no longer takes clicks. Right after a reload the
 * first click can land before hydration, so the opening is retried. The
 * mobile drawer shows the same entries inline.
 */
export async function accountItem(
  page,
  name,
  { role = "button", ...options } = {},
) {
  const item = page.getByRole(role, { name, ...options });
  if ((page.viewportSize()?.width ?? 1280) <= 840) return item;
  // Reads once without waiting, because a closing panel can remove the entry.
  const outside = await item.evaluateAll(
    ([element]) => element !== undefined && !element.closest("#account-panel"),
  );
  if (outside) return item;
  const trigger = page.getByRole("button", { name: "Account e impostazioni" });
  await trigger.waitFor();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if ((await trigger.getAttribute("aria-expanded")) === "true") break;
    await trigger.click();
    await page.waitForTimeout(150);
  }
  return item;
}
