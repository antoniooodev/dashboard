"use client";
import { useEffect, useRef, useState } from "react";
import { ChevronRight, Plus, X } from "lucide-react";
import { ApiError, request } from "./model";

interface ExpenseFields {
  spent_on: string;
  amount: string;
  currency: string;
  category: string;
  description: string;
}

interface ExpenseDraft extends ExpenseFields {
  id: string;
  revision: number;
  status: "draft";
}

interface ExpenseList {
  items: ExpenseDraft[];
  next: string | null;
  totals: Pick<ExpenseDraft, "currency" | "amount">[];
}

const currencies = Intl.supportedValuesOf("currency");
const dateFormat = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "medium",
  timeZone: "UTC",
});

function formatAmount(amount: string, currency: string) {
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
  draftId,
  today,
  expire,
  close,
  saved,
  refresh,
}: {
  path: string;
  draftId: string | null;
  today: string;
  expire: () => void;
  close: () => void;
  saved: () => void;
  refresh: () => void;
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
    title.current?.focus();
    return () => element?.close();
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
          draft ? { ...fields, revision: draft.revision } : fields,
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
        setError(
          "Controlla la data, il codice valuta e i decimali consentiti per l’importo.",
        );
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
      className="expense-editor"
      ref={dialog}
      aria-labelledby="expense-editor-title"
      onCancel={(event) => {
        event.preventDefault();
        if (canClose) dismiss();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2 id="expense-editor-title" ref={title} tabIndex={-1}>
            {draftId ? "Modifica bozza" : "Nuova spesa"}
          </h2>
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
            onSubmit={(event) => {
              event.preventDefault();
              void save(new FormData(event.currentTarget));
            }}
          >
            <label>
              Data della spesa
              <input
                name="spent_on"
                type="date"
                defaultValue={draft?.spent_on ?? today}
                required
              />
            </label>
            <div className="form-pair">
              <label>
                Importo
                <input
                  name="amount"
                  inputMode="decimal"
                  defaultValue={draft?.amount.replace(".", ",")}
                  maxLength={23}
                  pattern="[0-9]+([.,][0-9]+)?"
                  required
                />
              </label>
              <label>
                Valuta
                <input
                  name="currency"
                  list="expense-currencies"
                  defaultValue={draft?.currency ?? "EUR"}
                  maxLength={3}
                  required
                />
              </label>
            </div>
            <label>
              Categoria
              <input
                name="category"
                defaultValue={draft?.category}
                maxLength={120}
                required
              />
            </label>
            <label>
              Descrizione
              <textarea
                name="description"
                defaultValue={draft?.description}
                rows={3}
                maxLength={2000}
                required
              />
            </label>
            <footer>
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
}: {
  workspace: string;
  today: string;
  expire: () => void;
}) {
  const path = "workspaces/" + workspace + "/finance/expenses";
  const [list, setList] = useState<ExpenseList | null>(null);
  const [filters, setFilters] = useState("");
  const [cursors, setCursors] = useState<string[]>([]);
  const [editor, setEditor] = useState<{ id: string | null } | null>(null);
  const [error, setError] = useState("");
  const [filterError, setFilterError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const before = cursors.at(-1);
  const next = list?.next;
  const query = new URLSearchParams(filters);
  if (before) query.set("before", before);
  const queryString = query.toString();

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

  return (
    <section className="card" aria-labelledby="expense-list-title">
      <header className="card-header">
        <h2 id="expense-list-title" ref={title} tabIndex={-1}>
          Le mie bozze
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
        className="expense-filters"
        aria-label="Filtri delle spese"
        onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const from = String(values.get("from"));
          const to = String(values.get("to"));
          const currency = String(values.get("currency")).trim().toUpperCase();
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
          setFilters(applied.toString());
          setFilterError("");
          setNotice("");
          reload();
        }}
      >
        <label>
          Dal
          <input type="date" name="from" />
        </label>
        <label>
          Al
          <input type="date" name="to" />
        </label>
        <label>
          Valuta del filtro
          <input name="currency" list="expense-currencies" maxLength={3} />
        </label>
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
                  <dd>{formatAmount(total.amount, total.currency)}</dd>
                </div>
              ))}
            </dl>
          )}
          {!list.items.length && (
            <p className="empty">Nessuna bozza per questi filtri.</p>
          )}
          <ul className="list">
            {list.items.map((draft) => (
              <li key={draft.id}>
                <button
                  className="agenda-row"
                  type="button"
                  onClick={() => open(draft.id)}
                >
                  <span className="row-body">
                    <strong>{draft.description}</strong>
                    <small>
                      {dateFormat.format(
                        new Date(draft.spent_on + "T00:00:00Z"),
                      )}{" "}
                      · {draft.category} · Bozza
                    </small>
                  </span>
                  <span className="expense-amount">
                    {formatAmount(draft.amount, draft.currency)}{" "}
                    {draft.currency}
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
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
          path={path}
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
        />
      )}
    </section>
  );
}
