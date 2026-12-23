import { useEffect, useRef, useState } from "react";
import { ApiError, displayDay, request } from "./model";
import { FreshLogin } from "./project-team";

const labels = {
  logged: "Registrato",
  submitted: "In approvazione",
  approved: "Approvato",
  rejected: "Respinto",
};
type Decision = "approved" | "rejected";
interface WorkLogPage {
  entries: {
    id: string;
    worked_on: string;
    minutes: number;
    own: boolean;
    author: string | null;
    status: keyof typeof labels;
    can_decide: boolean;
  }[];
  next: string | null;
  can_log: boolean;
  can_submit: boolean;
  today: string;
}

export function TaskWorkLogs({
  path,
  expire,
  refresh,
}: {
  path: string;
  expire: () => void;
  refresh: number;
}) {
  const expanded = true;
  const [data, setData] = useState<WorkLogPage | null>(null);
  const [cursors, setCursors] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const [problem, setProblem] = useState(0);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const scope = useRef<AbortController | null>(null);
  const receipt = useRef<{ body: string; key: string } | null>(null);
  const after = cursors.at(-1);
  const base = path + "/work-logs";

  useEffect(() => {
    const abort = new AbortController();
    scope.current = abort;
    return () => abort.abort();
  }, [base]);

  useEffect(() => {
    if (!expanded) return;
    const abort = new AbortController();
    setData(null);
    request<WorkLogPage>(base + (after ? "?after=" + after : ""), {
      signal: abort.signal,
    }).then(
      (data) => {
        if (abort.signal.aborted) return;
        setData(data);
        setProblem(0);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setProblem(reason instanceof ApiError ? reason.status : 500);
      },
    );
    return () => abort.abort();
  }, [expanded, base, after, expire, reload, refresh]);

  async function save(
    route: string,
    options: RequestInit,
    success: string,
    reset?: () => void,
  ) {
    const signal = scope.current?.signal;
    if (busy || !signal) return;
    setBusy(true);
    setProblem(0);
    setFeedback("");
    try {
      await request(route, { ...options, signal });
      if (signal.aborted) return;
      reset?.();
      setFeedback(success);
      setReload((value) => value + 1);
    } catch (reason) {
      if (signal.aborted) return;
      const status = reason instanceof ApiError ? reason.status : 500;
      if (status === 401) expire();
      else setProblem(status);
      if (status === 403 || status === 404) setData(null);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function decide(id: string, decision: Decision) {
    return save(
      `${base}/${id}/decision`,
      {
        method: "PUT",
        body: JSON.stringify({ decision }),
      },
      decision === "approved" ? "Voce approvata." : "Voce respinta.",
    );
  }

  const body = (
    <>
      {expanded && data && (
        <>
          {data.can_log && (
            <form
              className="work-log-form"
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const fields = new FormData(form);
                const body = JSON.stringify({
                  worked_on: fields.get("worked_on"),
                  minutes: Number(fields.get("minutes")),
                  submit: fields.has("submit"),
                });
                if (receipt.current?.body !== body)
                  receipt.current = { body, key: crypto.randomUUID() };
                void save(
                  base,
                  {
                    method: "POST",
                    body,
                    headers: { "Idempotency-Key": receipt.current.key },
                  },
                  fields.has("submit")
                    ? "Tempo inviato per approvazione."
                    : "Tempo registrato.",
                  () => {
                    receipt.current = null;
                    form.reset();
                    setCursors([]);
                  },
                );
              }}
            >
              <fieldset disabled={busy}>
                <legend>Registra tempo</legend>
                <label>
                  Giorno
                  <input
                    type="date"
                    name="worked_on"
                    required
                    max={data.today}
                    defaultValue={data.today}
                  />
                </label>
                <label>
                  Minuti lavorati
                  <input
                    name="minutes"
                    type="number"
                    min="1"
                    max="1440"
                    required
                  />
                </label>
                {data.can_submit && (
                  <label className="work-log-submit">
                    <input type="checkbox" name="submit" /> Invia per
                    approvazione
                  </label>
                )}
                <button className="secondary" type="submit">
                  Registra tempo
                </button>
              </fieldset>
            </form>
          )}
          {data.entries.length === 0 ? (
            <p className="empty">Nessuna registrazione visibile.</p>
          ) : (
            <ul className="list work-log-list">
              {data.entries.map((entry) => (
                <li key={entry.id} className="project-team-row">
                  <div className="row-body">
                    <strong>
                      {entry.minutes} min · {displayDay(entry.worked_on)}
                    </strong>
                    <small>
                      {entry.own ? "Tu" : (entry.author ?? "Ex membro")} ·{" "}
                      {labels[entry.status]}
                    </small>
                  </div>
                  {entry.can_decide && (
                    <div className="platform-governance-actions">
                      <button
                        className="secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => void decide(entry.id, "approved")}
                      >
                        Approva
                      </button>
                      <button
                        className="secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => void decide(entry.id, "rejected")}
                      >
                        Respingi
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {(after || data.next) && (
            <div
              className="toolbar"
              role="group"
              aria-label="Pagine delle ore lavorate"
            >
              <button
                type="button"
                className="secondary"
                disabled={busy || !after}
                onClick={() => setCursors(cursors.slice(0, -1))}
              >
                Precedenti
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy || !data.next}
                onClick={() => {
                  if (data.next) setCursors([...cursors, data.next]);
                }}
              >
                Successive
              </button>
            </div>
          )}
        </>
      )}
      {expanded && !data && !problem && (
        <p role="status">Caricamento delle registrazioni…</p>
      )}
      {expanded && feedback && <p role="status">{feedback}</p>}
      {expanded && problem === 428 ? (
        <FreshLogin
          membership
          newTab
          confirmed={() => setProblem(0)}
          description="Conferma l’accesso prima di registrare una decisione."
        />
      ) : (
        expanded &&
        problem !== 0 && (
          <p role="alert">
            {problem === 409
              ? "La registrazione è cambiata. Ricarica l’elenco."
              : "Operazione sulle ore lavorate non disponibile."}{" "}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setCursors([]);
                setReload((value) => value + 1);
              }}
            >
              Ricarica
            </button>
          </p>
        )
      )}
    </>
  );
  return <div className="task-tab-panel">{body}</div>;
}
