import { useState } from "react";
import {
  projectStatusLabels,
  request,
  type Project,
  type ProjectDetails,
} from "../../model";
import { decimalMark, lowered, msg, numberFormat, t } from "../../text";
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

const freshReason = msg(
  "To change the plan, you need a recent sign-in with two-step verification. Confirm, then make the change again.",
);
const conflict = msg(
  "The plan has changed elsewhere and was loaded again: check it and save once more.",
);
const typedHours = (minutes: number) =>
  numberFormat({ maximumFractionDigits: 2, useGrouping: false }).format(
    minutes / 60,
  );

/** Prerequisites for every reader. Budget and time only for who manages. */
export function PlanSheet({ project }: { project: Project }) {
  const { id } = useWorkspace();
  const path = `workspaces/${id}/projects/${project.id}`;
  return (
    <Sheet
      place="center"
      title={t("Plan")}
      kind={project.name}
      project={project}
    >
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
        400: msg("Check amount and currency."),
        409: conflict,
      },
    );
    if (!saved) return;
    setDraft(null);
    setDone(next ? t("Budget saved.") : t("Budget removed."));
  }
  function submit() {
    const amount = parseAmount(
      text.amount,
      fractionDigits(text.currency),
      decimalMark(),
    );
    setInvalid(amount ? "" : t("Type a valid amount, for example 12,000.00."));
    if (amount) void save({ amount, currency: text.currency });
  }
  return (
    <section>
      <h3>{t("Planned budget")}</h3>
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
            {t("Amount")}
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
            {t("Currency")}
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
          {t(
            "It’s an estimate: it doesn’t block expenses, and only the people who manage the project see it.",
          )}
        </p>
        <Problem>{invalid || problem}</Problem>
        {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
        <div role="status">{done && <p>{done}</p>}</div>
        <div className="actions">
          <button className="button" disabled={busy || !draft}>
            {t("Save the budget")}
          </button>
          {budget && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void save(null)}
            >
              {t("Remove the budget")}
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
    const name = plan.roster.find(({ id }) => id === member_id)?.name ?? "";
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
        400: msg("Check hours and dates."),
        404: msg("This person is no longer in the project."),
        409: conflict,
      },
    );
    if (!saved) return;
    setText(null);
    setDone(
      allocation.minutes === null
        ? t("Removed the time of {name}.", { name })
        : t("Saved the time of {name}.", { name }),
    );
  }
  function submit() {
    if (!text) return;
    const hours = parseAmount(text.hours, 2, decimalMark());
    const minutes = Math.round(Number(hours) * 60);
    const valid = minutes >= 1 && minutes <= 2_147_483_647;
    setInvalid(valid ? "" : t("Type the hours, for example 20 or 7.5."));
    if (valid)
      void save(text.member, {
        minutes,
        starts_on: text.starts_on,
        ends_on: text.ends_on,
      });
  }
  return (
    <section>
      <h3>{t("People’s time")}</h3>
      {planned.length ? (
        <>
          <p>{t("{duration} in all.", { duration: durationLabel(total) })}</p>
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
                    {t("From {day} to {to}", {
                      day: fullDayLabel(allocation!.starts_on),
                      to: fullDayLabel(allocation!.ends_on),
                    })}
                  </span>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    onClick={() => choose(id)}
                  >
                    {t("Change")}
                    <span className="visually-hidden">
                      {" "}
                      {t("the time of {name}", { name })}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void save(id, { minutes: null })}
                  >
                    {t("Remove")}
                    <span className="visually-hidden">
                      {" "}
                      {t("the time of {name}", { name })}
                    </span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="quiet">
          {t("You haven’t planned how much time it needs yet.")}
        </p>
      )}
      <Problem>{invalid || problem}</Problem>
      {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
      <div role="status">{done && <p>{done}</p>}</div>
      {!text ? (
        <div className="actions">
          <button type="button" className="button" onClick={() => choose("")}>
            {t("Plan the time")}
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
              {t("Person")}
              <select
                className="input"
                required
                value={text.member}
                onChange={({ target }) => choose(target.value)}
              >
                <option value="">{t("Choose")}</option>
                {plan.roster.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t("Hours")}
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
              {t("From::day")}
              <input
                className="input"
                type="date"
                required
                value={text.starts_on}
                onChange={({ target }) => set({ starts_on: target.value })}
              />
            </label>
            <label className="field">
              {t("To::day")}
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
              {t("Save the time")}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setText(null)}
            >
              {t("Cancel")}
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
        409: msg("The projects would wait for each other. Choose another one."),
      }),
    );
  return (
    <section>
      <h3>{t("What comes first")}</h3>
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
        <p className="quiet">{t("This project doesn’t wait for others.")}</p>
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
              <span className="quiet">{t(projectStatusLabels[status])}</span>
            </div>
            {data.can_manage && (
              <div className="actions">
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void change(id, "DELETE")}
                >
                  {t("Stop waiting for it")}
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
            {t("Show the others")}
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
          {t("Filter by name or code")}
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
          {t("Wait for another project")}
          <select
            className="input"
            required
            value={project ? chosen : ""}
            onChange={({ target }) => setChosen(target.value)}
          >
            <option value="">
              {data && !data.items.length ? t("No projects") : t("Choose")}
            </option>
            {data?.items.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button className="button" disabled={busy || !project}>
          {t("Add")}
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
      413: msg(
        "There are more than 10,000 entries: too many for a single file.",
      ),
    });
  return (
    <section>
      <h3>{t("Download")}</h3>
      <p className="quiet">{t("The files contain only what you can see.")}</p>
      <div className="actions">
        {overview.modules.tasks && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              save("task-plan.csv", `${lowered(t("Tasks"))}-${name}.csv`)
            }
          >
            {t("Tasks as CSV")}
          </button>
        )}
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() =>
            save("report.json", `${lowered(t("Project"))}-${name}.json`)
          }
        >
          {t("The whole project as JSON")}
        </button>
      </div>
      <Problem>{problem}</Problem>
    </section>
  );
}
