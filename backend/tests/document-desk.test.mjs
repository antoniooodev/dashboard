import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { startService } from "./helpers/local-service.mjs";

test("FILE-02/04/05/06, NOTE-03 and AC-03 · the desk nests folders, moves files and notes, and empties into a trash", async (t) => {
  const { owner, api, person, workspace, objects } = await startService(
    t,
    "desk",
    25910,
  );
  const w = await workspace(["notes", "storage", "projects"]);
  const anna = await person(w, "Anna");
  const bruno = await person(w, "Bruno");
  const other = await person(await workspace(["notes", "storage"]), "Carla");
  const base = `workspaces/${w}/`;
  const ok = async (...call) => {
    const answer = await api(...call);
    assert.ok(
      answer.status < 300,
      `${call[1]} ${call[2]}: ${answer.status} ${JSON.stringify(answer.body)}`,
    );
    return answer.body;
  };
  const folder = async (actor, name, fields = {}, id = randomUUID()) => {
    await ok(actor, "PUT", `${base}storage/folders/${id}`, {
      name,
      scope: "personal",
      access_mode: "read",
      revision: 0,
      ...fields,
    });
    return id;
  };
  const text = (value) => Buffer.from(value).toString("base64");
  const upload = async (actor, folderId, filename, content) => {
    const id = randomUUID();
    await ok(actor, "PUT", `${base}storage/folders/${folderId}/files/${id}`, {
      filename,
      data: text(content),
    });
    return id;
  };
  const desk = (actor) => ok(actor, "GET", base + "desk");
  const names = (items) => items.map((item) => item.name ?? item.filename);

  // The desk itself is one personal folder, and nobody else sees it.
  const ground = await folder(anna, "Desk", { desk: true });
  assert.equal(
    (
      await api(anna, "PUT", `${base}storage/folders/${randomUUID()}`, {
        name: "Second desk",
        scope: "personal",
        access_mode: "read",
        revision: 0,
        desk: true,
      })
    ).status,
    409,
    "A person has one desk.",
  );
  const shared = await folder(anna, "Contracts", {
    scope: "workspace",
    access_mode: "edit",
    classification: "confidential",
  });
  const inside = await folder(bruno, "2027", { parent_id: shared });
  let seen = await desk(bruno);
  assert.deepEqual(names(seen.folders), ["2027", "Contracts"]);
  assert.deepEqual(
    seen.folders.map(({ parent_id, scope, classification }) => [
      parent_id,
      scope,
      classification,
    ]),
    [
      [shared, "workspace", "confidential"],
      [null, "workspace", "confidential"],
    ],
    "A folder takes the readers of the folder around it.",
  );
  assert.equal((await api(other, "GET", base + "desk")).status, 403);

  // Whoever shares the outer folder decides for all of them.
  await ok(anna, "PUT", `${base}storage/folders/${shared}`, {
    name: "Contracts",
    scope: "workspace",
    access_mode: "read",
    revision: 1,
    classification: "confidential",
  });
  assert.equal(
    (await desk(anna)).folders.find(({ id }) => id === inside).access_mode,
    "read",
  );
  assert.equal(
    (
      await api(bruno, "PUT", `${base}storage/folders/${randomUUID()}`, {
        name: "No longer",
        scope: "personal",
        access_mode: "read",
        revision: 0,
        parent_id: shared,
      })
    ).status,
    403,
  );
  await ok(anna, "PUT", `${base}storage/folders/${shared}`, {
    name: "Contracts",
    scope: "workspace",
    access_mode: "edit",
    revision: 2,
    classification: "confidential",
  });
  assert.equal(
    (
      await api(anna, "PUT", `${base}storage/folders/${shared}`, {
        name: "Contracts",
        scope: "workspace",
        access_mode: "edit",
        revision: 3,
        classification: "confidential",
        parent_id: inside,
      })
    ).status,
    422,
    "A folder cannot go inside itself.",
  );

  // Files keep their content and their versions when they move.
  const file = await upload(anna, ground, "offer.txt", "first");
  await ok(
    anna,
    "PATCH",
    `${base}storage/folders/${ground}/files/${file}/content`,
    {
      filename: "offer.txt",
      data: text("second"),
      revision: 1,
      upload_id: randomUUID(),
    },
  );
  assert.equal(
    (
      await api(
        bruno,
        "PATCH",
        `${base}storage/folders/${ground}/files/${file}/place`,
        { folder_id: inside },
      )
    ).status,
    404,
  );
  await ok(
    anna,
    "PATCH",
    `${base}storage/folders/${ground}/files/${file}/place`,
    { folder_id: inside, filename: "offer 2027.txt" },
  );
  const moved = `${base}storage/folders/${inside}/files/${file}`;
  assert.equal(String(await ok(bruno, "GET", moved)), "second");
  const { items } = await ok(bruno, "GET", moved + "/versions");
  assert.equal(
    String(await ok(bruno, "GET", `${moved}/versions/${items[0].id}`)),
    "first",
  );
  await ok(bruno, "PATCH", moved + "/content", {
    filename: "offer 2027.txt",
    data: text("third"),
    revision: 2,
    upload_id: randomUUID(),
  });
  assert.equal(String(await ok(anna, "GET", moved)), "third");
  const { items: later } = await ok(anna, "GET", moved + "/versions");
  const versions = [];
  for (const { id } of later)
    versions.push(String(await ok(anna, "GET", `${moved}/versions/${id}`)));
  assert.deepEqual(versions, ["second", "first"]);
  assert.equal(objects.size, 3);
  assert.equal(
    (await api(anna, "PATCH", moved + "/place", { filename: "offer.pdf" }))
      .status,
    400,
    "A new name keeps the type.",
  );

  // Notes lie in folders without changing who reads them.
  const note = async (actor, title) =>
    (await ok(actor, "POST", base + "notes", { title, content: "Text" })).id;
  const mine = await note(anna, "Draft");
  const his = await note(bruno, "Private to Bruno");
  await ok(anna, "PUT", `${base}desk/notes/${mine}`, { folder_id: inside });
  await ok(bruno, "PUT", `${base}desk/notes/${his}`, { folder_id: inside });
  assert.equal(
    (
      await api(bruno, "PUT", `${base}desk/notes/${mine}`, {
        folder_id: shared,
      })
    ).status,
    404,
  );
  seen = await desk(anna);
  assert.deepEqual(
    seen.notes.map(({ id, folder_id }) => [id, folder_id]),
    [[mine, inside]],
  );

  // Positions are personal.
  await ok(anna, "PUT", `${base}desk/positions/${shared}`, {
    positions: { [inside]: [3, 1] },
  });
  assert.deepEqual((await desk(anna)).positions, {
    [shared]: { [inside]: [3, 1] },
  });
  assert.deepEqual((await desk(bruno)).positions, {});
  assert.equal(
    (
      await api(anna, "PUT", `${base}desk/positions/${shared}`, {
        positions: { [inside]: [-1, 1] },
      })
    ).status,
    400,
  );

  // The owner of the outer folder deletes everything in it, and brings it back.
  const early = await upload(bruno, inside, "gone before.txt", "x");
  await ok(bruno, "DELETE", `${base}storage/folders/${inside}/files/${early}`);
  assert.equal(
    (await api(bruno, "DELETE", `${base}storage/folders/${shared}`)).status,
    403,
  );
  await ok(anna, "DELETE", `${base}storage/folders/${shared}`);
  seen = await desk(anna);
  assert.deepEqual(
    [names(seen.folders), seen.files, seen.notes],
    [["Desk"], [], []],
  );
  assert.equal((await api(anna, "GET", moved)).status, 404);
  assert.deepEqual(
    (await desk(bruno)).notes.map(({ id, folder_id }) => [id, folder_id]),
    [[his, null]],
    "A note of somebody else goes back to their desk.",
  );
  assert.deepEqual(await ok(bruno, "GET", base + "storage/folder-trash"), []);
  const [trashed, ...none] = await ok(
    anna,
    "GET",
    base + "storage/folder-trash",
  );
  assert.deepEqual(
    [trashed.name, trashed.files, trashed.notes, none.length],
    ["Contracts", 1, 1, 0],
  );
  await ok(anna, "POST", `${base}storage/folders/${shared}/restore`);
  seen = await desk(anna);
  assert.deepEqual(names(seen.folders), ["2027", "Contracts", "Desk"]);
  assert.deepEqual(names(seen.files), ["offer 2027.txt"]);
  assert.deepEqual(
    seen.notes.map(({ id, folder_id }) => [id, folder_id]),
    [[mine, inside]],
  );
  assert.equal(String(await ok(bruno, "GET", moved)), "third");
  assert.equal(
    (await api(anna, "DELETE", `${base}storage/folders/${ground}`)).status,
    403,
    "The desk stays.",
  );

  // Moving into a restricted folder takes the text out of the search.
  const hidden = await folder(anna, "Payroll", {
    classification: "restricted",
  });
  await ok(anna, "PATCH", moved + "/place", { folder_id: hidden });
  const { rows } = await owner.query(
    "SELECT search_document IS NULL AS clear FROM note_attachments WHERE id=$1",
    [file],
  );
  assert.equal(rows[0].clear, true);
  assert.equal((await api(bruno, "GET", moved)).status, 404);

  // Who may edit a restricted folder still cannot take its files elsewhere.
  const vetted = await folder(anna, "Vetted", {
    scope: "workspace",
    access_mode: "edit",
    classification: "restricted",
  });
  const kept = `${base}storage/folders/${hidden}/files/${file}/place`;
  await ok(anna, "PATCH", kept, { folder_id: vetted });
  const own = await folder(bruno, "Mine");
  const out = `${base}storage/folders/${vetted}/files/${file}/place`;
  assert.equal(
    (await api(bruno, "PATCH", out, { folder_id: own })).status,
    403,
  );
  await ok(bruno, "PATCH", out, { filename: "renamed.txt" });
  await ok(anna, "PATCH", out, { folder_id: ground });
});

test("FIN-01 · the lines of an expense add up to its amount and stay with their author", async (t) => {
  const { api, person, workspace } = await startService(t, "lines", 25920);
  const w = await workspace(["finance"]);
  const anna = await person(w, "Anna");
  const bruno = await person(w, "Bruno");
  const path = `workspaces/${w}/finance/expenses`;
  const lines = [
    {
      kind: "item",
      description: "Paper",
      category: "Stationery",
      code: "A4",
      quantity: "10",
      unit_price: "4.5",
      tax_rate: "22",
      amount: "45.00",
    },
    {
      kind: "discount",
      description: "Discount",
      category: "Stationery",
      amount: "-5",
    },
    { kind: "tax", description: "VAT 22%", category: "Taxes", amount: "8.80" },
  ];
  const expense = (amount, key = randomUUID(), more = lines) =>
    api(
      anna,
      "POST",
      path,
      {
        spent_on: "2026-12-27",
        amount,
        currency: "EUR",
        category: "Stationery",
        description: "Order 118",
        lines: more,
      },
      { "Idempotency-Key": key },
    );
  assert.equal((await expense("50")).status, 422);
  assert.equal(
    (await expense("48.8", randomUUID(), [{ ...lines[0], quantity: "-1" }]))
      .status,
    400,
  );
  const key = randomUUID();
  const { body: saved, status } = await expense("48.8", key);
  assert.equal(status, 201);
  assert.equal((await expense("48.8", key)).body.id, saved.id);
  const { body: read } = await api(anna, "GET", `${path}/${saved.id}/lines`);
  assert.deepEqual(
    read.map(({ kind, quantity, amount }) => [kind, quantity, amount]),
    [
      ["item", "10", "45"],
      ["discount", null, "-5"],
      ["tax", null, "8.8"],
    ],
  );
  assert.deepEqual(
    (await api(bruno, "GET", `${path}/${saved.id}/lines`)).body,
    [],
  );
});
