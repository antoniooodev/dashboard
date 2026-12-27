// Checks the Spese screen from a draft to its reimbursement, with three people.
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
const month = today.slice(0, 7);
const lastMonth = addDays(month + "-01", -1);
/** Refusals that the check provokes on purpose. */
const forgive = (status) =>
  problems.splice(
    0,
    problems.length,
    ...problems.filter((problem) => !problem.includes("status of " + status)),
  );

try {
  const reader = await signIn({ locale: "it-IT" });
  const approver = await signIn({ locale: "it-IT" });
  const second = await signIn({ locale: "it-IT" });
  const workspace = (await reader.call("GET", "me")).workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const base = "workspaces/" + workspace;
  const expenses = base + "/finance/expenses";
  const { projects } = await reader.call("GET", base + "/overview");
  const { id: portal } = projects.find(
    ({ name }) => name === "Portale clienti",
  );
  for (const [person, name] of [
    [approver, "Ada Sintetica"],
    [second, "Bruno Sintetico"],
  ]) {
    await owner.query("UPDATE identities SET name=$2 WHERE id=$1", [
      person.id,
      name,
    ]);
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
      [workspace, person.id],
    );
  }
  await owner.query(
    `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement,allow_reopen)
     VALUES($1,'required',true,true,true,true)`,
    [workspace],
  );
  await owner.query(
    "INSERT INTO finance_allowed_currencies(workspace_id,currency,max_amount) VALUES($1,'EUR',1000),($1,'CHF',NULL)",
    [workspace],
  );
  await owner.query(
    "INSERT INTO finance_cost_centers(workspace_id,code,name,active) VALUES($1,'PROD','Prodotto',true),($1,'MKT','Marketing',true)",
    [workspace],
  );
  await owner.query(
    `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
     SELECT $1,id,now()+interval '1 day',true FROM unnest($2::uuid[]) id`,
    [workspace, [reader.id, approver.id, second.id]],
  );
  await owner.query(
    "INSERT INTO finance_report_readers(workspace_id,user_id,expires_at) VALUES($1,$2,now()+interval '1 day')",
    [workspace, reader.id],
  );
  const draft = (person, fields) =>
    person.create(expenses, {
      spent_on: today,
      category: "Viaggi",
      currency: "EUR",
      ...fields,
    });
  await draft(reader, { description: "Monitor", amount: "279" });
  await draft(reader, {
    description: "Hotel Zurigo",
    amount: "310",
    currency: "CHF",
  });
  await draft(reader, {
    description: "Taxi del mese scorso",
    amount: "23.80",
    spent_on: lastMonth,
  });

  const page = await watch(reader.context);
  const ledger = page.getByRole("region", { name: "Spese", exact: true });
  const sheetOn = (where) => (name) =>
    where.getByRole("region", { name, exact: true });
  const sheet = sheetOn(page);
  const row = (name) => ledger.getByRole("button", { name });
  const totals = ledger.getByLabel("Totali");
  const confirmIfAsked = async (where) => {
    // The local session may or may not be recent enough.
    const confirm = where.getByRole("button", { name: "Conferma accesso" });
    if (await confirm.isVisible()) {
      await confirm.click();
      await confirm.waitFor({ state: "detached" });
      return true;
    }
    return false;
  };

  // The menu leads here. Currencies are never added together.
  await page.goto(origin + "/settimana");
  await page.getByRole("link", { name: "Spese", exact: true }).click();
  await page.waitForURL(/\/spese\?/);
  await row(/^Monitor/).waitFor();
  await totals.getByText("279,00").waitFor();
  await totals.getByText("310,00").waitFor();
  assert.equal(await row(/Taxi del mese scorso/).count(), 0);
  const budgets = page.getByRole("complementary", {
    name: "Budget per centro di costo",
  });
  await budgets.getByText(/Nessun budget|accesso recente/).waitFor();
  await confirmIfAsked(budgets);
  await budgets.getByText("Nessun budget per questo mese.").waitFor();
  await check(page, "expenses");

  // Months, search, state and currency narrow the list and its totals.
  await ledger.getByRole("button", { name: "Mese precedente" }).click();
  await row(/Taxi del mese scorso/).waitFor();
  await totals.getByText("23,80").waitFor();
  await ledger.getByRole("button", { name: "Tutte", exact: true }).click();
  await row(/^Monitor/).waitFor();
  await ledger.getByLabel("Cerca nelle spese").fill("ZURIGO");
  await row(/^Monitor/).waitFor({ state: "detached" });
  await row(/^Hotel Zurigo/).waitFor();
  await ledger.getByLabel("Cerca nelle spese").fill("");
  await row(/^Monitor/).waitFor();
  await ledger.getByLabel("Valuta").selectOption("EUR");
  await row(/^Hotel Zurigo/).waitFor({ state: "detached" });
  await ledger.getByLabel("Stato").selectOption("approved");
  await ledger.getByText("Nessuna spesa con questi filtri.").waitFor();
  await page.goto(`${origin}/spese?w=${workspace}`);

  // Rules: categories, one budget and the second approval.
  await ledger.getByRole("button", { name: "Regole" }).click();
  const rules = sheet("Regole e budget");
  await rules.getByLabel("Una per riga").fill("Viaggi\nVitto");
  const saveCategories = rules.getByRole("button", {
    name: "Salva le categorie",
  });
  await saveCategories.click();
  await rules
    .getByText(/Categorie salvate|accesso recente/)
    .first()
    .waitFor();
  if (await confirmIfAsked(rules)) await saveCategories.click();
  await rules.getByText("Categorie salvate.").waitFor();
  await rules.getByLabel("Centro di costo").selectOption("PROD");
  await rules.getByLabel("Budget", { exact: true }).fill("1.500");
  await rules.getByLabel(/^Valuta(?! della)/).selectOption("EUR");
  await rules.getByRole("button", { name: "Salva il budget" }).click();
  await rules.getByText("Budget salvato.").waitFor();
  await rules.getByText(/Ora è 1\.?500,00/).waitFor();
  await budgets.getByText(/0,00.*impegnati su 1\.?500,00/).waitFor();
  await rules.getByLabel("Valuta della soglia").selectOption("EUR");
  await rules.getByLabel("Serve una seconda approvazione da").fill("duecento");
  await rules.getByRole("checkbox", { name: "Bruno Sintetico" }).check();
  await rules.getByRole("button", { name: "Salva la soglia" }).click();
  await rules.getByText(/Scrivi un importo maggiore di zero/).waitFor();
  await rules.getByLabel("Serve una seconda approvazione da").fill("250");
  await rules.getByRole("button", { name: "Salva la soglia" }).click();
  await rules.getByText(/Due approvazioni da 250,00/).waitFor();
  await check(page, "expenses-rules");
  await page.keyboard.press("Escape");
  await rules.waitFor({ state: "detached" });

  // A new expense keeps its project, and its amount is read the Italian way.
  await ledger.getByRole("button", { name: "Nuova spesa" }).click();
  const form = sheet("Nuova spesa");
  await form.getByLabel("Per cosa").fill("Treno Milano–Roma");
  await form.getByLabel("Importo").fill("148,555");
  await form.getByRole("button", { name: "Viaggi" }).click();
  await form.getByLabel("Progetto").selectOption(portal);
  await form.getByRole("button", { name: "Salva la spesa" }).click();
  await form.getByText(/Scrivi un importo maggiore di zero/).waitFor();
  await form.getByLabel("Importo").fill("1.148,50");
  await form.getByRole("button", { name: "Salva la spesa" }).click();
  const train = sheet("Treno Milano–Roma");
  await train.waitFor();
  assert.equal(await train.getByLabel("Importo").inputValue(), "1148,50");
  await row(/^Treno Milano–Roma.*Portale clienti.*Bozza/).waitFor();
  const id = new URL(page.url()).searchParams.get("sheet").slice(8);

  // Unsaved text survives a change made elsewhere.
  await train.getByLabel("Importo").fill("148,50");
  await reader.call("PUT", `${expenses}/${id}`, {
    revision: 1,
    spent_on: today,
    description: "Treno per Roma",
    category: "Viaggi",
    amount: "150",
    currency: "EUR",
  });
  await train.getByRole("button", { name: "Salva le modifiche" }).click();
  await page.getByText("è cambiata altrove mentre la modificavi").waitFor();
  const renamed = sheet("Treno per Roma");
  assert.equal(await renamed.getByLabel("Importo").inputValue(), "148,50");
  forgive(409);
  await renamed
    .getByRole("button", { name: /^Carica la versione aggiornata/ })
    .click();
  assert.equal(await renamed.getByLabel("Importo").inputValue(), "150,00");
  await renamed.getByLabel("Importo").fill("148,50");
  const send = renamed.getByRole("button", { name: "Invia la richiesta" });
  assert.ok(await send.isDisabled());
  await renamed.getByRole("button", { name: "Salva le modifiche" }).click();
  await renamed.getByText("Salvata.").waitFor();

  // A receipt is required. It opens in the reader.
  await renamed.getByText("Allega almeno un giustificativo.").waitFor();
  assert.ok(await send.isDisabled());
  const picker = renamed.getByLabel("Giustificativo da allegare");
  await picker.setInputFiles({
    name: "archivio.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("a;b"),
  });
  await renamed.getByText(/^Scegli un PDF, un documento Office/).waitFor();
  const photo = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(40, 30);
    const context = canvas.getContext("2d");
    context.fillStyle = "#2450f0";
    context.fillRect(0, 0, 40, 30);
    const blob = await canvas.convertToBlob({ type: "image/jpeg" });
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  await picker.setInputFiles({
    name: "biglietto.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from(photo),
  });
  const receipt = renamed.getByRole("button", {
    name: "biglietto.jpg",
    exact: true,
  });
  await receipt.waitFor();
  await check(page, "expenses-draft");
  await renamed.getByRole("button", { name: "Togli biglietto.jpg" }).click();
  await receipt.waitFor({ state: "detached" });
  assert.ok(await send.isDisabled());
  const text = Buffer.from("Biglietto sintetico\n");
  await picker.setInputFiles({
    name: "biglietto.txt",
    mimeType: "text/plain",
    buffer: text,
  });
  await renamed
    .getByRole("button", { name: "biglietto.txt", exact: true })
    .waitFor();

  // The request goes to one approver and leaves the draft locked.
  await renamed
    .getByLabel("Chi approva")
    .selectOption({ label: "Ada Sintetica" });
  await renamed.getByLabel("Centro di costo").selectOption("PROD");
  await send.click();
  await renamed.getByText("Richiesta di rimborso").waitFor();
  await renamed.getByText("Ada Sintetica").first().waitFor();
  await row(/^Treno per Roma.*Da approvare/).waitFor();
  await budgets.getByText(/148,50.*impegnati su/).waitFor();
  assert.equal(await renamed.getByLabel("Importo").count(), 0);
  await check(page, "expenses-request");

  // The approver finds it, reads the receipt and refuses with a reason.
  const desk = await watch(approver.context);
  const deskSheet = sheetOn(desk);
  await desk.goto(`${origin}/spese?w=${workspace}`);
  await desk.getByRole("button", { name: /^Assegnate a te 1/ }).click();
  await desk
    .getByRole("button", { name: /^Treno per Roma.*Tocca a te/ })
    .click();
  const request = deskSheet("Treno per Roma");
  await request
    .getByRole("button", { name: "biglietto.txt", exact: true })
    .click();
  const receiptWindow = desk.getByRole("dialog", { name: "biglietto.txt" });
  await receiptWindow.getByText("Biglietto sintetico").waitFor();
  const [download] = await Promise.all([
    desk.waitForEvent("download"),
    receiptWindow.getByRole("button", { name: "Scarica" }).click(),
  ]);
  assert.deepEqual(await readFile(await download.path()), text);
  await desk.keyboard.press("Escape");
  await receiptWindow.waitFor({ state: "detached" });
  await check(desk, "expenses-decision");
  const decide = async (where, action, reason) => {
    const button = where.getByRole("button", { name: action, exact: true });
    await where.getByLabel("Motivazione, resta nello storico").fill(reason);
    await button.click();
    await where
      .getByText(reason)
      .or(where.getByText(/accesso recente|Primo livello approvato/))
      .first()
      .waitFor();
    if (await confirmIfAsked(where)) await button.click();
  };
  await decide(request, "Rifiuta", "Manca la data del viaggio");
  await request.getByText(/^Rifiutata\. Chi l’ha inviata/).waitFor();
  forgive(428);

  // The reader corrects it in a new draft, and the first request stays.
  await page.reload();
  await renamed.getByText("Manca la data del viaggio").waitFor();
  await renamed
    .getByRole("button", { name: "Correggi in una nuova bozza" })
    .click();
  await page.waitForURL((url) => url.searchParams.getAll("sheet").length === 2);
  const copy = renamed.last();
  await copy.getByLabel("Per cosa").fill("Treno per Roma del 12");
  await copy.getByRole("button", { name: "Salva le modifiche" }).click();
  const corrected = sheet("Treno per Roma del 12");
  await corrected.getByText("Salvata.").waitFor();
  await page.goto(`${origin}/spese?w=${workspace}&state=rejected`);
  await row(/^Treno per Roma .*Rifiutata/).waitFor();
  assert.equal(await row(/Treno per Roma del 12/).count(), 0);
  assert.equal(await row(/^Monitor/).count(), 0);

  // Above the threshold a second person must agree before the reimbursement.
  const claimed = await draft(reader, {
    description: "Licenza font",
    amount: "320",
    project_id: portal,
  });
  await reader.call(
    "PUT",
    `${expenses}/${claimed.id}/receipts/${crypto.randomUUID()}`,
    { filename: "licenza.txt", data: text.toString("base64") },
  );
  await reader.create(`${expenses}/${claimed.id}/claim`, {
    revision: 1,
    approver_id: approver.id,
    cost_center_code: "PROD",
  });
  await desk.goto(`${origin}/spese?w=${workspace}&sheet=claim:${claimed.id}`);
  const license = deskSheet("Licenza font");
  await license.getByText("1 di 2").waitFor();
  await decide(license, "Approva", "Serve al progetto");
  await license.getByText("Primo livello approvato.").waitFor();
  const vault = await watch(second.context);
  await vault.goto(`${origin}/spese?w=${workspace}&sheet=claim:${claimed.id}`);
  const last = sheetOn(vault)("Licenza font");
  await last.getByText("2 di 2").waitFor();
  await decide(last, "Approva", "Prezzo corretto");
  await last.getByLabel(/^Nota sul rimborso/).fill("Bonifico inviato");
  await last.getByRole("button", { name: "Segna come rimborsata" }).click();
  await last
    .getByLabel("Riferimento del pagamento")
    .fill("BON-" + month.replace("-", ""));
  await last.getByRole("button", { name: "Registra il pagamento" }).click();
  await last.getByText("Pagata", { exact: true }).waitFor();
  await last.getByLabel("Riferimento del pagamento").waitFor({
    state: "detached",
  });
  await check(vault, "expenses-paid");
  forgive(428);

  // The reader follows it from the project, and cancels another request.
  await page.goto(`${origin}/progetti?w=${workspace}&project=${portal}`);
  await page
    .getByRole("complementary", { name: "Nel faldone" })
    .getByRole("link", { name: /^Rimborsate/ })
    .click();
  await page.waitForURL(/\/spese\?.*state=reimbursed/);
  await row(/^Licenza font.*Rimborsata/).click();
  await sheet("Licenza font").getByText("Prezzo corretto").waitFor();
  const meal = await draft(reader, {
    description: "Pranzo con cliente",
    amount: "40",
    category: "Vitto",
  });
  await reader.call(
    "PUT",
    `${expenses}/${meal.id}/receipts/${crypto.randomUUID()}`,
    { filename: "pranzo.txt", data: text.toString("base64") },
  );
  await reader.create(`${expenses}/${meal.id}/claim`, {
    revision: 1,
    approver_id: approver.id,
    cost_center_code: "MKT",
  });
  await page.goto(`${origin}/spese?w=${workspace}&sheet=claim:${meal.id}`);
  const lunch = sheet("Pranzo con cliente");
  await lunch.getByRole("button", { name: "Annulla la richiesta" }).click();
  await lunch.getByRole("button", { name: "Conferma l’annullamento" }).click();
  await row(/^Pranzo con cliente.*Annullata/).waitFor();
  await page.keyboard.press("Escape");

  // Repeating expenses are added and stopped.
  await ledger.getByRole("button", { name: "Si ripetono" }).click();
  const recurring = sheet("Spese che si ripetono");
  await recurring
    .getByRole("button", { name: "Aggiungi una spesa che si ripete" })
    .click();
  await recurring.getByRole("button", { name: "Abbonamento" }).click();
  await recurring.getByLabel("Per cosa").fill("Archivio foto");
  await recurring.getByLabel("Importo").fill("19,50");
  await recurring.getByRole("button", { name: "Viaggi" }).click();
  await recurring.getByRole("button", { name: "Salva", exact: true }).click();
  await recurring.getByText(/19,50.*ogni mese, abbonamento/).waitFor();
  await check(page, "expenses-recurring");
  await recurring
    .getByRole("button", { name: "Interrompi Archivio foto" })
    .click();
  await recurring.getByRole("button", { name: /^Conferma: interr/ }).click();
  await recurring.getByText("Interrotta", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await recurring.waitFor({ state: "detached" });

  // The report groups amounts by state and leaves as a file.
  await ledger.getByRole("button", { name: "Report" }).click();
  const report = sheet("Report dei rimborsi");
  await report.getByRole("button", { name: "Prepara il report" }).click();
  await report
    .getByRole("row", { name: /Rimborsate 1 320,00/ })
    .first()
    .waitFor();
  await check(page, "expenses-report");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    report.getByRole("button", { name: /CSV$/ }).click(),
  ]);
  const csv = await readFile(await file.path(), "utf8");
  assert.match(csv, /320/);
  assert.doesNotMatch(csv, /Licenza font|Sintetic/);
  await page.keyboard.press("Escape");
  await report.waitFor({ state: "detached" });

  // A strict budget refuses what does not fit, and says why.
  await ledger.getByRole("button", { name: "Regole" }).click();
  await rules.getByLabel("Centro di costo").selectOption("PROD");
  await rules.getByLabel("Budget", { exact: true }).fill("200");
  await rules.getByLabel(/^Valuta(?! della)/).selectOption("EUR");
  await rules.getByRole("button", { name: "Salva il budget" }).click();
  await rules.getByText("Budget salvato.").waitFor();
  await owner.query(
    "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE user_id=$1",
    [reader.id],
  );
  const strict = rules.getByRole("switch", {
    name: "Blocca le richieste che superano il budget",
  });
  await strict.click();
  const confirm = rules.getByRole("button", { name: "Conferma accesso" });
  await confirm.click();
  await confirm.waitFor({ state: "detached" });
  await strict.click();
  await page.waitForFunction(
    (element) => element.checked && !element.disabled,
    await strict.elementHandle(),
  );
  forgive(428);
  const { id: large } = await draft(reader, {
    description: "Monitor nuovo",
    amount: "279",
  });
  await page.goto(`${origin}/spese?w=${workspace}&sheet=expense:${large}`);
  const screen = sheet("Monitor nuovo");
  await screen.getByLabel("Giustificativo da allegare").setInputFiles({
    name: "monitor.txt",
    mimeType: "text/plain",
    buffer: text,
  });
  await screen
    .getByRole("button", { name: "monitor.txt", exact: true })
    .waitFor();
  await screen
    .getByLabel("Chi approva")
    .selectOption({ label: "Ada Sintetica" });
  await screen.getByLabel("Centro di costo").selectOption("PROD");
  await screen.getByRole("button", { name: "Invia la richiesta" }).click();
  await screen.getByText(/Controlla limite, budget/).waitFor();
  forgive(422);
  await page.goto(`${origin}/spese?w=${workspace}`);

  // Someone without a delegation sees neither rules nor other people's money.
  const colleague = await signIn();
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, colleague.id],
  );
  const outsider = await watch(colleague.context);
  await outsider.goto(
    `${origin}/spese?w=${workspace}&view=assigned&sheet=claim:${claimed.id}`,
  );
  await outsider.getByText("Non è disponibile con i tuoi permessi").waitFor();
  forgive(404);
  await outsider.keyboard.press("Escape");
  await outsider.getByText("Nessuna spesa in questo periodo.").waitFor();
  for (const name of ["Regole", "Report", /^Assegnate a te/])
    assert.equal(await outsider.getByRole("button", { name }).count(), 0);

  // Dark theme and phones.
  await page.getByRole("button", { name: "Passa al tema scuro" }).click();
  await budgets.getByText(/impegnati su/).waitFor();
  await check(page, "expenses-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await check(page, "phone-expenses");
  await row(/^Licenza font/).click();
  await sheet("Licenza font").getByText("Prezzo corretto").waitFor();
  await check(page, "phone-expenses-request");
  await page.goBack();
  await ledger.getByRole("button", { name: "Nuova spesa" }).click();
  await form.waitFor();
  await check(page, "phone-expenses-new");

  assert.deepEqual(problems, []);
  console.log(
    "PASS totals and filters, rules, drafts, concurrent changes, receipts, requests, refusal and correction, two approvals, reimbursement, cancellation, repeating expenses, report, access, dark theme, phone layout and accessibility.",
  );
} finally {
  await finish();
}
