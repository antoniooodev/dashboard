import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface PublisherState {
  enabled: boolean;
  revision: number;
}

interface Publisher extends PublisherState {
  id: string;
  name: string;
  eligible: boolean;
}

interface PublisherPage {
  members: Publisher[];
  next: string | null;
}

export function CalendarPublisherAdministration({
  workspace,
  name,
  expire,
}: {
  workspace: string;
  name: string;
  expire: () => void;
}) {
  const path = "workspaces/" + workspace + "/admin/calendar-publishers";
  const scope = useRef<AbortController | null>(null);
  const [page, setPage] = useState<PublisherPage | null>(null);
  const [pending, setPending] = useState<Publisher | null>(null);
  const [busy, setBusy] = useState(true);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  const load = useCallback(
    async (signal: AbortSignal, after?: string | null) => {
      setBusy(true);
      setError("");
      try {
        const result = await request<PublisherPage>(
          path + (after ? "?after=" + encodeURIComponent(after) : ""),
          { signal },
        );
        if (signal.aborted) return;
        setFresh(false);
        setPage((previous) => ({
          next: result.next,
          members:
            after && previous
              ? [...previous.members, ...result.members]
              : result.members,
        }));
      } catch (error) {
        if (signal.aborted) return;
        setPage(null);
        if (error instanceof ApiError && error.status === 401) expire();
        else if (error instanceof ApiError && error.status === 428)
          setFresh(true);
        else if (error instanceof ApiError && error.status === 403)
          setError(
            "Accesso alla gestione della pubblicazione non disponibile.",
          );
        else setError("Impossibile caricare i permessi di pubblicazione.");
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [path, expire],
  );

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function save(member: Publisher) {
    const signal = scope.current?.signal;
    if (!signal || busy) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const saved = await request<PublisherState>(path + "/" + member.id, {
        method: "PUT",
        body: JSON.stringify({
          enabled: !member.enabled,
          revision: member.revision,
        }),
        signal,
      });
      if (signal.aborted) return;
      setPending(null);
      setPage(
        (current) =>
          current && {
            ...current,
            members: current.members.map((row) =>
              row.id === member.id ? { ...row, ...saved } : row,
            ),
          },
      );
      setFeedback(
        saved.enabled ? "Pubblicazione abilitata." : "Pubblicazione revocata.",
      );
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) expire();
      else if (error instanceof ApiError && error.status === 428) {
        setPending(null);
        setPage(null);
        setFresh(true);
      } else if (
        error instanceof ApiError &&
        (error.status === 403 || error.status === 409)
      ) {
        setPending(null);
        await load(signal);
        if (!signal.aborted)
          setFeedback(
            "I permessi sono cambiati. Verifica l’elenco aggiornato.",
          );
      } else {
        setError("Impossibile salvare la modifica.");
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="member-directory"
      aria-label="Gestione pubblicazione eventi"
    >
      <h3>Pubblicazione eventi di {name}</h3>
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}
      {fresh && (
        <FreshLogin
          membership
          confirmed={() => scope.current && void load(scope.current.signal)}
        />
      )}
      {!page && !fresh && busy && (
        <p role="status">Caricamento dei permessi…</p>
      )}
      {!page && !fresh && !busy && error && (
        <button
          className="secondary"
          type="button"
          onClick={() => scope.current && void load(scope.current.signal)}
        >
          Riprova
        </button>
      )}
      {pending && (
        <fieldset className="settings-confirm">
          <legend>
            {pending.enabled
              ? "Revocare la pubblicazione"
              : "Abilitare la pubblicazione"}{" "}
            per {pending.name}?
          </legend>
          {pending.enabled && (
            <p>
              Gli eventi pubblicati restano in calendario. Il membro perde il
              permesso di pubblicare, modificare o annullare i propri eventi
              aziendali.
            </p>
          )}
          <span className="settings-confirm-actions">
            <button
              type="button"
              className={pending.enabled ? "danger" : "primary"}
              disabled={busy}
              onClick={() => void save(pending)}
            >
              {pending.enabled ? "Conferma revoca" : "Conferma abilitazione"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setPending(null);
                setError("");
              }}
            >
              Annulla
            </button>
          </span>
        </fieldset>
      )}
      {page?.members.length ? (
        <ul
          className="people-list publisher-list"
          aria-label="Membri con pubblicazione gestibile"
        >
          {page.members.map((member) => (
            <li key={member.id} className="person-row">
              <span className="person-initials" aria-hidden="true">
                {member.name
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((part) => [...part][0])
                  .join("")
                  .toUpperCase()}
              </span>
              <span className="person-name">
                {member.name}
                {!member.eligible && <small> · Membro inattivo</small>}
              </span>
              <span
                className={"module-state " + (member.enabled ? "attivo" : "")}
              >
                {member.enabled ? "Abilitata" : "Disabilitata"}
              </span>
              {(member.eligible || member.enabled) && (
                <button
                  type="button"
                  className="secondary"
                  aria-label={
                    (member.enabled
                      ? "Revoca pubblicazione a "
                      : "Abilita pubblicazione per ") + member.name
                  }
                  disabled={busy || pending !== null}
                  onClick={() => {
                    setFeedback("");
                    setError("");
                    setPending(member);
                  }}
                >
                  {member.enabled ? "Revoca" : "Abilita"}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        page && <p role="status">Nessun altro membro gestibile.</p>
      )}
      {page?.next && (
        <button
          type="button"
          className="secondary"
          disabled={busy || pending !== null}
          onClick={() =>
            scope.current && void load(scope.current.signal, page.next)
          }
        >
          Mostra altri membri
        </button>
      )}
    </section>
  );
}
