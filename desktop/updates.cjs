const { SignedOut } = require("./mac-updates.cjs");
const { say } = require("./texts.cjs");

const releasePage = "https://github.com/antoniooodev/dashboard/releases";

/**
 * Looks for a new version, downloads it in the background and keeps the state
 * that the settings show. Only a check from the menu opens dialogs.
 */
function createUpdateController({
  updater,
  version,
  automatic = true,
  changed = () => {},
  showMessage,
  install,
  /** Explains how to reach the releases, which are private. */
  signIn,
}) {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = automatic;
  updater.allowDowngrade = false;
  updater.on?.("error", () => console.warn("Forma update operation failed."));

  let state = { phase: "idle", version, automatic };
  const show = (next) => {
    const { checkedAt } = state;
    state = { version, automatic: state.automatic, checkedAt, ...next };
    changed(state);
  };
  updater.on?.("download-progress", ({ percent }) => {
    if (state.phase !== "downloading") return;
    const progress = Math.min(1, Math.max(0, percent / 100));
    // A step of one hundredth is enough for a bar.
    if (Math.floor(progress * 100) !== Math.floor((state.progress ?? 0) * 100))
      show({ phase: "downloading", next: state.next, progress });
  });

  async function look(manual) {
    show({ phase: "checking" });
    const result = await updater.checkForUpdates();
    const checkedAt = new Date().toISOString();
    if (!result?.isUpdateAvailable) {
      show({ phase: result ? "current" : "unavailable", checkedAt });
      if (manual)
        await showMessage({
          message: result
            ? say("Forma is up to date.")
            : say("Updates aren’t available for this installation."),
        });
      return;
    }
    const next = result.updateInfo.version;
    show({ phase: "downloading", next, checkedAt });
    // The download can take minutes, and the message does not stop it.
    if (manual)
      void showMessage({
        message: say(
          "Forma {version} is being downloaded. You can keep working.",
          { version: next },
        ),
      });
    await updater.downloadUpdate(result.cancellationToken);
    show({ phase: "ready", next });
  }

  async function offer() {
    const { response } = await showMessage({
      message: say("Forma {version} is ready to install.", {
        version: state.next,
      }),
      detail: say("Save your work before Forma restarts."),
      buttons: [say("Install and restart"), say("Later")],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) await install();
  }

  async function check(manual = false) {
    if (["checking", "downloading"].includes(state.phase)) {
      if (manual)
        await showMessage({ message: say("The update is in progress.") });
      return;
    }
    try {
      if (state.phase !== "ready") await look(manual);
      if (manual && state.phase === "ready") await offer();
    } catch (error) {
      const signedOut = error instanceof SignedOut;
      show({ phase: signedOut ? "signed-out" : "failed" });
      if (manual && signedOut) await signIn();
      else if (manual)
        await showMessage({
          type: "warning",
          message: say("Couldn’t complete the update."),
          detail: say(
            "Check the Internet connection and the access to GitHub.",
          ),
        });
    }
  }

  return {
    check,
    state: () => state,
    setAutomatic(on) {
      updater.autoInstallOnAppQuit = on;
      state = { ...state, automatic: on };
      changed(state);
    },
    async install() {
      if (state.phase === "ready") await install();
    },
  };
}

module.exports = { createUpdateController, releasePage };
