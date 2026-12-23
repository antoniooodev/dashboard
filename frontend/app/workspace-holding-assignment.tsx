import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface Holding {
  id: string;
  name: string;
  state: string;
}
interface Association {
  holding: Holding | null;
  linked: boolean;
  can_change: boolean;
  revision: number;
}
interface HoldingPage {
  items: Holding[];
  next: string | null;
}

export function WorkspaceHoldingAssignment({
  workspace,
  close,
}: {
  workspace: { id: string; name: string };
  close: () => void;
}) {
  const path = "platform/workspaces/" + workspace.id + "/holding";
  const [link, setLink] = useState<Association | null>(null);
  const [options, setOptions] = useState<HoldingPage>({
    items: [],
    next: null,
  });
  const [selected, setSelected] = useState("");
  const [state, setState] = useState<"loading" | "ready" | "saving">("loading");
  const [issue, setIssue] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  const controller = useRef<AbortController>(null);
  const legend = useRef<HTMLLegendElement>(null);

  const load = useCallback(async () => {
    const signal = controller.current?.signal;
    if (!signal) return;
    setState("loading");
    setLink(null);
    setIssue(null);
    try {
      const current = await request<Association>(path, { signal });
      const holdings = current.can_change
        ? await request<HoldingPage>("platform/holdings", { signal }).catch(
            (error: unknown) => {
              if (error instanceof ApiError && error.status === 403)
                return { items: [], next: null };
              throw error;
            },
          )
        : { items: [], next: null };
      if (signal.aborted) return;
      setLink(current);
      setSelected(current.holding?.id ?? "");
      setOptions(holdings);
    } catch (error) {
      if (!signal.aborted)
        setIssue(error instanceof ApiError ? error.status : 500);
    } finally {
      if (!signal.aborted) setState("ready");
    }
  }, [path]);

  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    legend.current?.focus();
    void load();
    return () => abort.abort();
  }, [load]);

  async function more() {
    const signal = controller.current?.signal;
    if (!options.next || !signal || state !== "ready") return;
    setState("loading");
    try {
      const result = await request<HoldingPage>(
        "platform/holdings?after=" + encodeURIComponent(options.next),
        { signal },
      );
      if (!signal.aborted)
        setOptions({
          items: [...options.items, ...result.items],
          next: result.next,
        });
    } catch (error) {
      if (!signal.aborted) {
        setLink(null);
        setIssue(error instanceof ApiError ? error.status : 500);
      }
    } finally {
      if (!signal.aborted) setState("ready");
    }
  }

  async function save() {
    const signal = controller.current?.signal;
    if (!signal || !link?.can_change || state !== "ready") return;
    setState("saving");
    setSaved(false);
    setIssue(null);
    try {
      const next = await request<Association>(path, {
        method: "PUT",
        body: JSON.stringify({
          holding_id: selected || null,
          revision: link.revision,
        }),
        signal,
      });
      if (signal.aborted) return;
      setLink(next);
      setSelected(next.holding?.id ?? "");
      setSaved(true);
    } catch (error) {
      if (!signal.aborted) {
        setLink(null);
        setIssue(error instanceof ApiError ? error.status : 500);
      }
    } finally {
      if (!signal.aborted) setState("ready");
    }
  }

  const eligible = options.items.filter(
    (option) => option.state === "active" && option.id !== link?.holding?.id,
  );
  const canChoose = Boolean(
    link?.can_change && (link.holding || eligible.length),
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset aria-busy={state !== "ready"}>
        <legend ref={legend} tabIndex={-1}>
          Holding di {workspace.name}
        </legend>
        {state === "loading" && <p role="status">Caricamento holding…</p>}
        {saved && <p role="status">Collegamento aggiornato.</p>}
        {issue === 428 ? (
          <>
            <FreshLogin
              membership
              newTab
              confirmed={() => void load()}
              description="Conferma l’accesso con autenticazione a più fattori per gestire il collegamento."
            />
            <button
              type="button"
              className="secondary"
              onClick={() => void load()}
            >
              Ricarica dopo la verifica
            </button>
          </>
        ) : (
          issue !== null && (
            <p role="alert">
              {issue === 409
                ? "Il collegamento è cambiato."
                : issue === 422
                  ? "La holding scelta deve essere attiva."
                  : "Il collegamento non è disponibile con i permessi correnti."}{" "}
              <button type="button" onClick={() => void load()}>
                Ricarica
              </button>
            </p>
          )
        )}
        {link && (
          <>
            {!link.can_change && (
              <p>
                Serve una delega sulla holding collegata per modificare il
                collegamento.
              </p>
            )}
            {link.can_change && !canChoose && !options.next && (
              <p>Nessuna holding attiva disponibile.</p>
            )}
            {canChoose && (
              <label>
                Holding associata
                <select
                  value={selected}
                  disabled={state !== "ready"}
                  onChange={(event) => {
                    setSelected(event.target.value);
                    setSaved(false);
                  }}
                >
                  <option value="">Nessuna holding</option>
                  {link.holding && (
                    <option value={link.holding.id}>{link.holding.name}</option>
                  )}
                  {eligible.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {options.next && (
              <button
                type="button"
                className="secondary"
                disabled={state !== "ready"}
                onClick={() => void more()}
              >
                Mostra altre holding
              </button>
            )}
            {canChoose && (
              <button
                className="primary"
                disabled={
                  state !== "ready" || selected === (link.holding?.id ?? "")
                }
              >
                Salva collegamento
              </button>
            )}
          </>
        )}
        <button
          type="button"
          className="secondary"
          disabled={state === "saving"}
          onClick={close}
        >
          Chiudi
        </button>
      </fieldset>
    </form>
  );
}
