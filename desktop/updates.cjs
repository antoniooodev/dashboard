const { createHash } = require("node:crypto");
const { createReadStream, createWriteStream } = require("node:fs");
const { mkdir, mkdtemp, rename, rm, stat } = require("node:fs/promises");
const { pipeline } = require("node:stream/promises");
const path = require("node:path");

const releasePage = "https://github.com/antoniooodev/dashboard/releases";

async function matchesInstaller(file, metadata) {
  try {
    if ((await stat(file)).size !== metadata.size) return false;
    const hash = createHash("sha512");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("base64") === metadata.sha512;
  } catch {
    return false;
  }
}

async function downloadMacInstaller(info, directory, token, fetchFile = fetch) {
  const version = info.version;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version))
    throw new Error("Invalid update version.");
  const name = `Forma-${version}-darwin-${process.arch}.dmg`;
  const metadata = info.files.find((file) => file.url === name);
  const asset = info.assets?.find((item) => item.name === name);
  if (
    !metadata?.sha512 ||
    !Number.isSafeInteger(metadata.size) ||
    metadata.size <= 0
  )
    throw new Error("Missing macOS installer verification metadata.");
  if (
    !token ||
    !asset ||
    asset.size !== metadata.size ||
    !/^https:\/\/api\.github\.com\/repos\/antoniooodev\/dashboard\/releases\/assets\/\d+$/.test(
      asset.url,
    )
  )
    throw new Error("Invalid private release asset.");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const destination = path.join(directory, name);
  if (await matchesInstaller(destination, metadata)) return destination;
  const temporary = await mkdtemp(path.join(directory, ".download-"));
  const file = path.join(temporary, name);
  try {
    const response = await fetchFile(asset.url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/octet-stream",
      },
      signal: AbortSignal.timeout(20 * 60 * 1000),
    });
    if (!response.ok || !response.body || !response.url.startsWith("https://"))
      throw new Error("Installer download failed.");
    await pipeline(response.body, createWriteStream(file, { mode: 0o600 }));
    if (!(await matchesInstaller(file, metadata)))
      throw new Error("Installer does not match release metadata.");
    await rename(file, destination);
    return destination;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function createUpdateController({
  updater,
  showMessage,
  downloadInstaller,
  openInstaller,
  install,
}) {
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.on("error", () => console.warn("Forma update operation failed."));

  let busy = false;
  let downloaded;
  let installer;
  let notifiedVersion;

  async function check(manual = false) {
    if (busy) {
      if (manual) await showMessage({ message: "Aggiornamento in corso." });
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
                ? "Forma è già aggiornata."
                : "Gli aggiornamenti non sono disponibili per questa installazione.",
            });
          return;
        }
        const version = result.updateInfo.version;
        if (downloadInstaller)
          installer = await downloadInstaller(result.updateInfo);
        else await updater.downloadUpdate(result.cancellationToken);
        downloaded = version;
      }
      if (manual || notifiedVersion !== downloaded) {
        notifiedVersion = downloaded;
        const { response } = await showMessage({
          message: `Forma ${downloaded} è pronta per essere installata.`,
          detail: installer
            ? "Apri l'immagine disco e sostituisci Forma dopo aver chiuso l'applicazione."
            : "Salva il lavoro prima di riavviare l'applicazione.",
          buttons: [
            installer ? "Apri installer" : "Installa e riavvia",
            "Più tardi",
          ],
          defaultId: 0,
          cancelId: 1,
        });
        if (response === 0) {
          if (installer) await openInstaller(installer);
          else await install();
        }
      }
    } catch {
      if (manual)
        await showMessage({
          type: "warning",
          message: "Impossibile completare l'aggiornamento.",
          detail: "Verifica la connessione a Internet e l'accesso a GitHub.",
        });
    } finally {
      busy = false;
    }
  }

  return { check };
}

module.exports = { createUpdateController, downloadMacInstaller, releasePage };
