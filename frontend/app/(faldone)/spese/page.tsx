"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localEventDay } from "../../model";
import { dateFormat, t } from "../../text";
import { useAttention } from "../attention";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { PhoneNav } from "../phone-nav";
import { Stale } from "../progetti/stale";
import { Areas, Rail, useAreas } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { AreaPanel, ScreenHead } from "../screen-head";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import { NewExpenseSheet } from "../sheets/expense-sheet";
import {
  beside,
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import {
  useKept,
  useWorkspace,
  ScreenProvider,
  type WorkspaceContext,
} from "../workspace";
import { BudgetPanel } from "./budget-panel";
import { AssignedClaims, OwnExpenses } from "./expense-list";
import {
  groupLabels,
  monthDays,
  shiftMonth,
  useCategories,
  useClaimOptions,
  useExpensePath,
  type ExpenseState,
} from "./model";
import { RecurringSheet } from "./recurring-sheet";
import { ReportSheet } from "./report-sheet";
import { RulesSheet } from "./rules-sheet";
import { WorkbookSheet } from "./workbook-sheet";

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
    <WorkspaceSession
      wanted={wanted}
      choose={choose}
      subject={t("the expenses")}
    >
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
  const [areas, setAreas] = useAreas();
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );
  const { finance } = overview.modules;
  const access = useKept<{ can_read: boolean }>(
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
    if (kind === "expense-import")
      return (
        <WorkbookSheet
          project={id}
          created={(next) =>
            go({ sheets: [...sheets.slice(0, index), next] }, true)
          }
        />
      );
    if (kind === "recurring") return <RecurringSheet />;
    if (kind === "report") return <ReportSheet />;
    if (kind === "rules") return <RulesSheet reads={reads} />;
    return <ResourceSheet kind={kind} id={id} />;
  }
  const spine = beside(sheets) > (wide ? 1 : 0);
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="expenses" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="expenses" />
        ) : (
          <main className={"shelf" + (beside(sheets) ? " with-sheet" : "")}>
            <AreaPanel
              label={t("Expenses")}
              object="expenses"
              className="ledger"
              spine={spine}
              reopen={() => keep(0)}
            >
              {!finance ? (
                <ScreenHead
                  object="expenses"
                  title={t("Expenses")}
                  summary={t("Expenses aren’t active in this workspace.")}
                />
              ) : (
                <Ledger
                  address={address}
                  reads={reads}
                  waiting={attention.data?.claims.total ?? 0}
                  stale={stale}
                />
              )}
            </AreaPanel>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {(areas || beside(sheets) === 0) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        )}
      </div>
    </ScreenProvider>
  );
}

const monthName = (first: Date) =>
  dateFormat({ month: "long", timeZone: "UTC" }).format(first);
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
  const choices = useKept<{ id: string; name: string }[]>(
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
    monthName(new Date(month + "-01T00:00:00Z")) +
    (month.slice(0, 4) === current.slice(0, 4) ? "" : " " + month.slice(0, 4));
  const create = "expense-new:" + (projects.has(project) ? project : "");

  const bring = "expense-import:" + (projects.has(project) ? project : "");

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
    <>
      <ScreenHead
        object="expenses"
        title={
          <span aria-live="polite">
            {assigned
              ? t("Assigned to you")
              : all
                ? t("All expenses")
                : t("Expenses of {name}", { name })}
          </span>
        }
      >
        {!assigned && (
          <>
            {!all && (
              <IconButton
                icon="back"
                label={t("Previous month")}
                bare={false}
                onClick={() => go({ month: shiftMonth(month, -1) })}
              />
            )}
            {!all && (
              <>
                <IconButton
                  icon="forward"
                  label={t("Next month")}
                  bare={false}
                  onClick={() => go({ month: shiftMonth(month, 1) })}
                />
                <button
                  type="button"
                  className="button"
                  onClick={() => go({ month: "all" })}
                >
                  {t("All::expenses")}
                </button>
              </>
            )}
            {(all || month !== current) && (
              <button
                type="button"
                className="button"
                onClick={() => go({ month: "" })}
              >
                {t("This month")}
              </button>
            )}
          </>
        )}
        {!assigned && (
          <button
            type="button"
            className="button"
            data-opens={bring}
            onClick={() => open(bring)}
          >
            <Icon name="upload" size={18} />
            {t("From Excel")}
          </button>
        )}
        <button
          type="button"
          className="button primary"
          data-opens={create}
          onClick={() => open(create)}
        >
          <Icon name="plus" size={18} />
          {t("New expense")}
        </button>
      </ScreenHead>
      <div className="screen-body ledger-body">
        <div className="filters">
          {options?.can_review && (
            <div
              className="choices track"
              role="group"
              aria-label={t("Which expenses")}
            >
              <button
                type="button"
                aria-pressed={!assigned}
                onClick={() => go({ assigned: false })}
              >
                {t("Mine")}
              </button>
              <button
                type="button"
                aria-pressed={assigned}
                onClick={() => go({ assigned: true })}
              >
                {t("Assigned to you")}
                {waiting > 0 && (
                  <span className="ledger-count">
                    {" " + waiting}
                    <span className="visually-hidden"> {t("to decide")}</span>
                  </span>
                )}
              </button>
            </div>
          )}
          <span className="actions push">
            <button
              type="button"
              className="button"
              data-opens="recurring:"
              onClick={() => open("recurring:")}
            >
              {t("Repeating")}
            </button>
            {reads && (
              <button
                type="button"
                className="button"
                data-opens="report:"
                onClick={() => open("report:")}
              >
                {t("Report")}
              </button>
            )}
            {(reads || manages) && (
              <button
                type="button"
                className="button"
                data-opens="rules:"
                onClick={() => open("rules:")}
              >
                {t("Rules")}
              </button>
            )}
          </span>
        </div>
        {stale && <Stale retry={refresh} />}
        {assigned ? (
          options ? (
            <AssignedClaims />
          ) : (
            <p role="status" className="loading">
              {t("Loading expenses…")}
            </p>
          )
        ) : (
          <OwnExpenses
            state={state}
            filtered={Boolean(project || currency || query)}
            filters={{
              ...(!all && monthDays(month)),
              ...(state && { status: state }),
              ...(project && { project_id: project }),
              ...(currency && { currency }),
              ...(query && { q: query }),
            }}
          >
            {(found) => (
              <div className="filters">
                <label className="find">
                  <Icon name="search" size={16} />
                  <input
                    type="search"
                    aria-label={t("Search expenses")}
                    placeholder={t("Search by description or category")}
                    maxLength={160}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                  />
                </label>
                <select
                  className="filter"
                  aria-label={t("Status")}
                  value={state}
                  onChange={({ target }) =>
                    go({ state: target.value as ExpenseState | "" }, true)
                  }
                >
                  <option value="">{t("All states")}</option>
                  {Object.entries(groupLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {t(label)}
                    </option>
                  ))}
                </select>
                {((choices?.length ?? 0) > 0 || project) && (
                  <select
                    className="filter"
                    aria-label={t("Project")}
                    value={project}
                    onChange={({ target }) =>
                      go({ project: target.value }, true)
                    }
                  >
                    <option value="">{t("All projects")}</option>
                    {project && !choices?.some(({ id }) => id === project) && (
                      <option value={project}>
                        {projects.get(project)?.name ??
                          t("Project not available")}
                      </option>
                    )}
                    {choices?.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                )}
                {(found.length > 1 || currency) && (
                  <select
                    className="filter"
                    aria-label={t("Currency")}
                    value={currency}
                    onChange={({ target }) =>
                      go({ currency: target.value }, true)
                    }
                  >
                    <option value="">{t("All currencies")}</option>
                    {[
                      ...new Set([...found, ...(currency ? [currency] : [])]),
                    ].map((code) => (
                      <option key={code}>{code}</option>
                    ))}
                  </select>
                )}
              </div>
            )}
          </OwnExpenses>
        )}
        {reads && !assigned && !all && (
          <BudgetPanel month={month} name={name} />
        )}
      </div>
    </>
  );
}
