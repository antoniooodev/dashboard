import { access, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const revision = "7be267f57bcf570e14909de09e130711ac61a547";
const patch = fileURLToPath(
  new URL("./passwd-sso-preview.patch", import.meta.url),
);

/**
 * Brings the reviewed revision of the engine and Forma's changes to a folder.
 * `run` starts a command, waits for it and returns what it wrote.
 */
export async function prepareEngine({ directory, checkout, run }) {
  const git = { cwd: checkout };
  if (
    !(await access(join(checkout, ".git")).then(
      () => true,
      () => false,
    ))
  ) {
    await run("git", ["init", checkout]);
    await run(
      "git",
      [
        "fetch",
        "--depth",
        "1",
        "https://github.com/ngc-shj/passwd-sso.git",
        revision,
      ],
      git,
    );
    await run("git", ["checkout", "--detach", "FETCH_HEAD"], git);
  }
  if (
    (await run("git", ["rev-parse", "HEAD"], { ...git, quiet: true })) !==
    revision
  ) {
    throw new Error(
      "The Vault preview requires the reviewed upstream revision.",
    );
  }
  const installedPatch = join(directory, "applied-engine.patch");
  const nextPatch = await readFile(patch, "utf8");
  const changes = () =>
    run("git", ["diff", "--binary", "HEAD"], { ...git, quiet: true });
  // A blank unified-diff context line can be stored without its trailing space.
  const comparable = (value) => value.replace(/^ $/gm, "").trim();
  const current = comparable(await changes());
  if (current !== comparable(nextPatch)) {
    // Pages compiled from the earlier files would reload without end.
    await rm(join(checkout, ".next"), { recursive: true, force: true });
    if (current) {
      const installed = await readFile(installedPatch, "utf8").catch(
        (error) => {
          if (error.code === "ENOENT") return "";
          throw error;
        },
      );
      if (current !== comparable(installed)) {
        throw new Error("The Vault preview checkout has unrecognized changes.");
      }
      await run("git", ["apply", "--reverse", installedPatch], git);
      await run("git", ["read-tree", "HEAD"], git);
      await run("git", ["update-index", "--refresh"], git);
    }
    try {
      await run("git", ["apply", "--index", patch], git);
    } catch (error) {
      if (current) {
        await run("git", ["apply", "--index", installedPatch], git);
      }
      throw error;
    }
  }
  if (comparable(await changes()) !== comparable(nextPatch)) {
    throw new Error("The Vault preview patch could not be verified.");
  }
  await writeFile(installedPatch, nextPatch, { mode: 0o600 });
  if (
    await access(join(checkout, "node_modules/.bin/next")).then(
      () => true,
      () => false,
    )
  )
    return;
  await run(
    "npm",
    [
      "ci",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--cache",
      join(directory, "npm-cache"),
    ],
    git,
  );
}
