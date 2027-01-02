import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { _electron as electron } from "playwright";

const folder = join("output", "desktop", `${process.platform}-${process.arch}`);
const packagedDirectory = process.argv[2]
  ? null
  : (await readdir(folder)).find(
      (name) =>
        name.endsWith("-unpacked") || name === "mac" || name.startsWith("mac-"),
    );
const executablePath = await realpath(
  process.argv[2] ??
    join(
      folder,
      packagedDirectory,
      process.platform === "darwin"
        ? "Forma.app/Contents/MacOS/Forma"
        : process.platform === "win32"
          ? "Forma.exe"
          : "forma",
    ),
);
const profileDirectory = await mkdtemp(join(tmpdir(), "forma-desktop-test-"));
let application, backendFailure;
async function launch() {
  backendFailure = undefined;
  application = await electron.launch({
    executablePath,
    args: [
      `--user-data-dir=${profileDirectory}`,
      "--use-fake-device-for-media-stream",
    ],
    chromiumSandbox: true,
    timeout: 60_000,
  });
  application.on("console", (message) => {
    const line = message.text();
    if (line.startsWith("FORMA_ERROR ")) backendFailure = line;
    if (line.startsWith("FORMA_") || line.startsWith("Desktop test dialog:"))
      console.log(line);
  });
  const directory = await application.evaluate(({ app }) =>
    app.getPath("userData"),
  );
  assert.equal(await realpath(directory), await realpath(profileDirectory));
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_window, options) => {
      console.error("Desktop test dialog:", options?.message);
      // The reader allows the synthetic camera and microphone.
      const media = /camera and microphone/.test(options?.message);
      return { response: media ? 1 : 0, checkboxChecked: false };
    };
  });
}
async function dashboard() {
  for (let attempt = 0; attempt < 480; attempt++) {
    if (backendFailure) throw new Error(backendFailure);
    const page = application
      .windows()
      .find((candidate) => candidate.url().startsWith("http://127.0.0.1:"));
    if (page) {
      await page
        .getByRole("navigation")
        .getByRole("link", { name: /^Projects/ })
        .first()
        .waitFor({ timeout: 60_000 });
      return page;
    }
    await wait(500);
  }
  throw new Error("The local desktop dashboard did not start.");
}
const vaultOf = (page) => page.frameLocator("iframe.vault-frame");
const inVault = (page, name) =>
  vaultOf(page).getByRole("button", { name, exact: true });
async function enterVault(page) {
  await page
    .getByRole("link", { name: /^Vault/ })
    .first()
    .click();
  await vaultOf(page)
    .getByLabel("Master password", { exact: true })
    .waitFor({ timeout: 60_000 });
}
/** Connections of the application and its services to other computers. */
function outside() {
  const family = new Set([String(application.process().pid)]);
  const processes = execFileSync("ps", ["-axo", "pid=,ppid="], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  for (let size = 0; size !== family.size;) {
    size = family.size;
    for (const [pid, parent] of processes)
      if (family.has(parent)) family.add(pid);
  }
  const connections = execFileSync(
    "lsof",
    ["-nP", "-i", "-a", "-p", [...family].join(",")],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .slice(1);
  assert.ok(connections.length > 4, "The services must be listed.");
  // Only the search for updates may leave, through the GitHub program.
  return connections.filter(
    (line) => !/^gh\s/.test(line) && !/(127\.0\.0\.1|\[::1\]):\d+/.test(line),
  );
}
const area = (page, name) =>
  page
    .getByRole("navigation")
    .getByRole("link", { name: new RegExp("^" + name) })
    .first()
    .click();
const giulia = "Giulia Rinaldi (demo)";
/** Messages and calls with the simulated colleague, and her meeting. */
async function converse(page) {
  await area(page, "Messages");
  const messages = page.locator("main");
  await messages
    .getByText(/a simulated colleague/)
    .first()
    .waitFor({ timeout: 60_000 });
  await messages.getByText(giulia).first().click();
  const text = "Hello from the desktop test";
  await messages.getByLabel("Write a message", { exact: true }).fill(text);
  await page.keyboard.press("Enter");
  await messages
    .getByText(/Good to hear from you/)
    .first()
    .waitFor({ timeout: 20_000 });

  // A real call: she answers, with a picture, and only this computer takes part.
  await page.evaluate(() => {
    const Peer = window.RTCPeerConnection;
    window.peers = [];
    window.RTCPeerConnection = class extends Peer {
      constructor(...values) {
        super(...values);
        window.peers.push(this);
      }
    };
  });
  await page.getByRole("button", { name: "Video call", exact: true }).click();
  const call = page.getByRole("region", { name: "Call with " + giulia });
  await call.locator("video").nth(1).waitFor({ timeout: 40_000 });
  await call.locator(".elapsed").waitFor();
  await wait(2_000);
  const { servers, remote } = await page.evaluate(async () => {
    const servers = window.peers.flatMap((peer) =>
      peer.getConfiguration().iceServers.flatMap(({ urls }) => urls),
    );
    const remote = [];
    for (const peer of window.peers)
      for (const report of (await peer.getStats()).values())
        if (report.type === "remote-candidate") remote.push(report.address);
    return { servers, remote };
  });
  for (const server of servers) assert.match(server, /^stun:127\.0\.0\.1:/);
  assert.ok(remote.length > 0, "The call must have a path.");
  for (const address of remote) assert.equal(address, "127.0.0.1");
  // A socket that waits for the call has no other side yet.
  if (process.platform !== "win32")
    assert.deepEqual(
      outside().filter((line) => !/UDP \S+:\d+\s*$/.test(line)),
      [],
    );
  await call.getByRole("button", { name: "Hang up" }).click();
  await call.waitFor({ state: "detached" });

  await area(page, "Meetings");
  await page
    .getByText("Check-in with Giulia")
    .first()
    .waitFor({ timeout: 20_000 });
}
/** The reader can send the colleague away, and the messages stay. */
async function dismissColleague(page) {
  const running = () =>
    /demo\/colleague\.mjs/.test(
      execFileSync("ps", ["-axo", "command="], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.includes(executablePath.split("/MacOS/")[0]))
        .join("\n"),
    );
  if (process.platform === "darwin") assert.equal(running(), true);
  await page
    .getByRole("link", { name: /^Settings/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Demo", exact: true }).click();
  await page.getByLabel(/^Giulia, a simulated colleague/).uncheck();
  await wait(1_500);
  if (process.platform === "darwin") assert.equal(running(), false);
  await area(page, "Messages");
  await page.getByText(giulia).first().waitFor();
}
async function readProfile(page) {
  return page.evaluate(async () => {
    const response = await fetch("/api/v1/me");
    if (!response.ok) throw new Error("Local account unavailable");
    const profile = await response.json();
    const workspace = profile.workspaces[0].id;
    const overview = await fetch(
      `/api/v1/workspaces/${workspace}/overview`,
    ).then((result) => result.json());
    return {
      user: profile.account_id,
      workspace,
      projects: overview.projects,
      tasks: overview.tasks,
    };
  });
}
try {
  await launch();
  const setup = await application.firstWindow();
  await setup.getByRole("button", { name: "Continue" }).click();
  let page = await dashboard();
  assert.equal(
    await application.evaluate(
      ({ Menu }) =>
        Menu.getApplicationMenu().getMenuItemById("desktop-updates").enabled,
    ),
    true,
    "The packaged updater must be initialized.",
  );
  if (process.env.TEST_PRIVATE_UPDATE_FEED === "1") {
    const verified = await application.evaluate(async () => {
      const updater = process.mainModule.require(
        `${process.resourcesPath}/runtime/node_modules/electron-updater`,
      ).autoUpdater;
      updater.allowPrerelease = true;
      const result = await updater.checkForUpdates();
      return Boolean(
        result?.updateInfo?.assets?.some((asset) =>
          asset.url.startsWith(
            "https://api.github.com/repos/antoniooodev/dashboard/releases/assets/",
          ),
        ),
      );
    });
    assert.ok(
      verified,
      "The private GitHub update feed must be readable with the scoped CI credential.",
    );
    console.log("PASS authenticated private GitHub update feed.");
  }
  const origin = new URL(page.url()).origin;
  // The private listener must reject requests from an ordinary browser or client.
  assert.equal(
    (
      await fetch(origin + "/api/v1/auth/local", {
        method: "POST",
        headers: { Origin: origin },
      })
    ).status,
    403,
  );
  assert.equal((await fetch(origin + "/api/v1/me")).status, 403);
  const preferences = await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(),
  );
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.sandbox, true);
  // The application stops what would leave this computer, and says so.
  const quiet = await page.evaluate(() => window.formaPrivacy.read());
  assert.equal(quiet.local, true);
  assert.equal(quiet.refused, 0, "Nothing tries to leave by itself.");
  assert.equal(quiet.folder, process.platform === "win32" ? undefined : true);
  const answers = await application.evaluate(({ BrowserWindow }) => {
    const { session } = BrowserWindow.getAllWindows()[0].webContents;
    return Promise.all(
      // The second one is this computer, but not a service of Forma.
      ["https://example.com/", "http://127.0.0.1:9/"].map((address) =>
        session.fetch(address).then(
          () => "open",
          (error) => error.message,
        ),
      ),
    );
  });
  for (const answer of answers) assert.match(answer, /ERR_BLOCKED_BY_CLIENT/);
  await page
    .getByRole("link", { name: /^Settings/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Privacy", exact: true }).click();
  await page.getByText("Requests stopped since Forma opened: 2.").waitFor();
  const protectedWindows = () =>
    application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((each) => each.isContentProtected()),
    );
  assert.equal(await protectedWindows(), false);
  await page.getByLabel(/^Hide Forma from screenshots/).check();
  await page.waitForFunction(
    async () => (await window.formaPrivacy.read()).hidden,
  );
  assert.equal(await protectedWindows(), true);

  // The vault opens in the app with a master password that only its page knows.
  const secret = "Synthetic-only!" + randomBytes(12).toString("hex");
  const marker = "vaultapp" + randomBytes(6).toString("hex");
  await enterVault(page);
  for (const label of ["Master password", "Write it again"])
    await vaultOf(page).getByLabel(label, { exact: true }).fill(secret);
  await inVault(page, "Create the vault").click();
  await inVault(page, "Close now").waitFor({ timeout: 30_000 });
  await inVault(page, "New item").click();
  await inVault(page, "A note, or some recovery codes").click();
  await vaultOf(page).getByLabel("Title", { exact: true }).fill(marker);
  await vaultOf(page).getByLabel("Text", { exact: true }).fill("4417");
  await inVault(page, "Save").click();
  await vaultOf(page).getByText(marker).first().waitFor();
  if (process.platform !== "win32") assert.deepEqual(outside(), []);
  // The window cannot ask for a fingerprint, so it does not offer one.
  assert.equal(await inVault(page, "Fingerprint and face").count(), 0);
  await converse(page);
  await dismissColleague(page);
  const before = await readProfile(page);
  const initial = before.projects.find(
    (project) => project.name === "Progetto di collaudo Forma",
  );
  assert.ok(initial, "The starter project must be available");
  // The board reads its own files, which the package has to carry.
  await page
    .getByRole("link", { name: /^Board/ })
    .first()
    .click();
  await page
    .frameLocator('iframe[src="/todotree"]')
    .locator(".node")
    .first()
    .waitFor({ timeout: 60_000 });
  // The menu entry also says when the next project ends.
  await page
    .getByRole("navigation")
    .getByRole("link", { name: /^Projects/ })
    .first()
    .click();
  await page.getByRole("link", { name: initial.name, exact: true }).waitFor();
  const renamed = "Progetto locale modificato";
  const updated = await page.evaluate(
    async ({ workspace, project, name }) => {
      const endpoint = `/api/v1/workspaces/${workspace}/projects/${project}/details`;
      const currentResponse = await fetch(endpoint);
      if (!currentResponse.ok) throw new Error("Project details unavailable");
      const current = await currentResponse.json();
      const result = await fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...current, name }),
      });
      return result.status;
    },
    { workspace: before.workspace, project: initial.id, name: renamed },
  );
  assert.equal(updated, 200);
  await application.close();
  application = undefined;
  await launch();
  page = await dashboard();
  const after = await readProfile(page);
  assert.equal(after.user, before.user);
  assert.equal(after.workspace, before.workspace);
  assert.equal(
    after.projects.find((project) => project.id === initial.id)?.name,
    renamed,
  );
  assert.equal(after.projects.length, before.projects.length);
  assert.equal(await protectedWindows(), true);
  await enterVault(page);
  const password = vaultOf(page).getByLabel("Master password", { exact: true });
  await password.fill(secret + "x");
  await inVault(page, "Open").click();
  await vaultOf(page).getByText("Wrong password.").waitFor();
  await password.fill(secret);
  await inVault(page, "Open").click();
  await vaultOf(page).getByText(marker).first().waitFor({ timeout: 30_000 });
  console.log(
    "PASS native standalone desktop: private sign-in, sandbox, nothing leaving the computer, messages, a call and a meeting with the simulated colleague, offline project editing, stable identity, and a vault and data that stay after a restart.",
  );
} finally {
  if (application) await application.close();
  await rm(profileDirectory, { recursive: true, force: true });
}
