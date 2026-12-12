import assert from "node:assert/strict";

export async function verifyNoteCollaboration(
  context,
  peerContext,
  origin,
  workspace,
  checkAccessibility,
) {
  const headers = { Origin: origin };
  const peerProfile = await (
    await peerContext.request.get(origin + "/api/v1/me")
  ).json();
  const endpoint = origin + "/api/v1/workspaces/" + workspace + "/notes";
  const paragraphs = [
    "First synthetic paragraph",
    "Second synthetic paragraph",
  ];
  const created = await context.request.post(endpoint, {
    headers,
    data: {
      title: "Synthetic collaborative page",
      blocks: {
        type: "doc",
        content: paragraphs.map((text) => ({
          type: "paragraph",
          content: [{ type: "text", text }],
        })),
      },
    },
  });
  assert.equal(created.status(), 201);
  const { id } = await created.json();
  const pageUrl =
    origin + "/?" + new URLSearchParams({ w: workspace, note: id });
  const pagePath = endpoint + "/" + id;
  assert.equal(
    (
      await context.request.post(origin + "/api/v1/auth/local/confirm", {
        headers,
      })
    ).status(),
    204,
  );
  const ownerPage = await context.newPage();
  const readerPage = await peerContext.newPage();
  try {
    await ownerPage.goto(pageUrl);
    const ownerDialog = ownerPage.getByRole("dialog", {
      name: "Pagina personale",
    });
    await ownerDialog.getByRole("button", { name: "Condividi pagina" }).click();
    await ownerDialog.getByLabel("Visibilità pagina").selectOption("named");
    await ownerDialog
      .getByLabel("Persone autorizzate")
      .selectOption(peerProfile.account_id);
    await ownerDialog
      .getByLabel("Persone che possono modificare")
      .selectOption(peerProfile.account_id);
    await ownerDialog.getByRole("button", { name: "Salva permessi" }).click();
    await ownerDialog.getByText("Permessi salvati.", { exact: true }).waitFor();
    await readerPage.setViewportSize({ width: 390, height: 844 });
    await readerPage.goto(pageUrl);
    const readerDialog = readerPage.getByRole("dialog", {
      name: "Pagina condivisa",
    });
    await Promise.all(
      [ownerDialog, readerDialog].map((dialog) =>
        dialog.getByRole("button", { name: "Modifica insieme" }).click(),
      ),
    );
    const ownerEditor = ownerDialog.getByRole("textbox", {
      name: "Contenuto a blocchi",
    });
    const readerEditor = readerDialog.getByRole("textbox", {
      name: "Contenuto a blocchi",
    });
    await ownerEditor.waitFor();
    await readerEditor.waitFor();
    await checkAccessibility(readerPage, "Mobile collaborative note editor");

    async function editTogether(
      ownerBlock,
      readerBlock,
      ownerText,
      readerText,
    ) {
      const url = pagePath + "/collaboration";
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      let writes = 0;
      const handler = async (route) => {
        if (route.request().method() === "PUT" && ++writes <= 2) {
          if (writes === 2) release();
          await gate;
        }
        await route.continue();
      };
      await Promise.all([
        ownerPage.route(url, handler),
        readerPage.route(url, handler),
      ]);
      async function append(page, editor, block, text) {
        const paragraph = editor.locator("p").nth(block);
        await paragraph.click();
        await paragraph.evaluate((p) =>
          window.getSelection().collapse(p, p.childNodes.length),
        );
        await page.keyboard.insertText(text);
      }
      try {
        const writes = Promise.all(
          [ownerPage, readerPage].map((page) =>
            page.waitForResponse(
              (response) =>
                response.url() === url && response.request().method() === "PUT",
            ),
          ),
        );
        await Promise.all([
          append(ownerPage, ownerEditor, ownerBlock, ownerText),
          append(readerPage, readerEditor, readerBlock, readerText),
        ]);
        assert.deepEqual(
          (await writes).map((response) => response.status()).sort(),
          [200, 409],
        );
      } finally {
        release();
        await Promise.all([
          ownerPage.unroute(url, handler),
          readerPage.unroute(url, handler),
        ]);
      }
    }

    await editTogether(0, 1, " · owner", " · collaborator");
    for (const editor of [ownerEditor, readerEditor]) {
      await editor.getByText(/First synthetic paragraph · owner/).waitFor();
      await editor
        .getByText(/Second synthetic paragraph · collaborator/)
        .waitFor();
    }
    await Promise.all(
      [ownerDialog, readerDialog].map((dialog) =>
        dialog.getByText(/Sincronizzata · versione 3/).waitFor(),
      ),
    );

    await editTogether(0, 0, " owner overlap", " reader overlap");
    const conflict = await Promise.race(
      [ownerDialog, readerDialog].map(async (dialog) => {
        await dialog
          .getByText(
            "Le modifiche si sovrappongono. La bozza è ancora aperta.",
            { exact: true },
          )
          .waitFor();
        return dialog;
      }),
    );
    await conflict
      .getByRole("button", { name: "Scarta bozza e carica versione corrente" })
      .click();
    await conflict.getByText(/Sincronizzata · versione 4/).waitFor();

    const sharing = pagePath + "/sharing";
    const { access } = await (await context.request.get(sharing)).json();
    const revoked = await context.request.put(sharing, {
      headers,
      data: { ...access, editors: [] },
    });
    assert.equal(revoked.status(), 200);
    await readerDialog
      .getByText("L’editor condiviso non è più disponibile.", { exact: true })
      .waitFor();
    await readerEditor.waitFor({ state: "hidden" });
    await readerDialog
      .getByRole("button", { name: "Torna alla pagina" })
      .click();
    const readOnly = readerDialog.getByRole("textbox", {
      name: "Contenuto a blocchi",
    });
    await readOnly.waitFor();
    assert.equal(await readOnly.getAttribute("aria-readonly"), "true");
  } finally {
    await Promise.all([ownerPage.close(), readerPage.close()]);
  }
}
