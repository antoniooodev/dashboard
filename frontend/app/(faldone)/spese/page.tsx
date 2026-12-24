"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localEventDay } from "../../model";
import { useAttention } from "../attention";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import { Stale } from "../progetti/stale";
import { Areas, Rail } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import { NewExpenseSheet } from "../sheets/expense-sheet";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import {
  useResource,
  useWorkspace,
  WorkspaceProvider,
  type WorkspaceContext,
} from "../workspace";
import { BudgetPanel } from "./budget-panel";
import { AssignedClaims, OwnExpenses } from "./expense-list";
import {
  groupLabels,
  useCategories,
  useClaimOptions,
  useExpensePath,
  type ExpenseState,
} from "./model";
import { RecurringSheet } from "./recurring-sheet";
import { ReportSheet } from "./report-sheet";
import { RulesSheet } from "./rules-sheet";

interface Filters {
  /** "YYYY-MM" or "all". */
  month: string;
  state: ExpenseState | "";
  project: string;
  currency: string;
  query: string;
  assigned: boolean;
}

/** The address holds the period, the filters and the open sheets. */
function useExpenseAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: Partial<Filters> & { workspace?: string; sheets?: string[] },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      if (change.workspace) next.set("w", change.workspace);
      for (const [key, value] of Object.entries({
        month: change.month,
        state: change.state,
        project: change.project,
        currency: change.currency,
        q: change.query,
        view:
          change.assigned === undefined
            ? undefined
            : change.assigned
              ? "assigned"
              : "",
      })) {
        if (value) next.set(key, value);
        else if (value === "") next.delete(key);
      }
      if (change.sheets) {
        next.delete("sheet");
        for (const sheet of change.sheets) next.append("sheet", sheet);
      }
      const url = "?" + next;
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    },
    [],
  );
  const state = parameters.get("state") ?? "";
  const currency = parameters.get("currency") ?? "";
  return {
    workspace: parameters.get("w"),
    month: parameters.get("month") ?? "",
    state: (state in groupLabels ? state : "") as ExpenseState | "",
    project: parameters.get("project") ?? "",
    currency: /^[A-Z]{3}$/.test(currency) ? currency : "",
    query: (parameters.get("q") ?? "").slice(0, 160),
    assigned: parameters.get("view") === "assigned",
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}
type Address = Omit<ReturnType<typeof useExpenseAddress>, "workspace">;

export default function ExpensesPage() {
  const { workspace: wanted, ...address } = useExpenseAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) =>
      go(
        {
          workspace,
          project: "",
          currency: "",
          query: "",
          assigned: false,
          sheets: [],
        },
        true,
      ),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject="le spese">
      {(session) => (
        <Expenses key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Expenses({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & { address: Address }) {
  const { sheets, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );
  const { finance } = overview.modules;
  const access = useResource<{ can_read: boolean }>(
    finance ? `workspaces/${workspace}/finance/expenses/report-access` : null,
    revision,
  );
  const reads = access.data?.can_read ?? false;
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);

  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events: [],
    zone,
    today: localEventDay(new Date().toISOString(), zone),
    revision,
    refresh,
    open,
  };
  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    if (kind === "expense-new") {
      const [project, day] = id.split("/");
      return (
        <NewExpenseSheet
          project={project}
          day={day ?? ""}
          // A finished form must not come back with the Back button.
          created={(next) =>
            go({ sheets: [...sheets.slice(0, index), next] }, true)
          }
        />
      );
    }
    if (kind === "recurring") return <RecurringSheet />;
    if (kind === "report") return <ReportSheet />;
    if (kind === "rules") return <RulesSheet reads={reads} />;
    return <ResourceSheet kind={kind} id={id} color="none" />;
  }
  const spine = sheets.length > (wide ? 1 : 0);
  return (
    <WorkspaceProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Spese" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="Spese" />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <section
              className="panel ledger"
              aria-label="Spese"
              data-spine={spine || undefined}
            >
              {spine ? (
                <button type="button" className="spine" onClick={() => keep(0)}>
                  <span className="visually-hidden">Torna a </span>
                  <span className="spine-title">Spese</span>
                </button>
              ) : !finance ? (
                <p className="project-wait">
                  Le spese non sono attive in questo workspace.
                </p>
              ) : (
                <Ledger
                  address={address}
                  reads={reads}
                  waiting={attention.data?.claims.total ?? 0}
                  stale={stale}
                />
              )}
            </section>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {(areas || sheets.length === 0) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        )}
      </div>
    </WorkspaceProvider>
  );
}

const monthName = new Intl.DateTimeFormat("it-IT", {
  month: "long",
  timeZone: "UTC",
});
function shiftMonth(month: string, count: number) {
  const first = new Date(month + "-01T00:00:00Z");
  first.setUTCMonth(first.getUTCMonth() + count);
  return first.toISOString().slice(0, 7);
}

function Ledger({
  address,
  reads,
  waiting,
  stale,
}: {
  address: Address;
  reads: boolean;
  waiting: number;
  stale: boolean;
}) {
  const { today, projects, revision, refresh, open } = useWorkspace();
  const { go, state, project, currency, query } = address;
  const options = useClaimOptions().data;
  const manages = useCategories().data?.can_manage;
  const choices = useResource<{ id: string; name: string }[]>(
    useExpensePath() + "/project-options",
    revision,
  ).data;
  // A lost delegation must not leave an empty screen behind.
  const assigned = address.assigned && (!options || options.can_review);
  const all = address.month === "all";
  const current = today.slice(0, 7);
  const month = /^[12]\d{3}-(0[1-9]|1[0-2])$/.test(address.month)
    ? address.month
    : current;
  const name =
    monthName.format(new Date(month + "-01T00:00:00Z")) +
    (month.slice(0, 4) === current.slice(0, 4) ? "" : " " + month.slice(0, 4));
  const create = "expense-new:" + (projects.has(project) ? project : "");

  const [text, setText] = useState(query);
  const typed = useRef(query);
  useEffect(() => {
    // Back and forward change the address, not the typed text.
    if (query !== typed.current) setText((typed.current = query));
  }, [query]);
  useEffect(() => {
    if (text.trim() === typed.current) return;
    const timer = setTimeout(() => {
      typed.current = text.trim();
      go({ query: typed.current }, true);
    }, 250);
    return () => clearTimeout(timer);
  }, [text, go]);

  return (
    <div className="ledger-scroll">
      <div className="ledger-main">
        <header className="ledger-head">
          <h1 aria-live="polite">
            {assigned
              ? "Assegnate a te"
              : all
                ? "Tutte le spese"
                : "Spese di " + name}
          </h1>
          {!assigned && (
            <div className="actions">
              {!all && (
                <button
                  type="button"
                  className="square"
                  aria-label="Mese precedente"
                  onClick={() => go({ month: shiftMonth(month, -1) })}
                >
                  <Icon name="back" size={16} />
                </button>
              )}
              <button
                type="button"
                className="button"
                disabled={!all && month === current}
                onClick={() => go({ month: "" })}
              >
                Questo mese
              </button>
              {!all && (
                <>
                  <button
                    type="button"
                    className="square"
                    aria-label="Mese successivo"
                    onClick={() => go({ month: shiftMonth(month, 1) })}
                  >
                    <Icon name="forward" size={16} />
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => go({ month: "all" })}
                  >
                    Tutte
                  </button>
                </>
              )}
            </div>
          )}
          <div className="actions ledger-create">
            <button
              type="button"
              className="button primary"
              data-opens={create}
              onClick={() => open(create)}
            >
              Nuova spesa
            </button>
            <button
              type="button"
              className="button"
              data-opens="recurring:"
              onClick={() => open("recurring:")}
            >
              Si ripetono
            </button>
            {reads && (
              <button
                type="button"
                className="button"
                data-opens="report:"
                onClick={() => open("report:")}
              >
                Report
              </button>
            )}
            {(reads || manages) && (
              <button
                type="button"
                className="button"
                data-opens="rules:"
                onClick={() => open("rules:")}
              >
                Regole
              </button>
            )}
          </div>
        </header>
        {options?.can_review && (
          <div className="choices" role="group" aria-label="Quali spese">
            <button
              type="button"
              aria-pressed={!assigned}
              onClick={() => go({ assigned: false })}
            >
              Le mie
            </button>
            <button
              type="button"
              aria-pressed={assigned}
              onClick={() => go({ assigned: true })}
            >
              Assegnate a te
              {waiting > 0 && (
                <span className="ledger-count">
                  {" " + waiting}
                  <span className="visually-hidden"> da decidere</span>
                </span>
              )}
            </button>
          </div>
        )}
        {stale && <Stale retry={refresh} />}
        {assigned ? (
          options ? (
            <AssignedClaims />
          ) : (
            <p role="status">Carico le spese…</p>
          )
        ) : (
          <OwnExpenses
            state={state}
            filtered={Boolean(project || currency || query)}
            filters={{
              ...(!all && {
                from: month + "-01",
                to: new Date(
                  Date.parse(shiftMonth(month, 1) + "-01") - 86400000,
                )
                  .toISOString()
                  .slice(0, 10),
              }),
              ...(state && { status: state }),
              ...(project && { project_id: project }),
              ...(currency && { currency }),
              ...(query && { q: query }),
            }}
          >
            {(found) => (
              <div className="library-filters">
                <label className="library-search">
                  <Icon name="search" size={16} />
                  <input
                    type="search"
                    aria-label="Cerca nelle spese"
                    placeholder="Cerca per descrizione o categoria"
                    maxLength={160}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                </label>
                <label>
                  <span className="visually-hidden">Stato</span>
                  <select
                    className="input"
                    value={state}
                    onChange={({ target }) =>
                      go({ state: target.value as ExpenseState | "" }, true)
                    }
                  >
                    <option value="">Tutti gli stati</option>
                    {Object.entries(groupLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {((choices?.length ?? 0) > 0 || project) && (
                  <label>
                    <span className="visually-hidden">Progetto</span>
                    <select
                      className="input"
                      value={project}
                      onChange={({ target }) =>
                        go({ project: target.value }, true)
                      }
                    >
                      <option value="">Tutti i progetti</option>
                      {project &&
                        !choices?.some(({ id }) => id === project) && (
                          <option value={project}>
                            {projects.get(project)?.name ??
                              "Progetto non disponibile"}
                          </option>
                        )}
                      {choices?.map(({ id, name }) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {(found.length > 1 || currency) && (
                  <label>
                    <span className="visually-hidden">Valuta</span>
                    <select
                      className="input"
                      value={currency}
                      onChange={({ target }) =>
                        go({ currency: target.value }, true)
                      }
                    >
                      <option value="">Tutte le valute</option>
                      {[
                        ...new Set([...found, ...(currency ? [currency] : [])]),
                      ].map((code) => (
                        <option key={code}>{code}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
            )}
          </OwnExpenses>
        )}
      </div>
      {reads && !assigned && !all && <BudgetPanel month={month} name={name} />}
    </div>
  );
}
