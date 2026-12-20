import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    workspace: { type: "string" },
    "start-date": { type: "string" },
    help: { type: "boolean" },
  },
});

if (values.help) {
  console.log(
    "FORMA_STAGING_SESSION=<session token> pnpm seed:staging --origin <staging origin> --workspace <UUID> --start-date <YYYY-MM-DD>",
  );
  process.exit(0);
}

const origin = URL.parse(values.origin ?? "");
const local = origin?.protocol === "http:" && origin.hostname === "127.0.0.1";
const workspace = values.workspace;
const startDate = values["start-date"];
const session = process.env.FORMA_STAGING_SESSION;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

if (
  !origin ||
  (!local && origin.protocol !== "https:") ||
  origin.username ||
  origin.password ||
  origin.pathname !== "/" ||
  origin.search ||
  origin.hash
) {
  throw new Error("Provide an HTTPS staging origin or a loopback test origin.");
}
if (!uuid.test(workspace ?? "")) throw new Error("Provide a workspace UUID.");
if (
  !/^\d{4}-\d{2}-\d{2}$/.test(startDate ?? "") ||
  !Number.isFinite(Date.parse(startDate)) ||
  new Date(startDate).toISOString().slice(0, 10) !== startDate
) {
  throw new Error("Provide a valid start date in YYYY-MM-DD format.");
}
if (!/^[0-9a-f]{64}$/.test(session ?? "")) {
  throw new Error(
    "Supply the tester's session token through FORMA_STAGING_SESSION.",
  );
}

const cookie = (local ? "forma_session=" : "__Host-forma_session=") + session;
const path = "workspaces/" + workspace.toLowerCase();
const url = (endpoint) => new URL("/api/v1/" + endpoint, origin);
function day(offset) {
  return new Date(Date.parse(startDate) + offset * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

async function request(endpoint, body, key) {
  const response = await fetch(url(endpoint), {
    method: body ? "POST" : "GET",
    headers: {
      Cookie: cookie,
      ...(local &&
        process.env.FORMA_DESKTOP_KEY && {
          "x-forma-desktop-key": process.env.FORMA_DESKTOP_KEY,
        }),
      ...(body && {
        Origin: origin.origin,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      }),
    },
    body: body && JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== (body ? 201 : 200)) {
    await response.body?.cancel();
    throw new Error(
      (body ? "POST " : "GET ") +
        endpoint +
        " returned HTTP " +
        response.status,
    );
  }
  return response.json();
}

const profile = await request("me");
if (!profile.workspaces.some(({ id }) => id === workspace.toLowerCase())) {
  throw new Error("The tester needs an active membership in this workspace.");
}

const project = await request(
  path + "/projects",
  {
    name: "Progetto di collaudo Forma",
    category: "Collaudo",
    color: "teal",
    code: "STAGING-DEMO",
    description:
      "Progetto sintetico per esercitare modifiche e flussi di lavoro.",
    status: "active",
    starts_on: startDate,
    ends_on: day(7),
  },
  "36a85b25-a008-4bb5-b153-f21660e1bc1c",
);
const tasks = [
  [
    "Rivedi il piano iniziale",
    "Alta",
    1,
    "62599e70-b8d9-4165-808d-f055ea9fa86b",
  ],
  [
    "Aggiorna le attività del progetto",
    "Media",
    3,
    "eed64a21-af25-4891-b6f1-0ef295055a67",
  ],
  [
    "Registra l’esito del collaudo",
    "Bassa",
    7,
    "e6bab38e-8718-403c-ad01-0644df986ad9",
  ],
];

const taskIds = [];
for (const [title, priority, offset, key] of tasks) {
  const task = await request(
    path + "/tasks",
    {
      title,
      priority,
      project_id: project.id,
      starts_on: startDate,
      due: day(offset),
    },
    key,
  );
  taskIds.push(task.id);
}

console.log(
  JSON.stringify({
    workspace_id: workspace,
    project_id: project.id,
    task_ids: taskIds,
  }),
);
