const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  protocol,
  session,
  shell,
  desktopCapturer,
  nativeTheme,
  webContents,
} = require("electron");
const { spawn } = require("node:child_process");
const { randomBytes, createHash } = require("node:crypto");
const { readFile, mkdir, writeFile } = require("node:fs/promises");
const { createInterface } = require("node:readline");
const path = require("node:path");
const { createMacUpdater, installedBundle } = require("./mac-updates.cjs");
const { readProtection } = require("./privacy.cjs");
const { createUpdateController, releasePage } = require("./updates.cjs");
const { say, setLanguage, setupTexts } = require("./texts.cjs");

const setupUrl = "forma://setup/";
const languageCookie = "forma-language";
const locked = app.requestSingleInstanceLock();
if (!locked) app.quit();
protocol.registerSchemesAsPrivileged([
  { scheme: "forma", privileges: { standard: true, secure: true } },
]);
const resource = app.isPackaged
  ? process.resourcesPath
  : process.env.FORMA_DESKTOP_RESOURCES;
const settingsPath = path.join(app.getPath("userData"), "connection.json");
let window,
  backend,
  updates,
  /** The updater of this system, once the package allows it. */
  system,
  dashboardOrigin,
  installingUpdate = false,
  updatesReady = false,
  /** Requests to other computers that the local workspace did not let out. */
  refused = 0,
  /** What the settings show while nothing can update Forma. */
  updatesPhase = "unavailable",
  settings = { mode: "local", server: "", identity: "" },
  switching = false,
  quitting = false;
/** The system leaves the windows out of its screenshots. Some recorders ignore it. */
const hidden = () => settings.hidden === true;
/** The simulated colleague takes part in the workspace of this computer. */
const colleagueWelcome = () => settings.colleague !== false;
const colleagueOrder = () => ({
  type: "colleague",
  on: colleagueWelcome(),
  // Until the account chooses one, the pages follow the language of the system.
  language: settings.language ?? app.getLocale().slice(0, 2),
});
/** Hidden windows that lend the colleague a voice, by call. */
const voices = new Map();
const hangUp = () => {
  for (const voice of voices.values()) voice.destroy();
};
/** Sessions whose language choice is already observed. */
const followed = new Set();
// A call never names the addresses of this computer. Chromium would hide them
// behind names that it announces to the local network, so that stays off.
const callPolicy = "default_public_interface_only";
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");
const secured = {
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  // macOS checks the spelling itself. Elsewhere Chromium asks Google for the words.
  spellcheck: process.platform === "darwin",
};

function originOf(value, { allowLoopback = false } = {}) {
  const url = URL.parse(value ?? "");
  if (
    !url ||
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(
        allowLoopback &&
        url.protocol === "http:" &&
        url.hostname === "127.0.0.1"
      ))
  )
    throw new Error(say("Enter a valid HTTPS address."));
  return url.origin;
}
function connection(value) {
  if (value?.mode === "local")
    return {
      mode: "local",
      server: settings.server,
      identity: settings.identity,
    };
  if (value?.mode !== "shared")
    throw new Error(say("Choose how to use Forma."));
  const server = originOf(value.server.trim(), {
    allowLoopback: !app.isPackaged,
  });
  const identity = value.identity
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((entry) => originOf(entry))
    .join(" ");
  let invitation;
  if (value.invitation?.trim()) {
    const link = URL.parse(value.invitation.trim());
    if (
      !link ||
      link.username ||
      link.password ||
      link.origin !== server ||
      link.pathname !== "/invito"
    )
      throw new Error(
        say("The invitation must belong to the chosen Forma server."),
      );
    invitation = link.href;
  }
  return { mode: "shared", server, identity, invitation };
}
async function saveSettings() {
  await mkdir(path.dirname(settingsPath), { recursive: true });
  await writeFile(settingsPath, JSON.stringify(settings), { mode: 0o600 });
}
/** The shell speaks the language that the reader chose in the application. */
function followLanguage(ses, origin) {
  const follow = (value) => {
    if (!value || value === settings.language) return;
    settings = { ...settings, language: value };
    setLanguage(value);
    buildMenu();
    void saveSettings().catch(() => {});
  };
  const { hostname } = new URL(origin);
  ses.cookies.on("changed", (_event, cookie, _cause, removed) => {
    if (
      !removed &&
      cookie.name === languageCookie &&
      cookie.domain === hostname
    )
      follow(cookie.value);
  });
  return ses.cookies
    .get({ url: origin, name: languageCookie })
    .then(([cookie]) => follow(cookie?.value));
}
function replaceWindow(next) {
  const previous = window;
  window = next;
  if (previous && !previous.isDestroyed()) previous.destroy();
  next.on("closed", () => {
    if (window === next) window = undefined;
  });
  return next;
}
function createWindow(preferences = {}) {
  const created = new BrowserWindow({
    width: 1320,
    height: 900,
    minWidth: 760,
    minHeight: 540,
    show: false,
    title: "Forma",
    icon: path.join(__dirname, "icon.png"),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1a1a1a" : "#ffffff",
    webPreferences: { ...secured, ...preferences },
  });
  created.setContentProtection(hidden());
  created.webContents.setWebRTCIPHandlingPolicy(callPolicy);
  return created;
}
async function openSetup(message = "") {
  await stopBackend();
  const setup = replaceWindow(
    createWindow({
      preload: path.join(__dirname, "setup-preload.cjs"),
      partition: "forma-setup",
    }),
  );
  setup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  setup.webContents.on("will-navigate", (event, url) => {
    if (url !== setupUrl) event.preventDefault();
  });
  setup.webContents.session.setPermissionRequestHandler(
    (_contents, _permission, callback) => callback(false),
  );
  setup.webContents.session.setPermissionCheckHandler(() => false);
  await setup.loadURL(setupUrl);
  setup.show();
  if (message)
    await dialog.showMessageBox(setup, {
      type: "error",
      title: "Forma",
      message,
    });
}
function trusted(url, origins) {
  const parsed = URL.parse(url);
  return Boolean(
    parsed &&
    !parsed.username &&
    !parsed.password &&
    origins.has(parsed.origin),
  );
}
function guardNavigation(contents, origins, partition) {
  for (const eventName of ["will-navigate", "will-redirect"]) {
    contents.on(eventName, (event, url) => {
      if (!trusted(url, origins)) event.preventDefault();
    });
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (trusted(url, origins))
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          webPreferences: { ...secured, partition },
          title: "Forma",
        },
      };
    const external = URL.parse(url);
    if (
      external?.protocol === "https:" &&
      !external.username &&
      !external.password
    ) {
      void dialog
        .showMessageBox(window, {
          type: "question",
          message: say("Open the link in the browser?"),
          detail: new URL(url).origin,
          buttons: [say("Cancel"), say("Open in the browser")],
          defaultId: 0,
          cancelId: 0,
        })
        .then(({ response }) => {
          if (response === 1) return shell.openExternal(url);
        });
    }
    return { action: "deny" };
  });
  contents.on("did-create-window", (popup) => {
    popup.setContentProtection(hidden());
    guardNavigation(popup.webContents, origins, partition);
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("page-title-updated", (event) => {
    event.preventDefault();
  });
}
function configurePermissions(ses, origin, identityOrigins, local, vault) {
  // Copying needs a click. Reading what other apps copied stays refused.
  const copy = "clipboard-sanitized-write";
  const mediaPermissions = new Set([
    "media",
    "display-capture",
    "notifications",
  ]);
  function allowed(permission, requestingUrl, mainFrame) {
    const requested = URL.parse(requestingUrl ?? "")?.origin;
    if (permission === copy)
      return requested === origin || (vault && requested === vault);
    if (!mainFrame) return false;
    if (requested === origin && mediaPermissions.has(permission)) return true;
    return (
      !local &&
      identityOrigins.has(requested) &&
      ["publickey-credentials-get", "publickey-credentials-create"].includes(
        permission,
      )
    );
  }
  const grants = new Set();
  const grant = (requestingUrl, permission, type = "") =>
    `${URL.parse(requestingUrl)?.origin}:${permission}:${type}`;
  ses.setPermissionCheckHandler(
    (contents, permission, requestingOrigin, details) =>
      Boolean(
        contents &&
        allowed(permission, requestingOrigin, details.isMainFrame) &&
        (permission === "display-capture" ||
          permission === copy ||
          grants.has(
            grant(
              requestingOrigin,
              permission,
              permission === "media" ? details.mediaType : "",
            ),
          )),
      ),
  );
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (
      !contents ||
      !allowed(permission, details.requestingUrl, details.isMainFrame)
    )
      return callback(false);
    if (permission === copy) return callback(true);
    if (permission === "display-capture") return callback(true); // The source picker gives explicit consent.
    const types = permission === "media" ? (details.mediaTypes ?? []) : [""];
    if (
      !types.length ||
      (permission === "media" &&
        types.some((type) => !["audio", "video"].includes(type)))
    )
      return callback(false);
    const keys = types.map((type) =>
      grant(details.requestingUrl, permission, type),
    );
    if (keys.every((key) => grants.has(key))) return callback(true);
    const question =
      permission === "media"
        ? say("Allow the use of camera and microphone?")
        : permission === "notifications"
          ? say("Allow notifications?")
          : say("Allow the use of the credentials of this device?");
    void dialog
      .showMessageBox(window, {
        type: "question",
        message: question,
        buttons: [say("Cancel"), say("Allow")],
        defaultId: 0,
        cancelId: 0,
      })
      .then(
        ({ response }) => {
          if (response === 1) keys.forEach((key) => grants.add(key));
          callback(response === 1);
        },
        () => callback(false),
      );
  });
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    if (
      URL.parse(request.securityOrigin)?.origin !== origin ||
      !request.userGesture ||
      !request.frame ||
      request.frame !== request.frame.top
    )
      return callback(null);
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 0, height: 0 },
      });
      if (!sources.length) return callback(null);
      const { response } = await dialog.showMessageBox(window, {
        type: "question",
        message: say("Choose what to share"),
        buttons: [
          say("Cancel"),
          ...sources.map((source) => source.name.slice(0, 100)),
        ],
        defaultId: 0,
        cancelId: 0,
      });
      callback(
        response > 0 && sources[response - 1]
          ? { video: sources[response - 1] }
          : null,
      );
    } catch {
      callback(null);
    }
  });
}
/**
 * The workspace on this computer talks only to its own services. Each one
 * receives its own key, which no other program or page has. The vault starts
 * after the workspace, so its first page waits for it instead of failing.
 */
function stayOnThisComputer(ses, keys, vault, vaultReady) {
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = URL.parse(details.url);
    const own = url && keys.has(url.origin.replace(/^ws:/, "http:"));
    const inner = ["blob:", "data:", "devtools:"].includes(url?.protocol);
    const cancel = !own && !inner;
    if (cancel) refused += 1;
    if (vault && url?.origin === vault)
      void vaultReady.then((open) => callback({ cancel: !open }));
    else callback({ cancel });
  });
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    const key = keys.get(URL.parse(details.url)?.origin);
    const from = webContents.fromId(details.webContentsId ?? -1);
    if (key && from?.session === ses) headers["X-Forma-Desktop-Key"] = key;
    callback({ requestHeaders: headers });
  });
}
/**
 * Lends the simulated colleague a hidden window for one call. It has a session
 * of its own, the same limits as the workspace and no camera or microphone.
 */
async function speakForColleague(
  { origin, key },
  { id, session: token, script },
) {
  const ses = session.fromPartition("forma-colleague-" + id);
  stayOnThisComputer(ses, new Map([[origin, key]]));
  ses.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  ses.setPermissionCheckHandler(() => false);
  // The page is an answer of the service, whose policy refuses connections.
  ses.webRequest.onHeadersReceived(({ responseHeaders }, callback) => {
    const headers = Object.entries(responseHeaders ?? {}).filter(
      ([name]) => name.toLowerCase() !== "content-security-policy",
    );
    callback({ responseHeaders: Object.fromEntries(headers) });
  });
  const voice = new BrowserWindow({
    show: false,
    webPreferences: {
      ...secured,
      session: ses,
      backgroundThrottling: false,
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  voices.set(id, voice);
  voice.on("closed", () => voices.delete(id));
  const { webContents: contents } = voice;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.setWebRTCIPHandlingPolicy(callPolicy);
  try {
    await ses.cookies.set({
      url: origin,
      name: "forma_session",
      value: token,
      httpOnly: true,
    });
    await voice.loadURL(origin + "/api/v1/auth/mode");
    const library = path.join(
      resource,
      "runtime/frontend/node_modules/livekit-client/dist/livekit-client.umd.js",
    );
    await contents.executeJavaScript(
      (await readFile(library, "utf8")) + "\n;void 0",
    );
    await contents.executeJavaScript(script);
  } finally {
    if (!voice.isDestroyed()) voice.destroy();
  }
}
async function dashboard(
  origin,
  { local = false, key, vault, vaultKey, vaultReady, invitation } = {},
) {
  const identityOrigins = new Set(
    settings.identity.split(/\s+/).filter(Boolean),
  );
  const origins = new Set([
    origin,
    ...(vault ? [vault] : []),
    ...(!local ? identityOrigins : []),
  ]);
  const partition = `persist:forma-${local ? "local" : createHash("sha256").update(origin).digest("hex")}`;
  const ses = session.fromPartition(partition);
  dashboardOrigin = origin;
  const next = replaceWindow(
    createWindow({
      partition,
      preload: path.join(__dirname, "app-preload.cjs"),
    }),
  );
  configurePermissions(ses, origin, identityOrigins, local, vault);
  if (local) {
    refused = 0;
    const keys = new Map([[origin, key]]);
    if (vault) keys.set(vault, vaultKey);
    stayOnThisComputer(ses, keys, vault, vaultReady);
    next.on("closed", hangUp);
  }
  guardNavigation(next.webContents, origins, partition);
  if (!followed.has(partition)) {
    followed.add(partition);
    await followLanguage(ses, origin);
  }
  await next.loadURL(invitation ?? origin);
  next.show();
}
async function startBackend() {
  const key = randomBytes(32).toString("hex");
  const vaultKey = randomBytes(32).toString("hex");
  const runtime = path.join(resource, "runtime");
  const data = path.join(app.getPath("userData"), "standalone");
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(PATH|HOME|USERPROFILE|USER|USERNAME|TMPDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PROGRAMDATA|LANG|LC_ALL)$/i.test(
        name,
      ),
    ),
  );
  const executable = path.join(
    runtime,
    process.platform === "win32" ? "node.exe" : "node",
  );
  const child = spawn(
    executable,
    [path.join(runtime, "scripts", "desktop-standalone.mjs"), data],
    {
      cwd: runtime,
      env: {
        ...environment,
        FORMA_DESKTOP_KEY: key,
        FORMA_DESKTOP_VAULT_KEY: vaultKey,
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    },
  );
  backend = child;
  const diagnostics = createInterface({ input: child.stderr });
  diagnostics.on("line", (line) => {
    if (line.startsWith("FORMA_ERROR ")) console.error(line);
  });
  const lines = createInterface({ input: child.stdout });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(say("The local service didn’t start in time."))),
      240_000,
    );
    child.once("error", () => {
      clearTimeout(timer);
      reject(new Error(say("Couldn’t start the local service.")));
    });
    child.once("exit", () => {
      clearTimeout(timer);
      const wasCurrent = backend === child;
      if (wasCurrent) backend = undefined;
      const message = say(
        "The local service stopped. You can open the workspace again.",
      );
      reject(new Error(message));
      if (wasCurrent && !switching && !quitting) void openSetup(message);
    });
    let vault;
    const { promise: vaultReady, resolve: vaultAnswers } =
      Promise.withResolvers();
    child.once("exit", () => vaultAnswers(false));
    lines.on("line", (line) => {
      if (line === "FORMA_VAULT_READY") vaultAnswers(true);
      if (line === "FORMA_VAULT_STOPPED") vaultAnswers(false);
      vault = /^FORMA_VAULT (http:\/\/localhost:\d+)$/.exec(line)?.[1] ?? vault;
      if (line.startsWith("FORMA_STAGE ")) console.info(line);
      if (!line.startsWith("FORMA_READY ")) return;
      const origin = line.slice(12).trim();
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return;
      clearTimeout(timer);
      child.on("message", (message) => {
        if (message?.type !== "voice") return;
        const over = (failed) => {
          if (child.connected)
            child.send({ type: "voice-over", id: message.id, failed });
        };
        void speakForColleague({ origin, key }, message).then(
          () => over(false),
          () => over(true),
        );
      });
      child.send(colleagueOrder());
      resolve({ origin, key, vault, vaultKey, vaultReady });
    });
  });
}
async function stopBackend() {
  if (!backend) return;
  const child = backend;
  backend = undefined;
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => child.kill(), 45_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    if (child.connected) child.send({ type: "stop" }, () => {});
    else child.kill();
  });
}
async function start(value) {
  if (switching) return;
  switching = true;
  try {
    const config = connection(value);
    settings = {
      ...settings,
      mode: config.mode,
      server: config.server,
      identity: config.identity,
    };
    await saveSettings();
    if (config.mode === "local") {
      const { origin, ...access } = await startBackend();
      await dashboard(origin, { local: true, ...access });
    } else await dashboard(config.server, { invitation: config.invitation });
  } catch (error) {
    await openSetup(error.message);
  } finally {
    switching = false;
  }
}
function fromSetup(event) {
  return Boolean(
    window &&
    event.sender === window.webContents &&
    event.senderFrame?.url === setupUrl &&
    event.senderFrame === event.senderFrame.top,
  );
}
/** The dashboard itself, not a sign-in page that its window can also show. */
function fromDashboard(event) {
  return Boolean(
    window &&
    dashboardOrigin &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame &&
    URL.parse(event.senderFrame.url)?.origin === dashboardOrigin,
  );
}
const automaticUpdates = () => settings.automaticUpdates !== false;
const updateState = () =>
  updates?.state() ?? {
    phase: updatesPhase,
    version: app.getVersion(),
    automatic: automaticUpdates(),
  };
function showUpdateState(state) {
  if (!window || window.isDestroyed()) return;
  const { mainFrame } = window.webContents;
  if (URL.parse(mainFrame.url)?.origin === dashboardOrigin)
    mainFrame.send("forma:update-state", state);
}
function updateMessage(options) {
  return window && !window.isDestroyed()
    ? dialog.showMessageBox(window, { title: "Forma", ...options })
    : dialog.showMessageBox({ title: "Forma", ...options });
}
/** The releases belong to a private repository. */
async function explainUpdates() {
  const mac = process.platform === "darwin";
  if (mac && !installedBundle(process.execPath))
    return updateMessage({
      message: say("Move Forma to the Applications folder to update it."),
    });
  const { response } = await updateMessage({
    message: say("Sign in to GitHub to download the updates of Forma."),
    detail: mac
      ? say(
          "The releases are private. Install GitHub CLI, run “gh auth login” in the Terminal, then check again.",
        )
      : say(
          "Open the releases of the private repository. For automatic downloads, start Forma with a read-only GitHub credential (GH_TOKEN).",
        ),
    buttons: [say("Open the releases"), say("Cancel")],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) await shell.openExternal(releasePage);
}
/** The updater of this system, or nothing where updates cannot arrive. */
function systemUpdater() {
  const modules = path.join(resource, "runtime", "node_modules");
  if (process.platform === "darwin" && !require("./package.json").macSigned) {
    const bundle = installedBundle(process.execPath);
    if (!bundle) return undefined;
    const updater = createMacUpdater({
      version: app.getVersion(),
      bundle,
      semver: require(path.join(modules, "semver")),
    });
    return {
      updater,
      waiting: updater.waiting,
      clean: updater.clean,
      restart: () => {
        updater.install();
        app.quit();
      },
      installOnQuit: () => updater.install({ reopen: false }),
    };
  }
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) return undefined;
  const { autoUpdater } = require(path.join(modules, "electron-updater"));
  autoUpdater.logger = null;
  autoUpdater.on("error", () => {
    if (!installingUpdate) return;
    installingUpdate = false;
    quitting = false;
    void start(settings);
  });
  return {
    updater: autoUpdater,
    restart: () => autoUpdater.quitAndInstall(false, true),
  };
}
/**
 * Prepares the updates. Returns true when a version of an earlier visit takes
 * the place of this one right away, before the workspace opens.
 */
async function configureUpdates() {
  if (!app.isPackaged) return false;
  try {
    await readFile(path.join(resource, "app-update.yml"));
    updatesReady = true;
    buildMenu();
    system = systemUpdater();
    if (!system) {
      if (process.platform === "darwin") updatesPhase = "misplaced";
      return false;
    }
    await system
      .clean?.()
      .catch(() => console.warn("Forma left a previous version behind."));
    const waiting = await system.waiting?.();
    // One attempt for each version, so a failed swap cannot repeat for ever.
    if (waiting && automaticUpdates() && settings.updating !== waiting) {
      settings = { ...settings, updating: waiting };
      await saveSettings();
      installingUpdate = true;
      quitting = true;
      system.restart();
      return true;
    }
    updates = createUpdateController({
      updater: system.updater,
      version: app.getVersion(),
      automatic: automaticUpdates(),
      changed: showUpdateState,
      showMessage: updateMessage,
      signIn: explainUpdates,
      install: async () => {
        if (switching || quitting) return;
        installingUpdate = true;
        quitting = true;
        await stopBackend();
        system.restart();
      },
    });
    // The workspace opens first.
    setTimeout(() => void updates.check(), 15_000).unref();
    setInterval(() => void updates.check(), 4 * 60 * 60 * 1000).unref();
  } catch {
    console.warn("Forma updates are unavailable for this package.");
  }
  return false;
}
function buildMenu() {
  const template = [
    {
      label: "Forma",
      submenu: [
        {
          label: say("Change how to use Forma…"),
          click: () => {
            if (!switching) void openSetup();
          },
        },
        {
          id: "desktop-updates",
          label: say("Check for updates…"),
          enabled: updatesReady,
          click: () => (updates ? updates.check(true) : explainUpdates()),
        },
        { type: "separator" },
        { role: "quit", label: say("Quit") },
      ],
    },
    {
      label: say("Edit"),
      submenu: [
        { role: "undo", label: say("Undo") },
        { role: "redo", label: say("Redo") },
        { type: "separator" },
        { role: "cut", label: say("Cut") },
        { role: "copy", label: say("Copy") },
        { role: "paste", label: say("Paste") },
        { role: "selectAll", label: say("Select all") },
      ],
    },
    {
      label: say("View"),
      submenu: [
        { role: "reload", label: say("Reload") },
        { role: "resetZoom", label: say("Actual size") },
        { role: "zoomIn", label: say("Zoom in") },
        { role: "zoomOut", label: say("Zoom out") },
        { role: "togglefullscreen", label: say("Full screen") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
app.whenReady().then(async () => {
  const assets = {
    "/": ["setup.html", "text/html"],
    "/setup.js": ["setup.js", "text/javascript"],
    "/setup.css": ["setup.css", "text/css"],
    "/icon.svg": ["icon.svg", "image/svg+xml"],
    "/archivo.woff2": ["archivo.woff2", "font/woff2"],
  };
  session
    .fromPartition("forma-setup")
    .protocol.handle("forma", async (request) => {
      const url = new URL(request.url);
      const asset = url.hostname === "setup" && assets[url.pathname];
      if (!asset) return new Response(null, { status: 404 });
      return new Response(await readFile(path.join(__dirname, asset[0])), {
        headers: {
          "Content-Type": asset[1],
          "Content-Security-Policy":
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'",
        },
      });
    });
  ipcMain.handle("forma:settings", (event) => {
    if (!fromSetup(event)) throw new Error("Access denied");
    return { ...settings, texts: setupTexts() };
  });
  ipcMain.handle("forma:start", async (event, value) => {
    if (!fromSetup(event)) throw new Error("Access denied");
    connection(value);
    void start(value);
  });
  const answer = (name, work) =>
    ipcMain.handle(name, (event, value) => {
      if (!fromDashboard(event)) throw new Error("Access denied");
      return work(value);
    });
  answer("forma:update-state", updateState);
  answer("forma:update-check", () => void updates?.check());
  answer("forma:update-install", () => updates?.install());
  answer("forma:update-automatic", async (on) => {
    settings = { ...settings, automaticUpdates: on === true };
    await saveSettings();
    if (updates) updates.setAutomatic(automaticUpdates());
    else showUpdateState(updateState());
  });
  const demo = () => ({
    local: settings.mode === "local",
    welcome: colleagueWelcome(),
  });
  answer("forma:demo", demo);
  answer("forma:demo-welcome", async (on) => {
    settings = { ...settings, colleague: on === true };
    if (backend?.connected) backend.send(colleagueOrder());
    if (!on) hangUp();
    await saveSettings();
    return demo();
  });
  const privacy = async () => ({
    local: settings.mode === "local",
    refused,
    hidden: hidden(),
    ...(await readProtection(path.join(app.getPath("userData"), "standalone"))),
  });
  answer("forma:privacy", privacy);
  answer("forma:privacy-hide", async (on) => {
    settings = { ...settings, hidden: on === true };
    for (const each of BrowserWindow.getAllWindows())
      each.setContentProtection(hidden());
    await saveSettings();
    return privacy();
  });
  buildMenu();
  let known = false;
  try {
    settings = {
      ...settings,
      ...JSON.parse(await readFile(settingsPath, "utf8")),
    };
    known = true;
    setLanguage(settings.language);
    buildMenu();
  } catch {
    // The first visit has no settings yet.
  }
  if (await configureUpdates()) return;
  await (known ? start(settings) : openSetup());
});
app.on("second-instance", () => {
  if (window) {
    if (window.isMinimized()) window.restore();
    window.focus();
  }
});
app.on("window-all-closed", () => {
  if (!switching) app.quit();
});
app.on("before-quit", (event) => {
  if (backend && !quitting) {
    event.preventDefault();
    quitting = true;
    void stopBackend().finally(() => app.quit());
  }
});
app.on("will-quit", () => {
  if (installingUpdate || !automaticUpdates()) return;
  if (updates?.state().phase === "ready") system.installOnQuit?.();
});
