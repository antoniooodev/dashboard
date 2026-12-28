// Two people exchange files and archives from the desk.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeZip } from "../backend/dist/zip-archive.js";
import {
  check,
  finish,
  loaded,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const shots = process.env.SHOTS;
const shot = async (page, name) => {
  if (!shots) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${shots}/transfer-${name}.png` });
};
try {
  const [sender, receiver] = [await signIn(), await signIn()];
  const { workspaces } = await sender.call("GET", "me");
  const w = workspaces.find(({ name }) => name === "Studio Atlas").id;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [w, receiver.id],
  );
  for (const [id, name] of [
    [sender.id, "Ada Rossi"],
    [receiver.id, "Bruno Conti"],
  ])
    await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [id, name]);
  const [first, second] = [
    await watch(sender.context),
    await watch(receiver.context),
  ];
  await Promise.all([
    first.goto(`${origin}/documenti?w=${w}`),
    second.goto(`${origin}/attivita?w=${w}`),
  ]);
  const desk = (page) =>
    page.getByRole("region", { name: "Documenti", exact: true });
  const icon = (page, name) =>
    desk(page).locator(`.desk-icon[title="${name}"]`);
  const act = async (page, name, action) => {
    await icon(page, name).click({ button: "right" });
    await page.getByRole("menuitem", { name: action }).click();
  };
  const dialog = (page, name) => page.getByRole("dialog", { name });

  // A file above ten megabytes passes the proxy of the interface too.
  await desk(first)
    .getByLabel("File per questo posto")
    .setInputFiles([
      {
        name: "Misure.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("stanza;metri\ncucina;12\n"),
      },
      {
        name: "Verbale.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Sopralluogo di lunedì."),
      },
      {
        name: "Rilievo.zip",
        mimeType: "application/zip",
        buffer: writeZip([
          { path: "Rilievo.csv", bytes: Buffer.from(randomBytes(6_000_000)) },
          { path: "Note.txt", bytes: Buffer.from(randomBytes(6_000_000)) },
        ]),
      },
    ]);
  await icon(first, "Rilievo.zip").waitFor({ timeout: 15_000 });

  // Compressing two files makes an archive that opens and unpacks.
  await icon(first, "Misure.csv").click();
  await icon(first, "Verbale.txt").click({ modifiers: ["ControlOrMeta"] });
  await icon(first, "Verbale.txt").click({ button: "right" });
  await shot(first, "menu");
  await first.getByRole("menuitem", { name: "Comprimi 2 elementi" }).click();
  const archive = desk(first).locator(
    '.desk-icon[title$=".zip"]:not([title^="Rilievo"])',
  );
  await archive.waitFor();
  const name = await archive.getAttribute("title");
  await archive.dblclick();
  const opened = dialog(first, name);
  await opened.getByText("Verbale.txt").waitFor();
  await shot(first, "archive");
  await check(first, "archive");
  await opened.getByRole("button", { name: "Scompatta qui" }).click();
  await first.getByRole("heading", { level: 1, name: "Archivio" }).waitFor();
  await icon(first, "Verbale.txt").waitFor();
  await desk(first)
    .getByRole("button", { name: /^Torna a/ })
    .click();
  await icon(first, name).waitFor();

  // The file leaves as a request, which the other person reads on any screen.
  await act(first, name, "Invia a…");
  const send = dialog(first, "Invia file");
  await send.getByLabel("A chi").fill("bruno");
  await send.getByRole("radio").first().check();
  await send.getByLabel("Messaggio").fill("Ecco le misure di lunedì.");
  await shot(first, "send");
  await check(first, "send files");
  await send.getByRole("button", { name: "Invia a Bruno Conti" }).click();
  await dialog(first, "Inviato a Bruno Conti")
    .getByText("In attesa di Bruno Conti")
    .waitFor();
  await shot(first, "sent");
  await second.locator(".bell-news").getByText("Ada Rossi").waitFor();
  await shot(second, "news");
  await second.getByRole("button", { name: /^Notifiche/ }).click();
  const bell = dialog(second, "Notifiche");
  await bell.getByText("Ecco le misure di lunedì.").waitFor();
  await shot(second, "bell");
  await check(second, "notifications");
  await bell.getByRole("button", { name: "Accetta " + name }).click();
  await bell
    .getByText("I file di Ada Rossi sono sulla tua scrivania.")
    .waitFor();
  await second.keyboard.press("Escape");
  await second.locator('.rail-area[href^="/documenti"]').click();
  await icon(second, name).waitFor();
  await dialog(first, "Inviato a Bruno Conti")
    .getByText("Bruno Conti ha accettato")
    .waitFor();
  await first.keyboard.press("Escape");

  // One that is declined and one that is taken back never arrive.
  const dispatch = async (file) => {
    await act(first, file, "Invia a…");
    await send.getByLabel("A chi").fill("bruno");
    await send.getByRole("radio").first().check();
    await send.getByRole("button", { name: "Invia a Bruno Conti" }).click();
    await dialog(first, "Inviato a Bruno Conti").waitFor();
  };
  await dispatch("Misure.csv");
  await desk(second)
    .getByRole("button", { name: /Inviati e ricevuti/ })
    .click();
  const list = dialog(second, "Inviati e ricevuti");
  await list.getByRole("button", { name: "Rifiuta Misure.csv" }).click();
  await list.getByText("Hai rifiutato").waitFor();
  await shot(second, "list");
  await second.keyboard.press("Escape");
  await first.keyboard.press("Escape");
  await dispatch("Verbale.txt");
  await dialog(first, "Inviato a Bruno Conti")
    .getByRole("button", { name: "Ritira Verbale.txt" })
    .click();
  await dialog(first, "Inviato a Bruno Conti")
    .getByText("Hai ritirato l’invio")
    .waitFor();
  await loaded(second);
  assert.equal(await icon(second, "Misure.csv").count(), 0);
  assert.equal(await icon(second, "Verbale.txt").count(), 0);
  assert.deepEqual(problems, []);
  console.log("The transfers passed.");
} finally {
  await finish();
}
