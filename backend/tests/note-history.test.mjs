import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { startLocalDatabase } from "../scripts/local-database.mjs";

test("NOTE-04 · the owner pages private revisions and recovers an older document with the current version", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "forma-note-history-"));
  const origin = "http://127.0.0.1:25832";
  let cluster, child, owner;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    await owner?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, 25831);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const ownerUrl = new URL(cluster.url);
  ownerUrl.username = "local_owner";
  ownerUrl.password = keys.admin;
  owner = new pg.Client({ connectionString: ownerUrl.href });
  await owner.connect();
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      DASHBOARD_LOCAL: "1",
      NODE_ENV: "test",
      API_PORT: "25832",
      PUBLIC_ORIGIN: origin,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  function api(path, { cookie, method = "GET", body, key } = {}) {
    return fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(cookie && { Cookie: cookie }),
        ...(key && { "Idempotency-Key": key }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function json(response, status = 200) {
    const result = await response;
    assert.equal(result.status, status);
    return result.json();
  }
  async function signIn() {
    const response = await api("auth/local", { method: "POST" });
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie").split(";")[0];
    const digest = createHash("sha256")
      .update(cookie.split("=")[1])
      .digest("hex");
    const {
      rows: [{ user_id: id }],
    } = await owner.query("SELECT user_id FROM sessions WHERE digest=$1", [
      digest,
    ]);
    const { workspaces } = await json(api("me", { cookie }));
    return { id, cookie, workspaces };
  }

  for (let attempt = 0; attempt < 100; attempt++) {
    if (
      await api("auth/mode").then(
        (response) => response.ok,
        () => false,
      )
    )
      break;
    await wait(100);
  }
  const alice = await signIn();
  const bob = await signIn();
  const workspace = alice.workspaces.find(
    ({ name }) => name === "Studio Atlas",
  ).id;
  const otherWorkspace = alice.workspaces.find(
    ({ name }) => name === "Laboratorio",
  ).id;
  await owner.query(
    "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspace, bob.id],
  );

  const notes = "workspaces/" + workspace + "/notes";
  const blocks = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Original body" }] },
    ],
  };
  const original = { title: "Original", blocks, tags: ["first"] };
  const note = await json(
    api(notes, { ...alice, method: "POST", key: randomUUID(), body: original }),
    201,
  );
  const path = notes + "/" + note.id;
  const history = path + "/history";
  const update = (version, content, fields = {}) =>
    api(path, {
      ...alice,
      method: "PUT",
      body: {
        version,
        title: "Draft",
        content,
        blocks: null,
        archived: false,
        ...fields,
      },
    });
  const versions = (data) => data.items.map((revision) => revision.version);
  const descending = (start, count) =>
    Array.from({ length: count }, (_, index) => start - index);

  assert.deepEqual(versions(await json(api(history, alice))), [1]);
  for (let revision = 1; revision < 42; revision++) {
    assert.equal(
      (await json(update(revision, "Draft " + revision))).version,
      revision + 1,
    );
  }
  const first = await json(api(history, alice));
  assert.deepEqual(versions(first), descending(42, 20));
  assert.equal(first.next, 23);
  assert.deepEqual(Object.keys(first.items[0]).sort(), [
    "title",
    "updated_at",
    "version",
  ]);

  assert.equal((await json(update(42, "Newest edit"))).version, 43);
  const second = await json(api(history + "?before=" + first.next, alice));
  assert.deepEqual(versions(second), descending(22, 20));
  assert.equal(second.next, 3);
  const third = await json(api(history + "?before=" + second.next, alice));
  assert.deepEqual(versions(third), [2, 1]);
  assert.equal(third.next, null);
  assert.deepEqual(await json(api(history + "?before=1", alice)), {
    items: [],
    next: null,
  });
  assert.equal(versions(await json(api(history, alice)))[0], 43);
  assert.deepEqual(
    (await json(api(path + "/versions", alice))).map(({ version }) => version),
    descending(43, 43),
  );

  const snapshot = await json(api(path + "/versions/1", alice));
  const { version: originalVersion, ...originalContent } = snapshot;
  assert.equal(originalVersion, 1);
  assert.deepEqual(originalContent, { ...original, content: "Original body" });
  assert.equal(
    (await update(42, snapshot.content, originalContent)).status,
    409,
  );
  const recovered = await json(update(43, snapshot.content, originalContent));
  assert.equal(recovered.version, 44);
  assert.deepEqual(recovered.blocks, blocks);
  assert.deepEqual(
    await json(update(43, snapshot.content, originalContent)),
    recovered,
  );
  assert.equal(versions(await json(api(history, alice)))[0], 44);

  await json(
    api(path + "/sharing", {
      ...alice,
      method: "PUT",
      body: { scope: "workspace", revision: 0 },
    }),
  );
  assert.equal((await json(api(path, bob))).owned, false);
  for (const suffix of [
    "/history",
    "/history?before=23",
    "/history?before=1",
    "/versions",
    "/versions/1",
  ])
    assert.equal((await api(path + suffix, bob)).status, 404);
  assert.equal(
    (await api(`workspaces/${otherWorkspace}/notes/${note.id}/history`, alice))
      .status,
    404,
  );
  assert.equal((await api(history)).status, 401);
  for (const invalid of [
    "",
    "0",
    "-1",
    "1.5",
    "01",
    "1e1",
    "2147483648",
    "1&before=2",
  ])
    assert.equal(
      (await api(history + "?before=" + invalid, alice)).status,
      400,
    );

  const archived = await json(
    update(44, snapshot.content, { ...originalContent, archived: true }),
  );
  assert.equal(archived.version, 45);
  assert.equal(versions(await json(api(history, alice)))[0], 45);
  await owner.query(
    "DELETE FROM workspace_modules WHERE workspace_id=$1 AND module='notes'",
    [workspace],
  );
  assert.equal((await api(history + "?before=23", alice)).status, 403);
  await owner.query("INSERT INTO workspace_modules VALUES($1,'notes')", [
    workspace,
  ]);
  assert.deepEqual(await json(api(history + "?before=23", alice)), second);
  await t.test(
    "NOTE-07 · Markdown import creates a private retriable page and exports safe HTML",
    async () => {
      const markdown = [
        "# Imported heading",
        "",
        "- [x] Synthetic checked item",
        "- [ ] Synthetic open item",
        "",
        "A **formatted** paragraph with [safe link](https://example.invalid/path?x=1&y=2) and ![alt text](https://example.invalid/asset.png).",
        "",
        "*Leaning*, ~~withdrawn~~ and `code` in **[bold link](https://example.invalid/bold)**",
        "",
        "---",
        "",
        "<script>Synthetic markup</script>",
        "",
        "> Synthetic quote",
        "",
        "| Item | Reference |",
        "| --- | --- |",
        "| One \\| two | [Spec](https://example.invalid/spec) |",
      ].join("\n");
      const key = randomUUID();
      const payload = { title: "Synthetic <page>", markdown };
      const upload = (body = payload) =>
        api(notes + "/import", { ...alice, method: "POST", key, body });
      const imported = await json(upload(), 201);
      assert.deepEqual(await json(upload(), 201), imported);
      assert.equal(
        (await upload({ ...payload, markdown: markdown + "\nDifferent note" }))
          .status,
        409,
      );
      assert.equal(imported.owned, true);
      assert.deepEqual(
        imported.blocks.content.map(({ type }) => type),
        [
          "heading",
          "checklist",
          "checklist",
          "paragraph",
          "paragraph",
          "horizontal_rule",
          "paragraph",
          "blockquote",
          "table",
        ],
      );
      assert.equal(imported.blocks.content[1].attrs.checked, true);
      assert.equal(imported.blocks.content[2].attrs.checked, false);
      const exportedPath = notes + "/" + imported.id + "/export";
      const { filename, html } = await json(
        api(exportedPath + "?format=html", alice),
      );
      assert.equal(filename, "Synthetic _page_.html");
      assert.match(html, /<h1>Synthetic &lt;page&gt;<\/h1>/);
      assert.match(
        html,
        /href="https:\/\/example\.invalid\/path\?x=1&amp;y=2"/,
      );
      assert.match(html, /<strong>formatted<\/strong>/);
      assert.match(html, /<em>Leaning<\/em>, <s>withdrawn<\/s>/);
      assert.match(html, /<code>code<\/code>/);
      assert.match(
        html,
        /<a href="https:\/\/example\.invalid\/bold"[^>]*><strong>bold link<\/strong><\/a>/,
      );
      assert.match(html, /<hr>/);
      assert.match(html, /&lt;script&gt;Synthetic markup&lt;\/script&gt;/);
      assert.match(html, /alt text/);
      assert.match(html, /<th><p>Item<\/p><\/th>/);
      assert.match(html, /<td><p>One \| two<\/p><\/td>/);
      assert.doesNotMatch(html, /<script|<img|asset\.png/);
      assert.equal((await api(exportedPath + "?format=html", bob)).status, 404);
      const exported = (await json(api(exportedPath, alice))).markdown;
      assert.match(exported, /\[x\] Synthetic checked item/);
      const roundTrip = await json(
        api(notes + "/import", {
          ...alice,
          method: "POST",
          key: randomUUID(),
          body: { title: "Synthetic table round trip", markdown: exported },
        }),
        201,
      );
      assert.deepEqual(
        roundTrip.blocks.content.at(-1),
        imported.blocks.content.at(-1),
      );
      // The export opens with the title of the page.
      assert.deepEqual(
        roundTrip.blocks.content.slice(1),
        imported.blocks.content,
      );

      // Every mark is kept, and an unknown one is refused.
      const marked = (marks) =>
        api(notes, {
          ...alice,
          method: "POST",
          key: randomUUID(),
          body: {
            parent_id: null,
            title: "Synthetic marks",
            tags: [],
            blocks: {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Synthetic", marks }],
                },
              ],
            },
          },
        });
      const all = [
        { type: "link", attrs: { href: "https://example.invalid/" } },
        ...["highlight", "strong", "em", "underline", "strike", "code"].map(
          (type) => ({ type }),
        ),
      ];
      const saved = await json(marked(all), 201);
      assert.deepEqual(saved.blocks.content[0].content[0].marks, all);
      for (const marks of [
        [{ type: "script" }],
        [{ type: "strong" }, { type: "strong" }],
        [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
      ])
        assert.equal((await marked(marks)).status, 400);
      assert.equal((await upload({ ...payload, markdown: "" })).status, 400);
      assert.equal(
        (await upload({ ...payload, markdown: "a".repeat(65537) })).status,
        400,
      );
    },
  );
  await t.test(
    "NOTE-06 · named co-editing follows the current grant and never replaces an unobserved version",
    async () => {
      const confirmed = await api("auth/local/confirm", {
        ...alice,
        method: "POST",
      });
      assert.equal(confirmed.status, 204);
      alice.cookie = confirmed.headers.get("set-cookie").split(";")[0];
      const outsider = await signIn();
      const source = await json(
        api(notes, {
          ...alice,
          method: "POST",
          key: randomUUID(),
          body: { title: "Synthetic collaborative page", blocks },
        }),
        201,
      );
      const shared = notes + "/" + source.id;
      const collaboration = shared + "/collaboration";
      const permission = (revision, editors) =>
        api(shared + "/sharing", {
          ...alice,
          method: "PUT",
          body: { revision, scope: "named", readers: [bob.id], editors },
        });
      assert.equal((await permission(0, [outsider.id])).status, 400);
      assert.equal((await permission(0, [])).status, 200);
      assert.equal((await api(shared, bob)).status, 200);
      assert.equal((await api(collaboration, bob)).status, 404);
      assert.equal((await api(collaboration, outsider)).status, 403);
      assert.equal(
        (await api(collaboration.replace(workspace, otherWorkspace), alice))
          .status,
        404,
      );
      const grant = await json(permission(1, [bob.id]));
      assert.deepEqual(grant.editors, [bob.id]);
      assert.equal((await json(api(shared, bob))).can_collaborate, true);
      assert.deepEqual((await json(api(collaboration, bob))).blocks, blocks);

      const changed = (text) => ({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      });
      const save = (actor, text, version = source.version) =>
        api(collaboration, {
          ...actor,
          method: "PUT",
          body: { version, blocks: changed(text) },
        });
      const contenders = [
        { actor: alice, text: "Owner draft" },
        { actor: bob, text: "Collaborator draft" },
      ];
      const results = await Promise.all(
        contenders.map(({ actor, text }) => save(actor, text)),
      );
      assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
      const { actor, text } = contenders[results.findIndex(({ ok }) => ok)];
      assert.deepEqual(await json(save(actor, text)), { version: 2 });
      assert.deepEqual(await json(api(collaboration, bob)), {
        version: 2,
        content: text,
        blocks: changed(text),
      });
      assert.equal((await api(shared + "/versions/2", bob)).status, 404);
      assert.equal(
        (await json(api(shared + "/versions/2", alice))).content,
        text,
      );
      const audit = await owner.query(
        "SELECT actor_id FROM note_collaboration_events WHERE workspace_id=$1 AND page_id=$2",
        [workspace, source.id],
      );
      assert.deepEqual(audit.rows, [{ actor_id: actor.id }]);
      assert.equal((await permission(grant.revision, [])).status, 200);
      assert.equal((await api(collaboration, bob)).status, 404);
      assert.equal((await save(bob, "Revoked draft", 2)).status, 404);
      assert.equal((await api(shared, bob)).status, 200);
    },
  );
  await owner.query(
    "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2",
    [workspace, alice.id],
  );
  assert.equal((await api(history + "?before=23", alice)).status, 403);
});
