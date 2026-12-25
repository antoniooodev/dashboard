import assert from "node:assert/strict";
import AxeBuilder from "@axe-core/playwright";

export async function openRecoveryEmail(browser, origin, token) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
    ignoreHTTPSErrors: true,
  });
  try {
    await context.addCookies([
      { name: "__Host-forma_session", url: origin, value: token, secure: true },
    ]);
    const page = await context.newPage();
    const profileResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/v1/me",
    );
    assert.equal((await page.goto(origin + "/precedente")).status(), 200);
    const profile = await profileResponse;
    assert.equal(
      profile.status(),
      200,
      "Forma must load the signed-in profile",
    );
    const openMenu = page.getByRole("button", { name: "Apri navigazione" });
    await openMenu.press("Enter");
    await page.getByRole("button", { name: "Centro sicurezza" }).click();
    const dialog = page.getByRole("dialog", { name: "Centro sicurezza" });
    const recovery = dialog.getByRole("group", { name: "Email di recupero" });
    await recovery.waitFor();
    return { context, page, recovery };
  } catch (error) {
    await context.close();
    throw error;
  }
}

export async function verifyRecoveryEmailInBrowser({
  browser,
  origin,
  issuer,
  token,
  username,
  password,
  freshOtp,
  replacementEmail,
  pendingLink,
}) {
  const { context, page, recovery } = await openRecoveryEmail(
    browser,
    origin,
    token,
  );
  try {
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    const audit = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    assert.deepEqual(
      audit.violations.map(({ id }) => id),
      [],
    );

    await recovery
      .getByRole("button", { name: "Cambia email di recupero" })
      .press("Enter");
    await page.waitForURL((url) => url.origin === new URL(issuer).origin);
    const authorization = new URL(page.url());
    assert.equal(authorization.searchParams.get("kc_action"), "UPDATE_EMAIL");
    assert.equal(authorization.searchParams.get("max_age"), "0");
    const login = page.locator("#kc-form-login");
    await login.locator('[name="username"]').fill(username);
    await login.locator('[name="password"]').fill(password);
    await login.locator('[type="submit"]').click();
    const factor = page.locator("#kc-otp-login-form");
    await factor.locator('[name="otp"]').fill(await freshOtp());
    await factor.locator('[type="submit"]').click();
    const update = page.locator("#kc-update-email-form");
    await update.locator('[name="email"]').fill(replacementEmail);
    await update.getByRole("button", { name: "Submit", exact: true }).click();
    await page
      .getByRole("heading", { name: "Confirmation email sent" })
      .waitFor();

    const verification = await pendingLink();
    assert.equal((await page.goto(verification.href)).status(), 200);
    await page.getByRole("heading", { name: /email updated/i }).waitFor();
    await page.getByRole("link", { name: /back to application/i }).click();
    await page.waitForURL(origin + "/precedente");
    await recovery.waitFor();
    const session = await context.cookies(origin);
    assert.equal(
      session.find((cookie) => cookie.name === "__Host-forma_session")?.value,
      token,
    );
    console.log(
      "PASS Chromium recovery email flow, mobile keyboard navigation and axe.",
    );
    return verification;
  } finally {
    await context.close();
  }
}
