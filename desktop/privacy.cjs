const { execFile } = require("node:child_process");
const { stat } = require("node:fs/promises");
const { promisify } = require("node:util");

const exec = promisify(execFile);

/** Whether macOS encrypts the disk. Other systems give no simple answer. */
async function diskEncrypted() {
  if (process.platform !== "darwin") return undefined;
  const { stdout } = await exec("/usr/bin/fdesetup", ["status"], {
    timeout: 5_000,
  });
  if (/FileVault is On/.test(stdout)) return true;
  return /FileVault is Off/.test(stdout) ? false : undefined;
}

/** Whether other accounts of this computer stay out of the data of Forma. */
async function folderPrivate(folder) {
  if (process.platform === "win32") return undefined;
  return ((await stat(folder)).mode & 0o077) === 0;
}

/** What the settings show. A check without an answer stays undefined. */
async function readProtection(folder) {
  const [disk, folderClosed] = await Promise.all([
    diskEncrypted().catch(() => undefined),
    folderPrivate(folder).catch(() => undefined),
  ]);
  return { disk, folder: folderClosed };
}

module.exports = { readProtection };
