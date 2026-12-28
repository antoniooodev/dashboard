// Checks project creation, details, people, guests and plan with three people.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  addDays,
  check,
  finish,
  origin,
  owner,
  problems,
  signIn,
  watch,
} from "./helpers/faldone.mjs";

const today = new Date().toISOString().slice(0, 10);

try {
  const lead = await signIn();
  const ada = await signIn();
  const guest = await signIn();
  const workspace = (await lead.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = "workspaces/" + workspace;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, ada.id],
  );
  await owner.query("UPDATE identities SET name='Ada Sintetica' WHERE id=$1", [
    ada.id,
  ]);
  await lead.call("PUT", `${base}/templates/project/${crypto.randomUUID()}`, {
    name: "Lancio",
    fields: {
      name: "Lancio di prodotto",
      category: "Marketing",
      color: "amber",
      description: "Preparare il lancio.",
    },
  });

  const page = await watch(lead.context);
  const region = (name) =>
    page
      .getByRole("region", { name, exact: true })
      .or(page.getByRole("dialog", { name, exact: true }));
  const project = region("Faro nuovo");
  const status = (sheet, text) =>
    region(sheet).getByRole("status").getByText(text).waitFor();

  // Creation from the list, starting from a template.
  await page.goto(`${origin}/progetti?w=${workspace}`);
  await page.getByRole("button", { name: "Nuovo progetto" }).click();
  const form = region("Nuovo progetto");
  await form.getByLabel("Nome", { exact: true }).fill("Faro nuovo");
  await form.getByLabel("Parti da un modello").selectOption("Lancio");
  await form
    .getByRole("textbox", { name: "A che cosa serve" })
    .getByText("Preparare")
    .waitFor();
  assert.equal(
    await form.getByLabel("Nome", { exact: true }).inputValue(),
    "Faro nuovo",
  );
  await form
    .getByRole("button", { name: "Arancione", pressed: true })
    .waitFor();
  await form.getByRole("button", { name: "Verde" }).click();
  await check(page, "project-new");
  await form.getByRole("button", { name: "Crea il progetto" }).click();
  await project.getByRole("heading", { name: "Faro nuovo" }).waitFor();
  await form.waitFor({ state: "detached" });
  const id = new URL(page.url()).searchParams.get("project");
  const path = `${base}/projects/${id}`;
  // Back returns to the list, not to the finished form.
  await page.goBack();
  await page.getByRole("heading", { name: "Progetti", exact: true }).waitFor();
  await page.goForward();

  // Details, with a code already in use and a change made elsewhere.
  await project.getByRole("button", { name: "Modifica" }).click();
  const edit = region("Dettagli del progetto");
  const save = edit.getByRole("button", { name: "Salva le modifiche" });
  const { projects } = await lead.call("GET", base + "/overview");
  const used = projects.find(({ id: other }) => other !== id).code;
  await edit.getByRole("textbox", { name: "Codice" }).fill(used);
  await save.click();
  await edit.getByRole("alert").getByText("già di un altro").waitFor();
  await edit.getByRole("textbox", { name: "Codice" }).fill("faro-1");
  await edit.getByLabel("Dal").fill(today);
  await edit.getByLabel("Al", { exact: true }).fill(addDays(today, 60));
  await save.click();
  await status("Dettagli del progetto", "Salvato.");
  await project.getByText(/FARO-1/).waitFor();
  await project
    .getByRole("region", { name: "Tempo" })
    .getByText(/^Dal .+ al /)
    .waitFor();
  await check(page, "project-edit");
  // The project becomes a template for the next ones, and can be removed.
  await edit.getByLabel("Nome del modello").fill("Fari");
  await edit.getByRole("button", { name: "Salva come modello" }).click();
  await edit.getByText("Modello salvato.").waitFor();
  const saved = (await lead.call("GET", base + "/templates/project")).find(
    ({ name }) => name === "Fari",
  );
  assert.deepEqual(
    [saved.fields.name, saved.fields.color],
    ["Faro nuovo", "teal"],
  );
  await edit.getByRole("button", { name: "Elimina Lancio" }).click();
  await check(page, "project-templates");
  await edit.getByRole("button", { name: "Elimina il modello" }).click();
  await edit.getByText("Modello eliminato.").waitFor();
  await edit
    .getByRole("textbox", { name: "A che cosa serve" })
    .fill("Testo mio");
  const details = await lead.call("GET", path + "/details");
  await lead.call("PUT", path + "/details", {
    ...details,
    workspace_team_id: null,
    description: "Testo di un’altra scheda",
  });
  await save.click();
  await edit.getByRole("alert").waitFor();
  assert.equal(
    await edit.getByRole("textbox", { name: "A che cosa serve" }).inputValue(),
    "Testo mio",
  );
  await edit
    .getByRole("button", { name: "Carica la versione aggiornata" })
    .click();
  assert.equal(
    await edit.getByRole("textbox", { name: "A che cosa serve" }).inputValue(),
    "Testo di un’altra scheda",
  );
  await page.keyboard.press("Escape");
  await edit.waitFor({ state: "detached" });

  // People: add, name a manager, assign shared work, then remove.
  await project.getByRole("button", { name: "Persone" }).click();
  const people = region("Persone del progetto");
  // An old sign-in asks for a confirmation and keeps the choice.
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
    [lead.id],
  );
  await people.getByLabel("Aggiungi una persona").selectOption("Ada Sintetica");
  await people.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await people.getByRole("button", { name: "Conferma accesso" }).click();
  await people
    .getByRole("button", { name: "Conferma accesso" })
    .waitFor({ state: "detached" });
  await people.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await status("Persone del progetto", "Ada Sintetica fa parte");
  await people
    .getByRole("button", { name: "Nomina manager Ada Sintetica" })
    .click();
  await people.getByRole("button", { name: "7 giorni", exact: true }).click();
  await people.getByText(/^Manager fino a/).waitFor();
  await ada.create(base + "/tasks", {
    title: "Accendere il faro",
    project_id: id,
    due: addDays(today, 5),
    priority: "Media",
    share_with_project: true,
  });
  // A manager plans, but neither edits the details nor names managers.
  const helper = await watch(ada.context);
  await helper.goto(`${origin}/progetti?w=${workspace}&project=${id}`);
  await helper.getByRole("button", { name: "Persone" }).click();
  const seen = helper.getByRole("dialog", { name: "Persone del progetto" });
  await seen.getByText("Responsabile", { exact: true }).waitFor();
  assert.equal(
    await helper.getByRole("button", { name: "Modifica", exact: true }).count(),
    0,
  );
  assert.equal(await seen.getByText(/Nomina|Togli/).count(), 0);
  assert.equal(await seen.getByText("Ospiti esterni").count(), 0);

  await people.getByRole("button", { name: /^Togli dal progetto Ada/ }).click();
  await check(page, "project-people");
  await people.getByRole("button", { name: "Togli Ada Sintetica" }).click();
  await status("Persone del progetto", "non fa più parte");
  const waiting = people.getByRole("combobox", {
    name: "Chi segue Accendere il faro",
  });
  await waiting.waitFor();
  const me = (await lead.call("GET", path + "/team")).people.find(
    ({ role }) => role === "lead",
  );
  await waiting.selectOption(me.name);
  await people.getByRole("button", { name: "Affida Accendere" }).click();
  await status("Persone del progetto", "è affidata a");
  await people.getByText("Ogni attività condivisa").waitFor();
  await people.getByText(/ha tolto Ada Sintetica$/).waitFor();
  // The person removed loses the people and the plan at once.
  for (const part of ["team", "planning"])
    assert.ok(
      [403, 404].includes(
        (
          await ada.context.request.get(`${origin}/api/v1/${path}/${part}`)
        ).status(),
      ),
    );

  // A guest from outside the workspace reads the chosen parts for a while.
  await people.getByRole("button", { name: "Fai entrare un ospite" }).click();
  await people.getByLabel("Codice dell’account").fill(guest.id);
  await people.getByRole("button", { name: "Concedi l’accesso" }).click();
  await status("Persone del progetto", "Accesso concesso.");
  await check(page, "project-guests");
  assert.equal((await guest.call("GET", "me/guest-projects")).items.length, 1);
  await people.getByRole("button", { name: "Togli l’accesso" }).click();
  await status("Persone del progetto", "Accesso tolto.");
  assert.equal((await guest.call("GET", "me/guest-projects")).items.length, 0);
  await page.keyboard.press("Escape");
  await people.waitFor({ state: "detached" });

  // Plan: budget, time, prerequisites and files.
  await project.getByRole("button", { name: "Piano" }).click();
  const plan = region("Piano");
  await plan.getByLabel("Importo").fill("12.000,50");
  await plan.getByRole("button", { name: "Salva il budget" }).click();
  await plan.getByText("Budget salvato.").waitFor();
  await plan.locator(".amount").getByText("12.000,50").waitFor();
  await plan.getByRole("button", { name: "Prevedi il tempo" }).click();
  await plan.getByLabel("Persona").selectOption(me.name);
  assert.equal(await plan.getByLabel("Dal").inputValue(), today);
  await plan.getByLabel("Ore").fill("molte");
  await plan.getByRole("button", { name: "Salva il tempo" }).click();
  await plan.getByRole("alert").getByText("Scrivi le ore").waitFor();
  await plan.getByLabel("Ore").fill("7,5");
  await plan.getByRole("button", { name: "Salva il tempo" }).click();
  await plan.getByText("In tutto 7 ore 30 minuti.").waitFor();
  await plan.getByLabel("Aspetta un altro progetto").selectOption({
    label: "Portale clienti",
  });
  await plan.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await plan.getByRole("link", { name: "Portale clienti" }).waitFor();
  await check(page, "project-plan");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    plan.getByRole("button", { name: "Attività in CSV" }).click(),
  ]);
  assert.equal(file.suggestedFilename().normalize(), "attività-faro-1.csv");
  assert.match(await readFile(await file.path(), "utf8"), /Accendere il faro/);
  const [whole] = await Promise.all([
    page.waitForEvent("download"),
    plan.getByRole("button", { name: "Tutto il progetto in JSON" }).click(),
  ]);
  assert.equal(whole.suggestedFilename(), "progetto-faro-1.json");
  assert.match(
    JSON.stringify(JSON.parse(await readFile(await whole.path(), "utf8"))),
    /Accendere il faro/,
  );
  await plan.getByRole("button", { name: "Non aspettarlo più" }).click();
  await plan.getByText("non ne aspetta altri").waitFor();

  // The other project cannot wait for this one when this one waits for it.
  const portal = projects.find(({ name }) => name === "Portale clienti");
  await lead.call("PUT", `${path}/dependencies/${portal.id}`);
  await page.goto(
    `${origin}/progetti?w=${workspace}&project=${portal.id}&sheet=project-plan:`,
  );
  await plan.getByLabel("Aspetta un altro progetto").selectOption({
    label: "Faro nuovo",
  });
  await plan.getByRole("button", { name: "Aggiungi", exact: true }).click();
  await plan.getByRole("alert").getByText("a vicenda").waitFor();

  // Without management a reader sees only the prerequisites.
  await helper.goto(
    `${origin}/progetti?w=${workspace}&project=${id}&sheet=project-plan:`,
  );
  const read = helper.getByRole("dialog", { name: "Piano", exact: true });
  await read.getByRole("link", { name: "Portale clienti" }).waitFor();
  assert.equal(await read.getByText("Budget previsto").count(), 0);
  assert.equal(await read.getByRole("combobox").count(), 0);
  await helper.goto(
    `${origin}/progetti?w=${workspace}&project=${id}&sheet=project-edit:`,
  );
  await helper.getByText("Solo chi è responsabile").waitFor();

  // The search turns its text into a project.
  await page.goto(`${origin}/cerca?w=${workspace}&q=Molo+sud`);
  await page
    .getByRole("region", { name: "Crea" })
    .getByRole("button", { name: "Progetto" })
    .click();
  assert.equal(
    await form.getByLabel("Nome", { exact: true }).inputValue(),
    "Molo sud",
  );
  await form.getByLabel("Area").fill("Porto");
  await form.getByRole("button", { name: "Crea il progetto" }).click();
  await page.waitForURL(/\/progetti\?/);
  await page.getByRole("heading", { name: "Molo sud" }).waitFor();

  // Dark theme and phones.
  const planned = `${origin}/progetti?w=${workspace}&project=${id}`;
  await page.goto(planned);
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await page.goto(planned + "&sheet=project-plan:");
  await plan.getByText("In tutto 7 ore").waitFor();
  await check(page, "project-plan-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "phone-project-plan");
  for (const [sheet, name, wait] of [
    ["people", "Persone del progetto", "Responsabile"],
    ["edit", "Dettagli del progetto", "Forma e colore"],
  ]) {
    await page.goto(
      `${origin}/progetti?w=${workspace}&project=${id}&sheet=project-${sheet}:`,
    );
    await region(name).getByText(wait, { exact: true }).waitFor();
    await check(page, "phone-project-" + sheet);
  }

  // The check provokes conflicts and one old sign-in on purpose.
  assert.deepEqual(
    problems.filter((problem) => !/status of (409|428)/.test(problem)),
    [],
  );
  console.log(
    "PASS project creation from the list, a template and the search, details, conflicts, managers, removal, assignments, guests, budget, time, prerequisites, download, limits by role, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
