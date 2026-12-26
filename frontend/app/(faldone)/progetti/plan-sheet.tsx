import { useState } from "react";
import {
  projectStatusLabels,
  request,
  type Project,
  type ProjectDetails,
} from "../../model";
import { durationLabel } from "../attention";
import { download } from "../download";
import { ProjectSolid } from "../art";
import { projectScreen, ScreenLink } from "../screen-link";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { parseAmount } from "../spese/amount";
import {
  currencies,
  formatAmount,
  fractionDigits,
  typedAmount,
} from "../spese/model";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { projectCode } from "./project-list";

interface Allocation {
  minutes: number;
  starts_on: string;
  ends_on: string;
}
interface Plan {
  revision: number;
  budget: { amount: string; currency: string } | null;
  roster: { id: string; name: string; allocation: Allocation | null }[];
}

const freshReason =
  "Per cambiare il piano serve un accesso recente con doppia verifica. Conferma, poi ripeti la modifica.";
const conflict =
  "Il piano è cambiato altrove. L’ho ricaricato: controlla e salva di nuovo.";
const typedHours = (minutes: number) =>
  (minutes / 60).toLocaleString("it-IT", {
    maximumFractionDigits: 2,
    useGrouping: false,
  });

/** Prerequisites for every reader. Budget and time only for who manages. */
export function PlanSheet({ project }: { project: Project }) {
  const { id } = useWorkspace();
  const path = `workspaces/${id}/projects/${project.id}`;
  return (
    <Sheet title="Piano" kind={project.name} project={project}>
      {project.can_manage && <Planning path={path} project={project} />}
      <Prerequisites path={path} />
      <Exports path={path} project={project} />
    </Sheet>
  );
}

function Planning({ path, project }: { path: string; project: Project }) {
  const { revision } = useWorkspace();
  const { data, error, retry } = useResource<Plan>(
    path + "/planning",
    revision,
  );
  if (!data) return <SheetStatus error={error} retry={retry} />;
  return (
    <>
      <BudgetForm path={path + "/planning"} plan={data} />
      <Time path={path + "/planning"} plan={data} project={project} />
    </>
  );
}

function BudgetForm({ path, plan }: { path: string; plan: Plan }) {
  const { refresh } = useWorkspace();
  const { budget } = plan;
  const [draft, setDraft] = useState<{
    amount: string;
    currency: string;
  } | null>(null);
  const [invalid, setInvalid] = useState("");
  const [done, setDone] = useState("");
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const text = draft ?? {
    amount: budget ? typedAmount(budget.amount, budget.currency) : "",
    currency: budget?.currency ?? "EUR",
  };
  const change = (next: Partial<typeof text>) => {
    setDraft({ ...text, ...next });
    setDone("");
  };
  async function save(next: Plan["budget"]) {
    setDone("");
    const saved = await run(
      () =>
        request(path, {
          method: "PUT",
          body: JSON.stringify({ revision: plan.revision, budget: next }),
        }),
      {
        400: "Controlla importo e valuta.",
        409: conflict,
      },
    );
    if (!saved) return;
    setDraft(null);
    setDone(next ? "Budget salvato." : "Budget tolto.");
  }
  function submit() {
    const amount = parseAmount(text.amount, fractionDigits(text.currency));
    setInvalid(
      amount ? "" : "Scrivi un importo valido, per esempio 12.000,00.",
    );
    if (amount) void save({ amount, currency: text.currency });
  }
  return (
    <section>
      <h3>Budget previsto</h3>
      {budget && (
        <p className="amount">{formatAmount(budget.amount, budget.currency)}</p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="when-fields">
          <label className="field">
            Importo
            <input
              className="input"
              inputMode="decimal"
              required
              maxLength={30}
              autoComplete="off"
              value={text.amount}
              onChange={({ target }) => change({ amount: target.value })}
            />
          </label>
          <label className="field">
            Valuta
            <select
              className="input"
              value={text.currency}
              onChange={({ target }) => change({ currency: target.value })}
            >
              {currencies.map((code) => (
                <option key={code}>{code}</option>
              ))}
            </select>
          </label>
        </div>
        <p className="quiet">
          È una previsione: non blocca le spese e lo vede solo chi gestisce il
          progetto.
        </p>
        <Problem>{invalid || problem}</Problem>
        {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
        <div role="status">{done && <p>{done}</p>}</div>
        <div className="actions">
          <button className="button" disabled={busy || !draft}>
            Salva il budget
          </button>
          {budget && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void save(null)}
            >
              Togli il budget
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function Time({
  path,
  plan,
  project,
}: {
  path: string;
  plan: Plan;
  project: Project;
}) {
  const { refresh, today } = useWorkspace();
  const starts_on = project.starts_on ?? today;
  const empty = {
    member: "",
    hours: "",
    starts_on,
    ends_on:
      project.ends_on && project.ends_on >= starts_on ? project.ends_on : "",
  };
  const [text, setText] = useState<typeof empty | null>(null);
  const [invalid, setInvalid] = useState("");
  const [done, setDone] = useState("");
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const planned = plan.roster.filter(({ allocation }) => allocation);
  const total = planned.reduce(
    (sum, { allocation }) => sum + allocation!.minutes,
    0,
  );
  const most = Math.max(
    ...planned.map(({ allocation }) => allocation!.minutes),
  );
  const set = (next: Partial<typeof empty>) =>
    setText({ ...(text ?? empty), ...next });
  /** Starts from the time that the person already has. */
  function choose(member: string) {
    setDone("");
    setInvalid("");
    const allocation = plan.roster.find(({ id }) => id === member)?.allocation;
    setText({
      ...empty,
      member,
      ...(allocation && {
        hours: typedHours(allocation.minutes),
        starts_on: allocation.starts_on,
        ends_on: allocation.ends_on,
      }),
    });
  }
  async function save(
    member_id: string,
    allocation: Allocation | { minutes: null },
  ) {
    setDone("");
    const name = plan.roster.find(({ id }) => id === member_id)?.name;
    const saved = await run(
      () =>
        request(path, {
          method: "PUT",
          body: JSON.stringify({
            revision: plan.revision,
            allocation: { member_id, ...allocation },
          }),
        }),
      {
        400: "Controlla ore e date.",
        404: "Questa persona non fa più parte del progetto.",
        409: conflict,
      },
    );
    if (!saved) return;
    setText(null);
    setDone(
      allocation.minutes === null
        ? `Tolto il tempo di ${name}.`
        : `Salvato il tempo di ${name}.`,
    );
  }
  function submit() {
    if (!text) return;
    const hours = parseAmount(text.hours, 2);
    const minutes = Math.round(Number(hours) * 60);
    const valid = minutes >= 1 && minutes <= 2_147_483_647;
    setInvalid(valid ? "" : "Scrivi le ore, per esempio 20 oppure 7,5.");
    if (valid)
      void save(text.member, {
        minutes,
        starts_on: text.starts_on,
        ends_on: text.ends_on,
      });
  }
  return (
    <section>
      <h3>Tempo delle persone</h3>
      {planned.length ? (
        <>
          <p>In tutto {durationLabel(total)}.</p>
          <ul className="roster">
            {planned.map(({ id, name, allocation }) => (
              <li key={id}>
                <div>
                  <strong>
                    {name}, {durationLabel(allocation!.minutes)}
                  </strong>
                  <span className="bar" aria-hidden="true">
                    <span
                      style={{
                        width: (allocation!.minutes / most) * 100 + "%",
                      }}
                    />
                  </span>
                  <span className="quiet">
                    Dal {fullDayLabel(allocation!.starts_on)} al{" "}
                    {fullDayLabel(allocation!.ends_on)}
                  </span>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    onClick={() => choose(id)}
                  >
                    Cambia
                    <span className="visually-hidden"> il tempo di {name}</span>
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void save(id, { minutes: null })}
                  >
                    Togli
                    <span className="visually-hidden"> il tempo di {name}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="quiet">Non hai ancora previsto quanto tempo serve.</p>
      )}
      <Problem>{invalid || problem}</Problem>
      {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
      <div role="status">{done && <p>{done}</p>}</div>
      {!text ? (
        <div className="actions">
          <button type="button" className="button" onClick={() => choose("")}>
            Prevedi il tempo
          </button>
        </div>
      ) : (
        <form
          className="part"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="when-fields">
            <label className="field">
              Persona
              <select
                className="input"
                required
                value={text.member}
                onChange={({ target }) => choose(target.value)}
              >
                <option value="">Scegli</option>
                {plan.roster.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Ore
              <input
                className="input"
                inputMode="decimal"
                required
                maxLength={12}
                autoComplete="off"
                value={text.hours}
                onChange={({ target }) => set({ hours: target.value })}
              />
            </label>
          </div>
          <div className="when-fields" data-whole>
            <label className="field">
              Dal
              <input
                className="input"
                type="date"
                required
                value={text.starts_on}
                onChange={({ target }) => set({ starts_on: target.value })}
              />
            </label>
            <label className="field">
              Al
              <input
                className="input"
                type="date"
                required
                min={text.starts_on || undefined}
                value={text.ends_on}
                onChange={({ target }) => set({ ends_on: target.value })}
              />
            </label>
          </div>
          <div className="actions">
            <button className="button" disabled={busy}>
              Salva il tempo
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setText(null)}
            >
              Annulla
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

type Prerequisite = Pick<ProjectDetails, "id" | "name" | "status">;

/** Other projects that must come first. The service refuses circles. */
function Prerequisites({ path }: { path: string }) {
  const { refresh } = useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  const change = async (id: string, method: "PUT" | "DELETE") =>
    Boolean(
      await run(() => request(`${path}/dependencies/${id}`, { method }), {
        409: "Così i progetti si aspetterebbero a vicenda. Scegline un altro.",
      }),
    );
  return (
    <section>
      <h3>Che cosa viene prima</h3>
      <PrerequisitePage {...{ path, busy, change }} after="" />
      <Problem>{problem}</Problem>
    </section>
  );
}

function PrerequisitePage({
  path,
  after,
  busy,
  change,
}: {
  path: string;
  after: string;
  busy: boolean;
  change: (id: string, method: "PUT" | "DELETE") => Promise<boolean>;
}) {
  const { id: workspace, projects, revision } = useWorkspace();
  const [more, setMore] = useState(false);
  const { data, error, retry } = useResource<{
    items: Prerequisite[];
    next: string | null;
    can_manage: boolean;
  }>(path + "/dependencies" + (after && "?after=" + after), revision);
  if (!data) return <SheetStatus error={error} retry={retry} />;
  return (
    <>
      {!after && !data.items.length && (
        <p className="quiet">Questo progetto non ne aspetta altri.</p>
      )}
      <ul className="roster">
        {data.items.map(({ id, name, status }) => (
          <li key={id}>
            <ProjectSolid
              project={projects.get(id) ?? { color: "none", shape: "cube" }}
            />
            <div>
              <ScreenLink href={projectScreen(workspace, id)}>
                <strong>{name}</strong>
              </ScreenLink>
              <span className="quiet">{projectStatusLabels[status]}</span>
            </div>
            {data.can_manage && (
              <div className="actions">
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void change(id, "DELETE")}
                >
                  Non aspettarlo più
                  <span className="visually-hidden">: {name}</span>
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {data.next &&
        (more ? (
          <PrerequisitePage {...{ path, busy, change }} after={data.next} />
        ) : (
          <button
            type="button"
            className="button"
            onClick={() => setMore(true)}
          >
            Mostra gli altri
          </button>
        ))}
      {!after && data.can_manage && (
        <AddPrerequisite {...{ path, busy, change }} />
      )}
    </>
  );
}

function AddPrerequisite({
  path,
  busy,
  change,
}: {
  path: string;
  busy: boolean;
  change: (id: string, method: "PUT" | "DELETE") => Promise<boolean>;
}) {
  const { revision } = useWorkspace();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState("");
  const { data } = useResource<{ items: Prerequisite[]; more: boolean }>(
    `${path}/dependency-options?` + new URLSearchParams({ q: query.trim() }),
    revision,
  );
  const project = data?.items.find(({ id }) => id === chosen);
  // Nothing is left to choose, so there is no field to show.
  if (!query && !data?.items.length) return null;
  return (
    <>
      {(query || data?.more) && (
        <label className="field">
          Filtra per nome o codice
          <input
            className="input"
            type="search"
            maxLength={120}
            value={query}
            onChange={({ target }) => setQuery(target.value)}
          />
        </label>
      )}
      <form
        className="part with-button"
        onSubmit={(event) => {
          event.preventDefault();
          if (project)
            void change(project.id, "PUT").then((saved) => {
              if (saved) setQuery("");
            });
        }}
      >
        <label className="field">
          Aspetta un altro progetto
          <select
            className="input"
            required
            value={project ? chosen : ""}
            onChange={({ target }) => setChosen(target.value)}
          >
            <option value="">
              {data && !data.items.length ? "Nessun progetto" : "Scegli"}
            </option>
            {data?.items.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button className="button" disabled={busy || !project}>
          Aggiungi
        </button>
      </form>
    </>
  );
}

function Exports({ path, project }: { path: string; project: Project }) {
  const { overview } = useWorkspace();
  const { run, busy, problem } = useAction(() => undefined);
  const name = (projectCode(project) || project.name)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-");
  const save = (file: string, target: string) =>
    void run(() => download(`${path}/${file}`, target), {
      413: "Ci sono più di 10.000 voci: sono troppe per un solo file.",
    });
  return (
    <section>
      <h3>Scarica</h3>
      <p className="quiet">I file contengono solo ciò che puoi vedere tu.</p>
      <div className="actions">
        {overview.modules.tasks && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => save("task-plan.csv", `attivita-${name}.csv`)}
          >
            Attività in CSV
          </button>
        )}
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => save("report.json", `progetto-${name}.json`)}
        >
          Tutto il progetto in JSON
        </button>
      </div>
      <Problem>{problem}</Problem>
    </section>
  );
}
