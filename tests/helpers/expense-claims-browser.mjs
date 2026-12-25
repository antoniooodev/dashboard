import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";

export async function verifyExpenseClaimsBrowser(
  browser,
  origin,
  checkAccessibility,
) {
  const viewport = { width: 1366, height: 900 };
  const withReceipts = process.env.TEST_ATTACHMENTS === "1";
  const receiptName = "ricevuta-sintetica.txt";
  const receiptBytes = Buffer.from("Ricevuta di prova senza dati reali\n");
  const applicant = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  const approver = await browser.newContext({
    viewport,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const secondApprover = await browser.newContext({
    viewport,
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const keys = JSON.parse(await readFile(".local/database.json", "utf8"));
  const owner = new pg.Client({
    host: "127.0.0.1",
    port: Number(process.env.PGPORT || 55431),
    user: "local_owner",
    password: keys.admin,
    database: "postgres",
  });
  try {
    await owner.connect();
    for (const context of [applicant, approver, secondApprover]) {
      assert.equal(
        (
          await context.request.post(origin + "/api/v1/auth/local", {
            headers: { Origin: origin },
          })
        ).status(),
        201,
      );
    }
    const { workspaces, account_id: applicantId } = await (
      await applicant.request.get(origin + "/api/v1/me")
    ).json();
    const workspace = workspaces.find(({ name }) => name === "Studio Atlas").id;
    const { account_id: secondId } = await (
      await secondApprover.request.get(origin + "/api/v1/me")
    ).json();
    const { value: session } = (await approver.cookies()).find(
      ({ name }) => name === "forma_session",
    );
    const digest = createHash("sha256").update(session).digest("hex");
    const {
      rows: [{ user_id: approverId }],
    } = await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
      digest,
    ]);
    await owner.query(
      "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2),($1,$3)",
      [workspace, approverId, secondId],
    );
    await owner.query(
      "UPDATE identities SET name='Secondo revisore sintetico' WHERE id=$1",
      [secondId],
    );
    await owner.query(
      `INSERT INTO finance_workflow_policies(workspace_id,receipt_policy,cost_center_required,allow_cancel,allow_reimbursement)
       VALUES($1,$2,true,true,true)`,
      [workspace, withReceipts ? "required" : "none"],
    );
    await owner.query(
      "INSERT INTO finance_allowed_currencies(workspace_id,currency,max_amount) VALUES($1,'EUR',100)",
      [workspace],
    );
    await owner.query(
      "INSERT INTO finance_cost_centers(workspace_id,code,name,active) VALUES($1,'STUDIO','Centro sintetico',true)",
      [workspace],
    );
    await owner.query(
      `INSERT INTO finance_approver_delegations(workspace_id,user_id,expires_at,can_reimburse)
       VALUES($1,$2,now()+interval '20 minutes',true),($1,$3,now()+interval '20 minutes',true)`,
      [workspace, approverId, secondId],
    );
    await owner.query(
      "INSERT INTO finance_report_readers(workspace_id,user_id,expires_at) SELECT $1,id,now()+interval '20 minutes' FROM identities WHERE id IN ($2,$3)",
      [workspace, approverId, applicantId],
    );

    const path =
      origin + "/api/v1/workspaces/" + workspace + "/finance/expenses";
    const options = await applicant.request.get(path + "/project-options");
    assert.equal(options.status(), 200);
    const project = (await options.json()).find(
      ({ name }) => name === "Operations hub",
    );
    assert.ok(project);
    const response = await applicant.request.post(path, {
      headers: { Origin: origin, "Idempotency-Key": randomUUID() },
      data: {
        spent_on: "2026-11-19",
        amount: "12.3",
        currency: "EUR",
        category: "Materiali",
        description: "Richiesta sintetica di laboratorio",
        project_id: project.id,
      },
    });
    assert.equal(response.status(), 201);
    const { id } = await response.json();
    const reviewPath = path + "/" + id + "/claim";
    assert.equal((await approver.request.get(reviewPath)).status(), 404);
    const openExpenses = async (context, mobile = false) => {
      const page = await context.newPage();
      await page.goto(origin + "/precedente?w=" + workspace);
      if (mobile)
        await page
          .getByRole("button", { name: "Apri navigazione" })
          .press("Enter");
      await page
        .getByRole("navigation", { name: "Navigazione principale" })
        .getByRole("button", { name: "Spese", exact: true })
        .press("Enter");
      return page;
    };
    const form = await openExpenses(applicant, true);
    const categories = form
      .locator("details")
      .filter({ hasText: "Categorie di rimborso" });
    await categories
      .getByText("Categorie di rimborso", { exact: true })
      .press("Enter");
    const recurring = form
      .locator("details")
      .filter({ hasText: "Spese ricorrenti e abbonamenti" });
    await recurring
      .getByText("Spese ricorrenti e abbonamenti", { exact: true })
      .press("Enter");
    const reportTrigger = form.getByRole("button", {
      name: "Apri report",
      exact: true,
    });
    await reportTrigger.click();
    const budget = form
      .locator("details")
      .filter({ hasText: "Budget mensili" });
    await budget.getByText("Budget mensili", { exact: true }).press("Enter");
    await budget.getByLabel("Centro di costo").selectOption("STUDIO");
    await budget.getByLabel("Valuta").selectOption("EUR");
    await budget.getByLabel("Importo").fill("99,90");
    await budget.getByRole("button", { name: "Salva budget" }).click();
    await budget.getByText("Budget salvato.", { exact: true }).waitFor();
    await budget
      .getByRole("table")
      .getByRole("cell", { name: "99,90", exact: true })
      .first()
      .waitFor();
    const enforce = budget.getByRole("checkbox", {
      name: "Blocca le nuove richieste che superano il budget",
    });
    assert.equal(await enforce.isChecked(), false);
    await enforce.click();
    await budget.getByText("Limiti applicati alle nuove richieste.").waitFor();
    assert.equal(await enforce.isChecked(), true);
    await enforce.click();
    await budget.getByText("Limiti usati per il monitoraggio.").waitFor();
    assert.equal(await enforce.isChecked(), false);
    await checkAccessibility(form, "Mobile cost center budget");
    const tiers = form
      .locator("details")
      .filter({ hasText: "Approvazioni a due livelli" });
    await tiers
      .getByText("Approvazioni a due livelli", { exact: true })
      .press("Enter");
    await tiers.getByLabel("Importo minimo").fill("80,00");
    await tiers
      .getByRole("checkbox", { name: "Secondo revisore sintetico" })
      .check();
    await tiers.getByRole("button", { name: "Salva soglia" }).click();
    await tiers
      .getByText("Soglia di approvazione salvata.", { exact: true })
      .waitFor();
    await checkAccessibility(
      form,
      "Mobile Finance approval tier configuration",
    );
    await form
      .getByRole("button", { name: "Chiudi report", exact: true })
      .click();
    await owner.query(
      "DELETE FROM finance_report_readers WHERE workspace_id=$1 AND user_id=$2",
      [workspace, applicantId],
    );
    await recurring
      .getByRole("button", { name: "Nuova programmazione" })
      .click();
    await recurring.getByLabel("Tipo").selectOption("subscription");
    await recurring.getByLabel("Descrizione").fill("Abbonamento sintetico");
    await recurring.getByLabel("Categoria").fill("Materiali");
    await recurring.getByLabel("Importo").fill("19,50");
    await checkAccessibility(form, "Mobile recurring expense schedule");
    await recurring
      .getByRole("button", { name: "Salva programmazione" })
      .click();
    await recurring
      .getByText("Programmazione salvata.", { exact: true })
      .waitFor();
    await recurring
      .getByRole("button", { name: "Interrompi Abbonamento sintetico" })
      .click();
    await recurring
      .getByRole("button", { name: "Interrompi programmazione" })
      .click();
    await recurring
      .getByText("Programmazione interrotta.", { exact: true })
      .waitFor();
    await recurring
      .getByText("Spese ricorrenti e abbonamenti", { exact: true })
      .press("Enter");
    await categories.getByLabel("Una categoria per riga").fill("Materiali");
    const categoryResponse = form.waitForResponse(
      (response) =>
        response.url().endsWith("/finance/expenses/categories") &&
        response.request().method() === "PUT",
    );
    await categories.getByRole("button", { name: "Salva categorie" }).click();
    if ((await categoryResponse).status() === 428) {
      await categories
        .getByRole("button", { name: "Conferma accesso", exact: true })
        .click();
    }
    await categories
      .getByRole("status")
      .filter({ hasText: "Categorie salvate." })
      .waitFor();
    await checkAccessibility(form, "Mobile Finance categories");
    await categories
      .getByText("Categorie di rimborso", { exact: true })
      .press("Enter");
    await form
      .getByRole("button", {
        name: "Richiedi rimborso per Richiesta sintetica di laboratorio",
      })
      .press("Enter");
    const submission = form.getByRole("dialog", {
      name: "Richiesta di rimborso",
    });
    await submission.getByLabel("Approvatore").selectOption(approverId);
    await submission.getByLabel("Centro di costo").selectOption("STUDIO");
    const send = submission.getByRole("button", { name: "Invia richiesta" });
    if (withReceipts) {
      assert.equal(await send.isDisabled(), true);
      await submission.getByLabel(/Carica giustificativo/).setInputFiles({
        name: receiptName,
        mimeType: "text/plain",
        buffer: receiptBytes,
      });
      await submission.getByRole("link", { name: receiptName }).waitFor();
    }
    await checkAccessibility(form, "Mobile expense claim submission");
    assert.equal(
      await form.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    await send.click();
    await submission
      .getByRole("status")
      .filter({ hasText: "Richiesta di rimborso inviata." })
      .waitFor();
    await submission.getByRole("button", { name: "Chiudi" }).click();
    await submission.waitFor({ state: "hidden" });

    const review = await openExpenses(approver);
    const assigned = review.getByRole("region", {
      name: "Richieste assegnate",
    });
    await assigned
      .getByRole("button", { name: /Richiesta sintetica di laboratorio/ })
      .waitFor();
    const inbox = async (page) => {
      await page
        .getByRole("button", { name: "Notifiche", exact: true })
        .press("Enter");
      const overlay = page.getByRole("dialog", { name: "Notifiche" });
      await overlay.getByLabel("Tipo di notifica").selectOption("finance");
      return overlay;
    };
    const reviewInbox = await inbox(review);
    const firstNotice = reviewInbox
      .locator(".event-notice")
      .filter({ hasText: "Da esaminare" });
    await firstNotice.getByRole("button", { name: "Segna come letta" }).click();
    const listedNotice = firstNotice.getByRole("button", {
      name: /Richiesta di rimborso.*Letta/,
    });
    await listedNotice.waitFor();
    assert.equal(
      await reviewInbox
        .getByText("Richiesta sintetica di laboratorio", { exact: true })
        .count(),
      0,
    );
    await checkAccessibility(review, "Dark finance notifications");
    await listedNotice.press("Enter");
    const decision = review.getByRole("dialog", {
      name: "Richiesta di rimborso",
    });
    if (withReceipts) {
      const downloadLink = decision.getByRole("link", { name: receiptName });
      const bytes = await approver.request.get(
        new URL(await downloadLink.getAttribute("href"), origin).href,
      );
      assert.equal(bytes.status(), 200);
      assert.deepEqual(await bytes.body(), receiptBytes);
      assert.equal(
        await decision.getByLabel(/Carica giustificativo/).count(),
        0,
      );
    }
    await decision
      .getByRole("button", { name: "Approva", exact: true })
      .press("Enter");
    const reason = decision.getByLabel("Motivazione");
    assert.equal(
      await reason.evaluate((element) => element === document.activeElement),
      true,
    );
    await reason.fill("Documentazione sintetica verificata");
    await checkAccessibility(review, "Dark expense decision");
    await owner.query(
      "UPDATE sessions SET authenticated_at=now()-interval '11 minutes' WHERE digest=$1",
      [digest],
    );
    const confirm = decision.getByRole("button", {
      name: "Conferma decisione",
    });
    await confirm.click();
    await decision
      .getByRole("button", { name: "Conferma accesso", exact: true })
      .click();
    await decision
      .getByText("Accesso confermato. Puoi inviare di nuovo la decisione.")
      .waitFor();
    assert.equal(
      await reason.inputValue(),
      "Documentazione sintetica verificata",
    );
    await confirm.click();
    await decision
      .getByText("Documentazione sintetica verificata", { exact: true })
      .waitFor();
    await decision
      .getByRole("button", { name: "Segna come rimborsata" })
      .click();
    await reason.fill("Rimborso sintetico registrato");
    await confirm.click();
    await decision
      .getByText("Rimborso sintetico registrato", { exact: true })
      .waitFor();
    await decision.getByLabel("Data del pagamento").fill("2026-11-19");
    await decision
      .getByLabel("Riferimento del pagamento")
      .fill("SYNTHETIC-BROWSER-TRANSFER");
    await checkAccessibility(review, "Dark reimbursement reconciliation");
    await decision
      .getByRole("button", { name: "Registra riconciliazione" })
      .click();
    await decision
      .getByText("SYNTHETIC-BROWSER-TRANSFER", { exact: true })
      .waitFor();
    await checkAccessibility(review, "Dark expense claim history");
    await decision.getByRole("button", { name: "Chiudi" }).click();
    const report = review.getByRole("region", { name: "Report rimborsi" });
    await report.getByRole("button", { name: "Apri report" }).click();
    await report
      .getByLabel("Data della spesa dal", { exact: true })
      .fill("2026-11-19");
    await report
      .getByLabel("Data della spesa al", { exact: true })
      .fill("2026-11-19");
    await report.getByRole("button", { name: "Applica periodo" }).click();
    const reimbursed = report.getByRole("row", {
      name: /EUR.*Rimborsata.*1.*12,30/,
    });
    await reimbursed.waitFor();
    const monthly = report.getByRole("region", {
      name: "Report mensile ed esportazione",
    });
    await monthly.getByLabel("Dal", { exact: true }).fill("2026-11-01");
    await monthly.getByLabel("Al", { exact: true }).fill("2026-11-30");
    await monthly
      .getByRole("button", { name: "Genera report mensile" })
      .click();
    await monthly
      .getByRole("row", { name: /2026-11.*EUR.*Rimborsata.*1.*12,30/ })
      .waitFor();
    const download = review.waitForEvent("download");
    await monthly.getByRole("button", { name: "Esporta XLSX" }).click();
    assert.equal((await download).suggestedFilename(), "rimborsi-mensili.xlsx");
    await checkAccessibility(review, "Dark delegated expense report");
    await review.setViewportSize({ width: 390, height: 844 });
    await report.scrollIntoViewIfNeeded();
    assert.equal(
      await review.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    await checkAccessibility(review, "Mobile delegated expense report");
    await form.setViewportSize(viewport);
    await form.reload();
    await form
      .getByRole("navigation", { name: "Navigazione principale" })
      .getByRole("button", { name: "Spese", exact: true })
      .press("Enter");
    const applicantInbox = await inbox(form);
    await applicantInbox
      .getByRole("button", {
        name: /Richiesta di rimborso.*Rimborso registrato/,
      })
      .click();
    await submission
      .getByText("Rimborso sintetico registrato", { exact: true })
      .waitFor();
    assert.equal(
      await submission
        .getByRole("button", { name: "Approva", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await form.getByRole("region", { name: "Report rimborsi" }).count(),
      0,
    );
    const reopen = submission.getByRole("button", {
      name: "Riapri con una nuova bozza",
    });
    assert.equal(await reopen.count(), 0);
    await submission.getByRole("button", { name: "Chiudi" }).click();

    await form
      .getByRole("navigation", { name: "Navigazione principale" })
      .getByRole("button", { name: "Progetti", exact: true })
      .press("Enter");
    await form
      .getByRole("button", { name: "Scheda di " + project.name })
      .press("Enter");
    const projectDetails = form.getByRole("dialog", {
      name: "Scheda progetto",
    });
    const claimTotals = projectDetails.locator(
      'dl[aria-label="Totali delle mie richieste per stato e valuta"]',
    );
    await claimTotals.getByText("Rimborsata · EUR").waitFor();
    await claimTotals.getByText("12,30", { exact: true }).waitFor();
    await form.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await projectDetails.evaluate(
        ({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth,
      ),
      true,
    );
    await checkAccessibility(form, "Mobile project reimbursement totals");
    await projectDetails
      .getByRole("button", { name: "Apri le spese del progetto" })
      .press("Enter");
    await form
      .getByRole("button", { name: /Richiesta sintetica di laboratorio/ })
      .waitFor();
    await form.setViewportSize(viewport);

    const returned = await applicant.request.post(path, {
      headers: { Origin: origin, "Idempotency-Key": randomUUID() },
      data: {
        spent_on: "2026-11-19",
        amount: "18.61",
        currency: "EUR",
        category: "Materiali",
        description: "Pratica sintetica da correggere",
        project_id: project.id,
      },
    });
    assert.equal(returned.status(), 201);
    const { id: returnedId } = await returned.json();
    const returnedPath = path + "/" + returnedId;
    if (withReceipts) {
      assert.equal(
        (
          await applicant.request.put(
            returnedPath + "/receipts/" + randomUUID(),
            {
              headers: { Origin: origin },
              data: {
                filename: receiptName,
                data: receiptBytes.toString("base64"),
              },
            },
          )
        ).status(),
        200,
      );
    }
    assert.equal(
      (
        await applicant.request.post(returnedPath + "/claim", {
          headers: { Origin: origin, "Idempotency-Key": randomUUID() },
          data: {
            revision: 1,
            approver_id: approverId,
            cost_center_code: "STUDIO",
          },
        })
      ).status(),
      201,
    );
    assert.equal(
      (
        await approver.request.put(returnedPath + "/claim", {
          headers: { Origin: origin, "Idempotency-Key": randomUUID() },
          data: {
            revision: 1,
            action: "reject",
            reason: "Correggere l’importo della prova",
          },
        })
      ).status(),
      200,
    );
    assert.equal(
      (
        await applicant.request.post(returnedPath + "/claim/reopen", {
          headers: { Origin: origin, "Idempotency-Key": randomUUID() },
          data: { revision: 2 },
        })
      ).status(),
      422,
    );
    await owner.query(
      "UPDATE finance_workflow_policies SET allow_reopen=true WHERE workspace_id=$1",
      [workspace],
    );
    const returnedInbox = await inbox(form);
    await returnedInbox
      .getByRole("button", { name: /Richiesta di rimborso.*Rifiutata/ })
      .press("Enter");
    await submission
      .getByText("Correggere l’importo della prova", { exact: true })
      .waitFor();
    await reopen.press("Enter");
    const createSuccessor = submission.getByRole("button", {
      name: "Crea bozza collegata",
    });
    assert.equal(
      await createSuccessor.evaluate(
        (element) => element === document.activeElement,
      ),
      true,
    );
    await form.setViewportSize({ width: 390, height: 844 });
    await checkAccessibility(form, "Mobile controlled expense reopening");
    assert.equal(
      await form.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    await createSuccessor.press("Enter");
    const successorEditor = form.getByRole("dialog", {
      name: "Modifica bozza",
    });
    const successorAmount = successorEditor.getByLabel("Importo");
    await successorAmount.waitFor();
    assert.equal(await successorAmount.inputValue(), "18,61");
    await successorAmount.fill("17,50");
    await successorEditor.getByRole("button", { name: "Salva bozza" }).click();
    await successorEditor.waitFor({ state: "hidden" });
    await form
      .getByRole("button", {
        name: /Pratica sintetica da correggere.*17,50 EUR/,
      })
      .waitFor();
    await form
      .getByRole("button", {
        name: /Pratica sintetica da correggere.*Rifiutata/,
      })
      .click();
    await submission
      .getByText("Correggere l’importo della prova", { exact: true })
      .waitFor();
    if (withReceipts)
      await submission.getByRole("link", { name: receiptName }).waitFor();
    await submission
      .getByRole("button", { name: "Apri la bozza collegata" })
      .click();
    await successorAmount.waitFor();
    assert.equal(await successorAmount.inputValue(), "17,5");
    await successorEditor.getByRole("button", { name: "Chiudi" }).click();
    const personal = form.getByRole("region", { name: "Le mie spese" });
    await personal
      .getByRole("searchbox", { name: "Categoria o descrizione" })
      .fill("Pratica sintetica da correggere");
    await personal.getByLabel("Stato della spesa").selectOption("rejected");
    await personal.getByRole("button", { name: "Applica filtri" }).click();
    await personal
      .locator('dl[aria-label="Totali per valuta"]')
      .getByText("18,61", { exact: true })
      .waitFor();
    assert.equal(
      await personal
        .getByRole("button", {
          name: /Pratica sintetica da correggere.*17,50 EUR/,
        })
        .count(),
      0,
    );
    const stagedDescription = "Rimborso sintetico a due livelli";
    const staged = await applicant.request.post(path, {
      headers: { Origin: origin, "Idempotency-Key": randomUUID() },
      data: {
        spent_on: "2026-11-19",
        amount: "80",
        currency: "EUR",
        category: "Materiali",
        description: stagedDescription,
      },
    });
    assert.equal(staged.status(), 201);
    const stagedPath = path + "/" + (await staged.json()).id;
    if (withReceipts) {
      assert.equal(
        (
          await applicant.request.put(
            stagedPath + "/receipts/" + randomUUID(),
            {
              headers: { Origin: origin },
              data: {
                filename: receiptName,
                data: receiptBytes.toString("base64"),
              },
            },
          )
        ).status(),
        200,
      );
    }
    assert.equal(
      (
        await applicant.request.post(stagedPath + "/claim", {
          headers: { Origin: origin, "Idempotency-Key": randomUUID() },
          data: {
            revision: 1,
            approver_id: approverId,
            cost_center_code: "STUDIO",
          },
        })
      ).status(),
      201,
    );
    const initialReview = await openExpenses(approver);
    const stagedButton = (page) =>
      page
        .getByRole("region", { name: "Richieste assegnate" })
        .getByRole("button", { name: new RegExp(stagedDescription) });
    await stagedButton(initialReview).click();
    async function approveStage(page, stage) {
      const panel = page.getByRole("dialog", { name: "Richiesta di rimborso" });
      await panel
        .getByText("Livello di approvazione " + stage + " di 2", {
          exact: true,
        })
        .waitFor();
      await panel.getByRole("button", { name: "Approva", exact: true }).click();
      await panel
        .getByLabel("Motivazione")
        .fill("Verifica sintetica del livello " + stage);
      await panel.getByRole("button", { name: "Conferma decisione" }).click();
      return panel;
    }
    const advanced = await approveStage(initialReview, 1);
    await advanced.waitFor({ state: "hidden" });
    await stagedButton(initialReview).waitFor({ state: "hidden" });
    const finalReview = await openExpenses(secondApprover);
    await stagedButton(finalReview).click();
    const approved = await approveStage(finalReview, 2);
    await approved
      .getByText("Richiesta aggiornata.", { exact: true })
      .waitFor();
    await approved
      .getByText("Primo livello approvato", { exact: true })
      .waitFor();
  } finally {
    await Promise.all([
      owner.end(),
      applicant.close(),
      approver.close(),
      secondApprover.close(),
    ]);
  }
}
