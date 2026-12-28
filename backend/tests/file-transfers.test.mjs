import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { readZip, writeZip, zipContent } from "../dist/zip-archive.js";
import { startService } from "./helpers/local-service.mjs";

test("FILE-01 · archives come back as they were packed", () => {
  const files = [
    { path: "Contratti/è àncora.txt", bytes: Buffer.from("a".repeat(5000)) },
    { path: "b.png", bytes: Buffer.from([1, 2, 3]) },
  ];
  const packed = writeZip(files);
  const entries = readZip(packed);
  assert.deepEqual(
    entries.map(({ name, method, size }) => [name, method, size]),
    [
      ["Contratti/è àncora.txt", 8, 5000],
      ["b.png", 0, 3],
    ],
  );
  entries.forEach((entry, at) =>
    assert.equal(crc32(zipContent(packed, entry)), crc32(files[at].bytes)),
  );
  assert.equal(readZip(packed.subarray(0, -30)), null);
  assert.equal(
    readZip(writeZip([{ path: "../x", bytes: files[1].bytes }])),
    null,
  );
});

test("FILE-01/02/04, NOTE-03 and AC-03 · files are packed, unpacked and sent to a person who accepts them", async (t) => {
  const { owner, api, person, workspace, objects } = await startService(
    t,
    "transfers",
    25950,
  );
  const w = await workspace(["notes", "storage"]);
  const [anna, bruno, carla] = await Promise.all(
    ["Anna", "Bruno", "Carla"].map((name) => person(w, name)),
  );
  const elsewhere = await workspace(["notes", "storage"]);
  const stranger = await person(elsewhere, "Dario");
  const base = `workspaces/${w}/`;
  const ok = async (...call) => {
    const answer = await api(...call);
    assert.ok(
      answer.status < 300,
      `${call[1]} ${call[2]}: ${answer.status} ${JSON.stringify(answer.body)}`,
    );
    return answer.body;
  };
  const status = async (...call) => (await api(...call)).status;
  const folder = async (actor, name, fields = {}) => {
    const id = randomUUID();
    await ok(actor, "PUT", `${base}storage/folders/${id}`, {
      name,
      scope: "personal",
      access_mode: "read",
      revision: 0,
      ...fields,
    });
    return id;
  };
  const upload = async (actor, folderId, filename, content) => {
    const id = randomUUID();
    await ok(actor, "PUT", `${base}storage/folders/${folderId}/files/${id}`, {
      filename,
      data: Buffer.from(content).toString("base64"),
    });
    return id;
  };
  const desk = (actor) => ok(actor, "GET", base + "desk");
  const download = async (actor, folderId, id) =>
    ok(actor, "GET", `${base}storage/folders/${folderId}/files/${id}`);

  const ground = await folder(anna, "Desk", { desk: true });
  const contracts = await folder(anna, "Contracts");
  const inside = await folder(anna, "2027", { parent_id: contracts });
  const offer = await upload(anna, ground, "offer.txt", "Synthetic offer");
  const twin = await upload(anna, contracts, "offer.txt", "Another offer");
  await upload(anna, inside, "plan.csv", "a,b\n1,2\n");
  // The space decides, not the size that one file had in the past.
  await upload(anna, contracts, "large.txt", "x".repeat(3 * 1048576));
  const { id: note } = await ok(anna, "POST", base + "notes", {
    title: "Minutes / May",
    content: "Synthetic minutes",
  });

  // An archive keeps the folders and gives every name once.
  const archive = randomUUID();
  const packing = {
    id: archive,
    folder_id: ground,
    filename: "Everything.zip",
    files: [offer, twin],
    folders: [contracts],
    notes: [note],
  };
  assert.equal(
    await status(bruno, "POST", base + "storage/archives", packing),
    404,
  );
  assert.equal(
    await status(anna, "POST", base + "storage/archives", {
      ...packing,
      filename: "Everything.txt",
    }),
    400,
  );
  await ok(anna, "POST", base + "storage/archives", packing);
  const listed = await ok(
    anna,
    "GET",
    `${base}storage/folders/${ground}/files/${archive}/contents`,
  );
  assert.deepEqual(
    listed.items.map(({ name }) => name),
    [
      "Contracts/2027/plan.csv",
      "Contracts/large.txt",
      "Minutes May.md",
      "offer 2.txt",
      "offer.txt",
    ],
  );

  // Unpacking applies the checks of an upload and says what it left out.
  const mixed = await upload(
    anna,
    ground,
    "Mixed.zip",
    writeZip([
      { path: "Site/a/notes.txt", bytes: Buffer.from("one") },
      { path: "Site/b.txt", bytes: Buffer.from("two") },
      { path: "Site/run.exe", bytes: Buffer.from("MZ") },
      { path: "Site/wrong.pdf", bytes: Buffer.from("no") },
      { path: "__MACOSX/Site/._b.txt", bytes: Buffer.from("mac") },
    ]),
  );
  const unpacked = await ok(
    anna,
    "POST",
    `${base}storage/folders/${ground}/files/${mixed}/unpack`,
  );
  assert.equal(unpacked.count, 2);
  assert.deepEqual(unpacked.left, ["Site/run.exe", "Site/wrong.pdf"]);
  let seen = await desk(anna);
  const root = seen.folders.find(({ id }) => id === unpacked.folder_id);
  assert.deepEqual([root.name, root.parent_id], ["Mixed", null]);
  const site = seen.folders.find(({ parent_id }) => parent_id === root.id);
  assert.equal(site.name, "Site");
  assert.ok(
    seen.files.some(
      ({ folder_id, filename }) =>
        folder_id === site.id && filename === "b.txt",
    ),
  );
  assert.equal(
    await status(
      anna,
      "PUT",
      `${base}storage/folders/${ground}/files/${randomUUID()}`,
      { filename: "fake.zip", data: Buffer.from("PK no").toString("base64") },
    ),
    400,
  );

  // Only people of the workspace can receive something.
  const transfers = base + "storage/transfers";
  assert.deepEqual(
    (await ok(anna, "GET", transfers + "/recipients")).items.map(
      ({ name }) => name,
    ),
    ["Bruno", "Carla"],
  );
  assert.equal(await status(stranger, "GET", transfers), 403);
  const send = (fields, id = randomUUID()) => ({
    id,
    recipient_id: bruno.id,
    message: "Please check",
    files: [offer],
    ...fields,
  });
  for (const [fields, expected] of [
    [{ recipient_id: stranger.id }, 404],
    [{ recipient_id: anna.id }, 404],
    [{ files: [randomUUID()] }, 404],
    [{ files: [] }, 400],
    [{ folders: [contracts] }, 400],
    [{ message: "x".repeat(501) }, 400],
  ])
    assert.equal(
      await status(anna, "POST", transfers, send(fields)),
      expected,
      JSON.stringify(fields),
    );
  assert.equal(await status(carla, "POST", transfers, send({})), 404);

  // The recipient sees names, not files, until the answer.
  const single = send({});
  await ok(anna, "POST", transfers, single);
  await ok(anna, "POST", transfers, single);
  assert.equal(
    await status(carla, "POST", transfers, { ...single, files: [offer] }),
    404,
  );
  let [received] = (await ok(bruno, "GET", transfers)).items;
  assert.deepEqual(
    [received.own, received.person.name, received.message, received.status],
    [false, "Anna", "Please check", "sent"],
  );
  assert.deepEqual(received.items, [{ name: "offer.txt", size: 15 }]);
  assert.equal((await ok(carla, "GET", transfers)).items.length, 0);
  assert.equal((await desk(bruno)).files.length, 0);
  assert.equal(
    (await desk(anna)).folders.some(({ name }) => name === "Transfer"),
    false,
    "Files on their way are in no folder of the sender.",
  );
  const {
    rows: [{ folder_id: transit }],
  } = await owner.query("SELECT folder_id FROM file_transfers WHERE id=$1", [
    single.id,
  ]);
  for (const actor of [anna, bruno])
    assert.equal(
      await status(actor, "GET", `${base}storage/folders/${transit}/files`),
      404,
    );
  assert.equal(
    (await ok(bruno, "GET", base + "attention")).transfers.items[0].sender,
    "Anna",
  );
  assert.deepEqual((await ok(bruno, "GET", base + "signals")).transfers, {
    received: 1,
    sent: 0,
  });
  const bell = (actor) =>
    ok(actor, "GET", "me/notifications/bell?workspace=" + w);
  let notices = await bell(bruno);
  assert.equal(notices.unread, 1);
  assert.deepEqual(
    [notices.items[0].kind, notices.items[0].title],
    ["transfer_received", "Anna"],
  );

  const accept = { name: "From Anna" };
  assert.equal(
    await status(carla, "POST", `${transfers}/${single.id}/accept`, accept),
    404,
  );
  assert.equal(
    await status(anna, "POST", `${transfers}/${single.id}/accept`, accept),
    404,
  );
  const landed = await ok(
    bruno,
    "POST",
    `${transfers}/${single.id}/accept`,
    accept,
  );
  await ok(bruno, "POST", `${transfers}/${single.id}/accept`, accept);
  seen = await desk(bruno);
  assert.equal(seen.files.length, 1);
  assert.equal(seen.files[0].folder_id, landed.folder_id);
  assert.equal(
    String(await download(bruno, landed.folder_id, seen.files[0].id)),
    "Synthetic offer",
  );
  // The copy is his own, and the original stays where it was.
  await ok(
    bruno,
    "DELETE",
    `${base}storage/folders/${landed.folder_id}/files/${seen.files[0].id}`,
  );
  assert.equal(String(await download(anna, ground, offer)), "Synthetic offer");
  assert.equal((await bell(bruno)).unread, 0);
  notices = await bell(anna);
  assert.equal(notices.items[0].kind, "transfer_accepted");
  assert.equal(notices.unread, 1);
  assert.equal(
    await status(anna, "PUT", "me/notifications/read?workspace=" + w),
    204,
  );
  assert.equal((await bell(anna)).unread, 0);
  assert.equal(
    await status(anna, "PUT", "me/notifications/read?workspace=" + elsewhere),
    403,
  );
  assert.equal(
    await status(
      carla,
      "PUT",
      `me/notifications/transfers/${single.id}/read?workspace=${w}`,
    ),
    404,
  );

  // Several files arrive in one folder, and the search finds their words.
  const several = send({ files: [offer, twin], notes: [note] });
  await ok(anna, "POST", transfers, several);
  const package_ = await ok(
    bruno,
    "POST",
    `${transfers}/${several.id}/accept`,
    accept,
  );
  seen = await desk(bruno);
  assert.equal(
    seen.folders.find(({ id }) => id === package_.folder_id).name,
    "From Anna",
  );
  assert.deepEqual(
    seen.files
      .filter(({ folder_id }) => folder_id === package_.folder_id)
      .map(({ filename }) => filename)
      .sort(),
    ["Minutes May.md", "offer 2.txt", "offer.txt"],
  );
  assert.equal(
    (
      await owner.query(
        "SELECT count(*)::int AS found FROM note_attachments WHERE folder_id=$1 AND search_document @@ to_tsquery('simple','minutes')",
        [package_.folder_id],
      )
    ).rows[0].found,
    1,
  );

  // Declined or taken back, the copies wait for the retention to remove them.
  for (const [actor, outcome, visible] of [
    [bruno, "declined", 1],
    [anna, "withdrawn", 0],
  ]) {
    const sent = send({ folders: [contracts], archive: "Contracts.zip" });
    await ok(anna, "POST", transfers, sent);
    assert.equal(
      await status(carla, "POST", `${transfers}/${sent.id}/stop`),
      404,
    );
    assert.equal(
      await status(actor, "POST", `${transfers}/${sent.id}/stop`),
      204,
    );
    assert.equal(
      await status(actor, "POST", `${transfers}/${sent.id}/stop`),
      204,
    );
    const { items } = await ok(anna, "GET", transfers);
    assert.equal(items.find(({ id }) => id === sent.id).status, outcome);
    assert.equal(
      (await ok(bruno, "GET", transfers)).items.filter(
        ({ id }) => id === sent.id,
      ).length,
      visible,
    );
    assert.equal(
      await status(bruno, "POST", `${transfers}/${sent.id}/accept`, accept),
      outcome === "declined" ? 409 : 404,
    );
    const {
      rows: [{ kept }],
    } = await owner.query(
      `SELECT bool_and(a.trashed_at IS NOT NULL) AS kept FROM note_attachments a
       JOIN file_transfers t ON (t.workspace_id,t.folder_id)=(a.workspace_id,a.folder_id) WHERE t.id=$1`,
      [sent.id],
    );
    assert.equal(kept, true);
  }

  // Restricted files stay where they are, and paused contacts get nothing.
  const secret = await folder(anna, "Secret", { classification: "restricted" });
  const hidden = await upload(anna, secret, "secret.txt", "Synthetic");
  assert.equal(
    await status(anna, "POST", transfers, send({ files: [hidden] })),
    403,
  );
  assert.equal(
    await status(anna, "POST", base + "storage/archives", {
      id: randomUUID(),
      folder_id: ground,
      filename: "Secret.zip",
      files: [hidden],
    }),
    403,
  );
  const { id: secretNote } = await ok(anna, "POST", base + "notes", {
    title: "Salaries",
    content: "Synthetic",
  });
  await ok(anna, "PUT", `${base}desk/notes/${secretNote}`, {
    folder_id: secret,
  });
  assert.equal(
    await status(anna, "POST", transfers, send({ notes: [secretNote] })),
    403,
  );
  await owner.query("INSERT INTO chat_contact_blocks VALUES($1,$2,$3,1,true)", [
    w,
    carla.id,
    anna.id,
  ]);
  assert.equal(
    await status(anna, "POST", transfers, send({ recipient_id: carla.id })),
    404,
  );

  // A full workspace refuses before anything is stored.
  const stored = objects.size;
  await owner.query(
    "UPDATE workspace_storage_policies SET quota_bytes=1000 WHERE workspace_id=$1",
    [w],
  );
  assert.equal(await status(anna, "POST", transfers, send({})), 413);
  assert.equal(
    await status(
      anna,
      "POST",
      `${base}storage/folders/${ground}/files/${mixed}/unpack`,
    ),
    413,
  );
  assert.equal(objects.size, stored);
});
