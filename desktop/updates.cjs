const { SignedOut } = require("./mac-updates.cjs");
const { say } = require("./texts.cjs");

const releasePage = "https://github.com/antoniooodev/dashboard/releases";

function createUpdateController({
  updater,
  showMessage,
  install,
  /** Explains how to reach the releases, which are private. */
  signIn,
}) {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.on?.("error", () => console.warn("Forma update operation failed."));

  let busy = false;
  let downloaded;
  let notifiedVersion;

  async function check(manual = false) {
    if (busy) {
      if (manual)
        await showMessage({ message: say("The update is in progress.") });
      return;
    }
    busy = true;
    try {
      if (!downloaded) {
        const result = await updater.checkForUpdates();
        if (!result?.isUpdateAvailable) {
          if (manual)
            await showMessage({
              message: result
                ? say("Forma is up to date.")
                : say("Updates aren’t available for this installation."),
            });
          return;
        }
        const version = result.updateInfo.version;
        // The download can take minutes, and the message does not stop it.
        if (manual)
          void showMessage({
            message: say(
              "Forma {version} is being downloaded. You can keep working.",
              { version },
            ),
          });
        await updater.downloadUpdate(result.cancellationToken);
        downloaded = version;
      }
      if (manual || notifiedVersion !== downloaded) {
        notifiedVersion = downloaded;
        const { response } = await showMessage({
          message: say("Forma {version} is ready to install.", {
            version: downloaded,
          }),
          detail: say("Save your work before Forma restarts."),
          buttons: [say("Install and restart"), say("Later")],
          defaultId: 0,
          cancelId: 1,
        });
        if (response === 0) await install();
      }
    } catch (error) {
      if (manual && error instanceof SignedOut) await signIn();
      else if (manual)
        await showMessage({
          type: "warning",
          message: say("Couldn’t complete the update."),
          detail: say(
            "Check the Internet connection and the access to GitHub.",
          ),
        });
    } finally {
      busy = false;
    }
  }

  return { check };
}

module.exports = { createUpdateController, releasePage };
