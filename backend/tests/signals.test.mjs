import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { startService } from "./helpers/local-service.mjs";

test("DASH-02 and AC-03 · the menu counts the tasks and the next meeting of its reader only", async (t) => {
  const { owner, api, person, workspace } = await startService(
    t,
    "signals",
    25901,
  );
  const w = await workspace(["projects", "tasks", "calendar", "meetings"]);
  const anna = await person(w, "Anna");
  const bruno = await person(w, "Bruno");
  const other = await person(await workspace(["projects", "tasks"]), "Carla");
  const path = `workspaces/${w}/signals`;
  const read = async (actor) => (await api(actor, "GET", path)).body;
  const none = { waiting: 0, started: 0, done: 0, new: 0 };
  assert.deepEqual(await read(anna), {
    tasks: none,
    meeting: null,
    events: { today: 0, next: null },
    transfers: null,
    expenses: null,
    week: { planned: 0, done: 0 },
    stock: null,
  });
  assert.equal((await api(other, "GET", path)).status, 403);
  assert.equal((await api(other, "PUT", path + "/tasks")).status, 403);

  const {
    rows: [{ id: project }],
  } = await owner.query(
    "INSERT INTO projects(workspace_id,id,name,category,color) VALUES($1,$2,'Synthetic','Test','blue') RETURNING id",
    [w, randomUUID()],
  );
  const add = (status, done = false) =>
    owner.query(
      `INSERT INTO tasks(workspace_id,owner_id,project_id,title,due,priority,uncompleted_status,completed_at)
       VALUES($1,$2,$3,'Synthetic',current_date,'Media',$4,CASE WHEN $5 THEN now() END)`,
      [w, anna.id, project, status, done],
    );
  await add("todo");
  await add("in_progress");
  await add("cancelled");
  await add("todo", true);
  assert.deepEqual((await read(anna)).tasks, {
    waiting: 1,
    started: 1,
    done: 1,
    new: 2,
  });
  assert.deepEqual((await read(anna)).week, { planned: 3, done: 1 });
  assert.deepEqual((await read(bruno)).tasks, none);
  assert.equal((await api(anna, "PUT", path + "/tasks")).status, 204);
  assert.equal((await read(anna)).tasks.new, 0);
  await add("todo");
  assert.equal((await read(anna)).tasks.new, 1);

  // The areas that need a grant or their own tables answer every member.
  const all = await workspace(["finance", "storage", "warehouse"]);
  const dora = await person(all, "Dora");
  const { body } = await api(dora, "GET", `workspaces/${all}/signals`);
  assert.deepEqual(
    [body.tasks, body.transfers, body.expenses, body.stock],
    [
      null,
      { received: 0, sent: 0 },
      { decide: 0, waiting: 0 },
      { out: 0, low: 0, coming: 0 },
    ],
  );
});
