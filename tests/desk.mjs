// Checks the desk of Documenti: folders inside folders, moves, templates, the
// trash. Files need the services that documents.mjs names.
import assert from "node:assert/strict";
import { contract, until } from "./helpers/documents.mjs";
import {
  check,
  finish,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

try {
  const writer = await signIn();
  const peer = await signIn();
  const workspace = (await writer.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = "workspaces/" + workspace;
  const { projects } = await writer.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, peer.id],
  );
  const desk = () => writer.call("GET", base + "/desk");
  const folderCalled = async (name) =>
    (await desk()).folders.find((folder) => folder.name === name);
  const page = await watch(writer.context);
  const library = page.getByRole("region", { name: "Documenti", exact: true });
  const icon = (name) => library.getByRole("button", { name, exact: true });
  const menu = (name) => page.getByRole("menuitem", { name });
  /** Drags an icon as a hand does, a little at first. */
  const drag = async (from, to) => {
    const start = await from.boundingBox();
    await page.mouse.move(start.x + 50, start.y + 40);
    await page.mouse.down();
    await page.mouse.move(start.x + 62, start.y + 52, { steps: 3 });
    const end = "x" in to ? to : await to.boundingBox();
    const [x, y] =
      "width" in end ? [end.x + end.width / 2, end.y + 40] : [end.x, end.y];
    await page.mouse.move(x, y, { steps: 6 });
    await page.mouse.up();
  };

  // A folder takes its name on the desk, from the keyboard or the right button.
  await page.goto(`${origin}/documenti?w=${workspace}`);
  await library.getByText("La scrivania è vuota").waitFor();
  await check(page, "desk-empty");
  await page.keyboard.press("Alt+KeyN");
  await page.keyboard.type("Clienti");
  await page.keyboard.press("Enter");
  await icon("Cartella Clienti 0 elementi").waitFor();
  const surface = library.locator(".desk-surface");
  await surface.click({ button: "right", position: { x: 500, y: 300 } });
  await menu("Nuova cartella").waitFor();
  await check(page, "desk-menu");
  await menu("Nuova cartella").click();
  await page.keyboard.type("Contratti");
  await page.keyboard.press("Enter");
  await icon("Cartella Contratti 0 elementi").waitFor();
  // Escape leaves no folder behind.
  await page.keyboard.press("Control+KeyN");
  await page.getByLabel("Nome della nuova cartella").press("Escape");
  await until(
    async () =>
      (await desk()).folders.filter((folder) => !folder.desk).length === 2,
    "Only the two named folders must exist.",
  );

  // One folder goes into the other, and "undo" brings it back.
  await drag(
    icon("Cartella Contratti 0 elementi"),
    icon("Cartella Clienti 0 elementi"),
  );
  await icon("Cartella Clienti 1 elemento").waitFor();
  await library.getByRole("button", { name: "Annulla", exact: true }).click();
  await icon("Cartella Contratti 0 elementi").waitFor();
  assert.equal((await folderCalled("Contratti")).parent_id, null);
  await drag(
    icon("Cartella Contratti 0 elementi"),
    icon("Cartella Clienti 0 elementi"),
  );
  await icon("Cartella Clienti 1 elemento").dblclick();
  await page.getByRole("heading", { name: "Clienti", exact: true }).waitFor();
  await icon("Cartella Contratti 0 elementi").click();
  await page.keyboard.press("Enter");
  const trail = library.getByRole("navigation", { name: "Dove ti trovi" });
  await trail.getByText("Contratti").waitFor();
  await check(page, "desk-folder");

  // A template becomes a document inside the open folder.
  await library.getByRole("button", { name: "Nuovo documento" }).click();
  const gallery = page.getByRole("dialog", {
    name: "Nuovo documento",
    exact: true,
  });
  await gallery.getByRole("button", { name: "Contratto di servizio" }).click();
  await gallery.getByText("Sarà in “Contratti”.").waitFor();
  await check(page, "desk-templates");
  await gallery
    .getByLabel("Titolo", { exact: true })
    .fill("Accordo con Studio Rossi");
  await gallery.getByRole("button", { name: "Inizia a scrivere" }).click();
  await page.locator(".ProseMirror").getByText("1. Oggetto").waitFor();
  assert.equal(await page.locator(".ProseMirror table").count(), 1);
  await icon("Nota Accordo con Studio Rossi").waitFor();
  // Markdown dropped on the desk becomes a note, and a file stays a file.
  await library.getByLabel("File per questo posto").setInputFiles([
    {
      name: "Guida.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Guida\n\nPrimo punto"),
    },
    {
      name: "accordo.pdf",
      mimeType: "application/pdf",
      buffer: contract(),
    },
    {
      name: "appunti.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Prima riga"),
    },
  ]);
  await icon("Nota Guida").waitFor();
  await icon("PDF accordo.pdf").waitFor();
  await icon("TXT appunti.txt").waitFor();

  // A note becomes a PDF beside it, ready to be signed.
  await page.goto(page.url().replace(/&sheet=[^&]*/, ""));
  await icon("Nota Accordo con Studio Rossi").click({ button: "right" });
  await menu("Crea un PDF da firmare").click();
  const made = page.getByRole("dialog", {
    name: "Accordo con Studio Rossi.pdf",
  });
  await made.locator("embedpdf-viewer").waitFor();
  await made.getByRole("button", { name: "Chiudi Accordo" }).click();
  await made.waitFor({ state: "detached" });
  await icon("PDF Accordo con Studio Rossi.pdf").waitFor();

  // Deleting from the keyboard, and back from the trash.
  await page.goto(`${origin}/documenti?w=${workspace}`);
  await icon("Cartella Clienti 1 elemento").click();
  await page.keyboard.press("Control+Delete");
  await icon("Cartella Clienti 1 elemento").waitFor({ state: "detached" });
  await library.getByRole("button", { name: "Cestino", exact: true }).click();
  await library.getByRole("list", { name: "Cartelle eliminate" }).waitFor();
  await check(page, "desk-trash");
  await library.getByRole("button", { name: "Ripristina Clienti" }).click();
  await until(
    async () => await folderCalled("Contratti"),
    "The folder must come back with what it holds.",
  );

  // Places stay where they were put, also after a reload.
  await page.goto(`${origin}/documenti?w=${workspace}`);
  const ground = await surface.boundingBox();
  await drag(icon("Cartella Clienti 1 elemento"), {
    x: ground.x + 520,
    y: ground.y + 330,
  });
  await until(
    async () => Object.keys((await desk()).positions ?? {}).length > 0,
    "The position must be saved.",
  );
  await page.reload();
  const box = await icon("Cartella Clienti 1 elemento").boundingBox();
  assert.ok(box.x > ground.x + 300 && box.y > ground.y + 200);

  // A colleague outside the project sees neither the folder nor its content.
  const shared = crypto.randomUUID();
  await writer.call("PUT", `${base}/storage/folders/${shared}`, {
    name: "Riservata al portale",
    scope: "project",
    project_id: portal,
    access_mode: "read",
    revision: 0,
  });
  const theirs = await peer.call("GET", base + "/desk");
  assert.equal(theirs.folders.filter((folder) => !folder.desk).length, 0);
  const other = await watch(peer.context);
  await other.goto(`${origin}/documenti?w=${workspace}`);
  await other.getByText("La scrivania è vuota").waitFor();

  // Dark theme and phones.
  await page.goto(`${origin}/documenti?w=${workspace}`);
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await icon("Cartella Clienti 1 elemento").waitFor();
  await check(page, "desk-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await icon("Cartella Clienti 1 elemento").waitFor();
  await check(page, "phone-desk");

  assert.deepEqual(problems, []);
  console.log("Desk check passed.");
} finally {
  await finish();
}
