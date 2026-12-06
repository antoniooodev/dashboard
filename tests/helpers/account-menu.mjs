/**
 * Above 840px the account, administration and platform entries live in the
 * account panel beside the rail. Opens it when the entry is not on screen
 * (the mobile drawer shows the same entries inline). Right after a reload
 * the first click can land before hydration, so the opening is retried.
 */
export async function accountItem(
  page,
  name,
  { role = "button", ...options } = {},
) {
  const item = page.getByRole(role, { name, ...options });
  if ((page.viewportSize()?.width ?? 1280) <= 840) return item;
  if (await item.first().isVisible()) return item;
  const trigger = page.getByRole("button", { name: "Account e impostazioni" });
  await trigger.waitFor();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if ((await trigger.getAttribute("aria-expanded")) === "true") break;
    await trigger.click();
    await page.waitForTimeout(150);
  }
  return item;
}
