"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  CalendarDays,
  ChevronRight,
  CircleDot,
  Coins,
  FolderKanban,
  Plus,
  Tag,
  X,
} from "./icons";
import { PropertyChip, SearchField } from "./composer-ui";
import { ApiError, request } from "./model";
import {
  claimStatus,
  ExpenseApprovalQueue,
  ExpenseClaimDialog,
} from "./expense-claims";
import type { ClaimOptions, ClaimSummary, ClaimTarget } from "./expense-claims";
import { ExpenseReport } from "./expense-report";
import { RecurringExpenses } from "./recurring-expenses";
import {
  FinanceCategorySettings,
  type FinanceCategories,
} from "./finance-categories";

interface ExpenseFields {
  spent_on: string;
  amount: string;
  currency: string;
  category: string;
  description: string;
}

interface ExpenseProject {
  id: string;
  name: string;
}

interface ExpenseDraft extends ExpenseFields {
  id: string;
  project?: ExpenseProject;
  revision: number;
  status: "draft";
  claim?: ClaimSummary;
}

interface ExpenseList {
  items: ExpenseDraft[];
  next: string | null;
  totals: Pick<ExpenseDraft, "currency" | "amount">[];
}

const currencies = Intl.supportedValuesOf("currency");
const defaultCategories = [
  "Viaggi",
  "Alloggio",
  "Vitto",
  "Materiali",
  "Software",
  "Formazione",
];
const dateFormat = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export function formatExpenseAmount(amount: string, currency: string) {
  const [whole, decimal = ""] = amount.split(".");
  const integer = BigInt(whole).toLocaleString("it-IT");
  const fractionDigits = new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency,
  }).resolvedOptions().minimumFractionDigits;
  const fraction = decimal.padEnd(fractionDigits ?? 0, "0");
  return fraction ? integer + "," + fraction : integer;
}

function ExpenseEditor({
  path,
  projects,
  categories,
  draftId,
  today,
  expire,
  close,
  saved,
  refresh,
  composer,
}: {
  path: string;
  projects: ExpenseProject[];
  categories: string[];
  draftId: string | null;
  today: string;
  expire: () => void;
  close: () => void;
  saved: () => void;
  refresh: () => void;
  /** Composer type tabs, shown when creating a new expense. */
  composer?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const scope = useRef<AbortController | null>(null);
  const key = useRef<string | null>(null);
  const [draft, setDraft] = useState<ExpenseDraft | null>(null);
  const [load, setLoad] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const detail = draftId ? path + "/" + draftId : path;
  const canClose = !busy || Boolean(draftId && !draft);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    const amount = element?.querySelector<HTMLInputElement>(
      'input[name="amount"]',
    );
    // The Composer starts on the amount; editing keeps the heading focus.
    if (composer && !draftId && amount) amount.focus();
    else title.current?.focus();
    return () => element?.close();
    // Focus is decided once, when the editor opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    if (draftId) {
      setBusy(true);
      setError("");
      request<ExpenseDraft>(detail, { signal: controller.signal })
        .then(
          (item) => {
            if (controller.signal.aborted) return;
            setDraft(item);
            setConflict(false);
          },
          (reason) => {
            if (controller.signal.aborted) return;
            setDraft(null);
            if (reason instanceof ApiError && reason.status === 401) expire();
            else setError("Bozza non disponibile.");
          },
        )
        .finally(() => {
          if (!controller.signal.aborted) setBusy(false);
        });
    }
    return () => controller.abort();
  }, [detail, draftId, expire, load]);

  async function save(data: FormData) {
    const signal = scope.current?.signal;
    if (!signal || busy) return;
    const fields: ExpenseFields = {
      spent_on: String(data.get("spent_on")),
      amount: String(data.get("amount")).trim().replace(",", "."),
      currency: String(data.get("currency")).trim().toUpperCase(),
      category: String(data.get("category")).trim(),
      description: String(data.get("description")).trim(),
    };
    const project = data.get("project_id");
    const projectId = project ? String(project) : null;
    const projectChange =
      project !== null && projectId !== (draft?.project?.id ?? null)
        ? { project_id: projectId }
        : {};
    let headers: HeadersInit | undefined;
    if (!draft) {
      key.current ??= crypto.randomUUID();
      headers = { "Idempotency-Key": key.current };
    }
    setBusy(true);
    setError("");
    try {
      await request(detail, {
        method: draft ? "PUT" : "POST",
        headers,
        body: JSON.stringify(
          draft
            ? { ...fields, ...projectChange, revision: draft.revision }
            : { ...fields, ...projectChange },
        ),
        signal,
      });
      if (!signal.aborted) {
        dialog.current?.close();
        saved();
      }
    } catch (reason) {
      if (signal.aborted) return;
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 401) expire();
      else if (status === 409) {
        setConflict(true);
        setError(
          draft
            ? "La bozza è cambiata. Carica la versione aggiornata per continuare."
            : "La bozza potrebbe essere già stata salvata. Controlla l’elenco delle spese.",
        );
        if (!draft) refresh();
      } else if (status === 400)
        setError("Verifica data, valuta, importo e progetto.");
      else if (status === 403 || status === 404) {
        setDraft(null);
        setError("Bozza non disponibile.");
        refresh();
      } else setError("Impossibile salvare la bozza. Riprova.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function dismiss() {
    dialog.current?.close();
    close();
  }

  return (
    <dialog
      className={
        composer && !draftId
          ? "expense-editor dialog-top dialog-composer"
          : "expense-editor"
      }
      ref={dialog}
      aria-labelledby="expense-editor-title"
      onCancel={(event) => {
        event.preventDefault();
        if (canClose) dismiss();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
        const form = dialog.current?.querySelector("form");
        if (!form) return;
        event.preventDefault();
        form.requestSubmit();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2
            id="expense-editor-title"
            ref={title}
            tabIndex={-1}
            className={composer && !draftId ? "visually-hidden" : undefined}
          >
            {draftId ? "Modifica bozza" : "Nuova spesa"}
          </h2>
          {!draftId && composer}
          <button
            className="icon-btn"
            type="button"
            onClick={dismiss}
            aria-label="Chiudi"
            disabled={!canClose}
          >
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        {error && <p role="alert">{error}</p>}
        {draftId && !draft && busy && <p role="status">Caricamento bozza…</p>}
        {(draft || !draftId) && (
          <form
            key={draft?.revision}
            className="composer-form"
            onSubmit={(event) => {
              event.preventDefault();
              void save(new FormData(event.currentTarget));
            }}
          >
            <div className="composer-amount-row">
              <label className="composer-title composer-amount">
                <span className="visually-hidden">Importo</span>
                <input
                  name="amount"
                  inputMode="decimal"
                  placeholder="0,00"
                  defaultValue={draft?.amount.replace(".", ",")}
                  maxLength={23}
                  pattern="[0-9]+([.,][0-9]+)?"
                  required
                />
              </label>
              <label className="pchip pchip-text pchip-currency">
                <span className="visually-hidden">Valuta</span>
                <input
                  name="currency"
                  list="expense-currencies"
                  defaultValue={draft?.currency ?? "EUR"}
                  maxLength={3}
                  required
                />
              </label>
            </div>
            <label className="composer-body">
              <span className="visually-hidden">Descrizione</span>
              <textarea
                name="description"
                defaultValue={draft?.description}
                rows={2}
                maxLength={2000}
                required
                placeholder="Per cosa? Per esempio, treno Milano–Roma"
              />
            </label>
            <PropertyChip icon={<CalendarDays />} label="Data della spesa">
              <input
                name="spent_on"
                type="date"
                defaultValue={draft?.spent_on ?? today}
                required
              />
            </PropertyChip>
            <label className="pchip pchip-text">
              <span className="pchip-icon" aria-hidden="true">
                <Tag />
              </span>
              <span className="visually-hidden">Categoria</span>
              <input
                name="category"
                defaultValue={draft?.category}
                maxLength={120}
                required
                placeholder="Categoria"
                list="expense-categories"
              />
            </label>
            <datalist id="expense-categories">
              {(categories.length ? categories : defaultCategories).map(
                (category) => (
                  <option key={category} value={category} />
                ),
              )}
            </datalist>
            {projects.length > 0 && (
              <PropertyChip
                icon={<FolderKanban />}
                label="Progetto"
                placeholder="Nessun progetto"
              >
                <select
                  name="project_id"
                  defaultValue={draft?.project?.id ?? ""}
                >
                  <option value="">Nessun progetto</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </PropertyChip>
            )}
            <footer>
              <span className="composer-footnote">
                Le bozze restano solo tue finché non le invii.
              </span>
              {draftId && conflict && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setLoad((n) => n + 1)}
                >
                  Ricarica bozza
                </button>
              )}
              <button className="primary" disabled={busy || conflict}>
                Salva bozza
              </button>
            </footer>
          </form>
        )}
      </div>
    </dialog>
  );
}

export function Expenses({
  workspace,
  today,
  expire,
  startWithNewDraft,
  startProject,
  requestedClaim,
  composerTabs,
}: {
  workspace: string;
  today: string;
  expire: () => void;
  /** Composer type tabs for a new expense; receives the editor close. */
  composerTabs?: (closeEditor: () => void) => ReactNode;
  startWithNewDraft: boolean;
  startProject: string;
  requestedClaim: { id: string } | null;
}) {
  const path = "workspaces/" + workspace + "/finance/expenses";
  const [list, setList] = useState<ExpenseList | null>(null);
  const [projects, setProjects] = useState<ExpenseProject[]>([]);
  const [claimOptions, setClaimOptions] = useState<ClaimOptions | null>(null);
  const [categoryPolicy, setCategoryPolicy] =
    useState<FinanceCategories | null>(null);
  const [filters, setFilters] = useState(() =>
    startProject
      ? new URLSearchParams({ project_id: startProject }).toString()
      : "",
  );
  const [projectFilter, setProjectFilter] = useState(startProject);
  const [cursors, setCursors] = useState<string[]>([]);
  const [editor, setEditor] = useState<{ id: string | null } | null>(
    startWithNewDraft ? { id: null } : null,
  );
  const [claimTarget, setClaimTarget] = useState<ClaimTarget | null>(null);
  const [error, setError] = useState("");
  const [filterError, setFilterError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const claimOpener = useRef<HTMLElement | null>(null);
  const before = cursors.at(-1);
  const next = list?.next;
  const query = new URLSearchParams(filters);
  if (before) query.set("before", before);
  const queryString = query.toString();

  useEffect(() => {
    if (!requestedClaim) return;
    claimOpener.current = null;
    setEditor(null);
    setClaimTarget({ kind: "claim", id: requestedClaim.id });
  }, [requestedClaim]);

  useEffect(() => {
    const controller = new AbortController();
    request<ExpenseProject[]>(path + "/project-options", {
      signal: controller.signal,
    }).then(
      (items) => {
        if (!controller.signal.aborted) setProjects(items);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        setProjects([]);
        if (reason instanceof ApiError && reason.status === 401) expire();
      },
    );
    return () => controller.abort();
  }, [expire, path, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    request<ClaimOptions>(path + "/claim-options", {
      signal: controller.signal,
    }).then(
      (options) => {
        if (!controller.signal.aborted) setClaimOptions(options);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        setClaimOptions(null);
        if (reason instanceof ApiError && reason.status === 401) expire();
      },
    );
    request<FinanceCategories>(path + "/categories", {
      signal: controller.signal,
    }).then(
      (policy) => {
        if (!controller.signal.aborted) setCategoryPolicy(policy);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        setCategoryPolicy(null);
        if (reason instanceof ApiError && reason.status === 401) expire();
      },
    );
    return () => controller.abort();
  }, [expire, path, refresh]);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setList(null);
    request<ExpenseList>(path + "?" + queryString, {
      signal: controller.signal,
    }).then(
      (result) => {
        if (!controller.signal.aborted) setList(result);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Elenco delle spese non disponibile.");
      },
    );
    return () => controller.abort();
  }, [expire, path, queryString, refresh]);

  function reload() {
    setCursors([]);
    setRefresh((n) => n + 1);
  }

  function open(id: string | null) {
    setNotice("");
    setEditor({ id });
  }

  function openClaim(target: ClaimTarget, opener = document.activeElement) {
    claimOpener.current = opener instanceof HTMLElement ? opener : null;
    setNotice("");
    setClaimTarget(target);
  }

  return (
    <>
      <section className="card" aria-labelledby="expense-list-title">
        <header className="card-header">
          <h2 id="expense-list-title" ref={title} tabIndex={-1}>
            {claimOptions?.enabled || list?.items.some((item) => item.claim)
              ? "Le mie spese"
              : "Le mie bozze"}
          </h2>
          <button className="primary" onClick={() => open(null)}>
            <Plus size={17} aria-hidden="true" /> Nuova spesa
          </button>
        </header>
        <datalist id="expense-currencies">
          {currencies.map((currency) => (
            <option key={currency} value={currency} />
          ))}
        </datalist>
        <form
          className="expense-filters filter-bar"
          aria-label="Filtri delle spese"
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const from = String(values.get("from"));
            const to = String(values.get("to"));
            const currency = String(values.get("currency"))
              .trim()
              .toUpperCase();
            const project = values.get("project_id");
            const status = values.get("status");
            const search = String(values.get("q")).trim();
            if (
              (from && to && from > to) ||
              (currency && !currencies.includes(currency))
            ) {
              setFilterError(
                "Verifica l’intervallo delle date e il codice valuta.",
              );
              return;
            }
            const applied = new URLSearchParams();
            if (from) applied.set("from", from);
            if (to) applied.set("to", to);
            if (currency) applied.set("currency", currency);
            if (project) applied.set("project_id", String(project));
            if (status) applied.set("status", String(status));
            if (search) applied.set("q", search);
            setFilters(applied.toString());
            setFilterError("");
            setNotice("");
            reload();
          }}
        >
          <SearchField
            label="Categoria o descrizione"
            placeholder="Cerca per categoria o descrizione"
            name="q"
            maxLength={160}
          />
          <PropertyChip icon={<CalendarDays />} label="Dal" placeholder="Dal">
            <input type="date" name="from" />
          </PropertyChip>
          <PropertyChip icon={<CalendarDays />} label="Al" placeholder="Al">
            <input type="date" name="to" />
          </PropertyChip>
          <label className="pchip pchip-text pchip-currency">
            <span className="pchip-icon" aria-hidden="true">
              <Coins />
            </span>
            <span className="visually-hidden">Valuta del filtro</span>
            <input
              name="currency"
              list="expense-currencies"
              maxLength={3}
              placeholder="Valuta"
            />
          </label>
          {(projects.length > 0 || query.has("project_id")) && (
            <PropertyChip
              icon={<FolderKanban />}
              label="Progetto del filtro"
              placeholder="Tutti i progetti"
            >
              <select
                name="project_id"
                value={projectFilter}
                onChange={(event) => setProjectFilter(event.target.value)}
              >
                <option value="">Tutti i progetti</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </PropertyChip>
          )}
          {(claimOptions?.enabled ||
            list?.items.some((item) => item.claim) ||
            query.has("status")) && (
            <PropertyChip
              icon={<CircleDot />}
              label="Stato della spesa"
              placeholder="Tutti gli stati"
            >
              <select name="status" defaultValue={query.get("status") ?? ""}>
                <option value="">Tutti gli stati</option>
                <option value="draft">Bozza</option>
                {Object.entries(claimStatus).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </PropertyChip>
          )}
          <button className="secondary">Applica filtri</button>
        </form>
        {filterError && <p role="alert">{filterError}</p>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        {!list && !error && !notice && <p role="status">Caricamento spese…</p>}
        {list && (
          <>
            {list.totals.length > 0 && (
              <dl className="expense-totals" aria-label="Totali per valuta">
                {list.totals.map((total) => (
                  <div key={total.currency}>
                    <dt>{total.currency}</dt>
                    <dd>{formatExpenseAmount(total.amount, total.currency)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {!list.items.length && (
              <p className="empty">
                {claimOptions?.enabled
                  ? "Nessuna spesa per questi filtri."
                  : "Nessuna bozza per questi filtri."}
              </p>
            )}
            <ul className="list">
              {list.items.map((draft) => (
                <li
                  key={draft.id}
                  className={
                    claimOptions?.enabled && !draft.claim
                      ? "project-team-row expense-workflow-row"
                      : undefined
                  }
                >
                  <button
                    className="agenda-row"
                    type="button"
                    onClick={(event) =>
                      draft.claim
                        ? openClaim(
                            { kind: "claim", id: draft.id },
                            event.currentTarget,
                          )
                        : open(draft.id)
                    }
                  >
                    <span className="row-body">
                      <strong>{draft.description}</strong>
                      <small>
                        {dateFormat.format(
                          new Date(draft.spent_on + "T00:00:00Z"),
                        )}{" "}
                        · {draft.category} ·{" "}
                        {draft.claim
                          ? claimStatus[draft.claim.status]
                          : "Bozza"}
                        {draft.project && " · " + draft.project.name}
                      </small>
                    </span>
                    <ExpenseProgress status={draft.claim?.status} />
                    <span className="expense-amount">
                      {formatExpenseAmount(draft.amount, draft.currency)}{" "}
                      {draft.currency}
                    </span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                  {claimOptions?.enabled && !draft.claim && (
                    <button
                      type="button"
                      className="secondary"
                      aria-label={"Richiedi rimborso per " + draft.description}
                      onClick={(event) =>
                        openClaim({ kind: "draft", draft }, event.currentTarget)
                      }
                    >
                      Richiedi rimborso
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {(before || next) && (
              <div className="expense-pagination">
                {before && (
                  <button
                    className="secondary"
                    onClick={() => {
                      title.current?.focus();
                      setCursors((values) => values.slice(0, -1));
                    }}
                  >
                    Pagina precedente
                  </button>
                )}
                {next && (
                  <button
                    className="secondary"
                    onClick={() => {
                      title.current?.focus();
                      setCursors((values) => [...values, next]);
                    }}
                  >
                    Pagina successiva
                  </button>
                )}
              </div>
            )}
          </>
        )}
        {editor && (
          <ExpenseEditor
            categories={categoryPolicy?.categories ?? []}
            path={path}
            projects={projects}
            draftId={editor.id}
            today={today}
            expire={expire}
            close={() => {
              setEditor(null);
              title.current?.focus();
            }}
            refresh={reload}
            saved={() => {
              title.current?.focus();
              setEditor(null);
              setNotice("Bozza salvata.");
              reload();
            }}
            composer={composerTabs?.(() => setEditor(null))}
          />
        )}
      </section>
      {claimOptions?.can_review && (
        <ExpenseApprovalQueue
          expire={expire}
          formatMoney={formatExpenseAmount}
          open={(id) => openClaim({ kind: "claim", id })}
          path={path}
          revision={refresh}
        />
      )}
      {categoryPolicy?.can_manage && (
        <FinanceCategorySettings
          path={path + "/categories"}
          policy={categoryPolicy}
          updated={setCategoryPolicy}
          reload={reload}
          expire={expire}
        />
      )}
      <ExpenseReport
        path={path}
        today={today}
        expire={expire}
        formatMoney={formatExpenseAmount}
        refresh={refresh}
      />
      <RecurringExpenses
        path={path + "/recurring"}
        today={today}
        categories={categoryPolicy?.categories ?? []}
        expire={expire}
        changed={reload}
        formatMoney={formatExpenseAmount}
      />
      {claimTarget && (
        <ExpenseClaimDialog
          key={
            claimTarget.kind === "claim" ? claimTarget.id : claimTarget.draft.id
          }
          expire={expire}
          options={claimOptions}
          categories={categoryPolicy?.categories ?? []}
          path={path}
          target={claimTarget}
          formatMoney={formatExpenseAmount}
          close={() => {
            setClaimTarget(null);
            requestAnimationFrame(() => {
              const destination = claimOpener.current?.isConnected
                ? claimOpener.current
                : title.current;
              destination?.focus();
            });
          }}
          changed={(message) => {
            setNotice(message);
            reload();
          }}
          openSuccessor={({ id, has_claim }) => {
            if (has_claim) {
              setClaimTarget({ kind: "claim", id });
              return;
            }
            setClaimTarget(null);
            open(id);
            reload();
          }}
        />
      )}
    </>
  );
}

const expenseSteps = ["draft", "submitted", "approved", "reimbursed"];

/**
 * Four-step track from draft to reimbursement. Decorative: the row text
 * already states the status.
 */
function ExpenseProgress({ status }: { status?: string }) {
  const stopped = status === "rejected" || status === "cancelled";
  const reached = stopped ? 2 : expenseSteps.indexOf(status ?? "draft") + 1;
  return (
    <span
      className="expense-progress"
      data-status={status ?? "draft"}
      aria-hidden="true"
    >
      {expenseSteps.map((step, index) => (
        <i key={step} data-on={index < reached || undefined} />
      ))}
    </span>
  );
}
