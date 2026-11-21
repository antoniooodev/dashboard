import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

const labels = { calendar: "Calendario", notes: "Note" };
interface ModuleSetting {
  module: keyof typeof labels;
  enabled: boolean;
  revision: number;
  can_enable: boolean;
}

export function WorkspaceModuleAdministration({
  workspace,
  name,
  expire,
  changed,
}: {
  workspace: string;
  name: string;
  expire: () => void;
  changed: () => void;
}) {
  const path = "workspaces/" + workspace + "/admin/modules";
  const scope = useRef<AbortController | null>(null);
  const [settings, setSettings] = useState<ModuleSetting[] | null>(null);
  const [pending, setPending] = useState<ModuleSetting | null>(null);
  const [busy, setBusy] = useState(true);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  const load = useCallback(
    async (signal: AbortSignal) => {
      setBusy(true);
      setError("");
      try {
        const result = await request<{ modules: ModuleSetting[] }>(path, {
          signal,
        });
        if (signal.aborted) return;
        setFresh(false);
        setSettings(result.modules);
      } catch (reason) {
        if (signal.aborted) return;
        setSettings(null);
        if (reason instanceof ApiError && reason.status === 401) expire();
        else if (reason instanceof ApiError && reason.status === 428)
          setFresh(true);
        else if (reason instanceof ApiError && reason.status === 403)
          setError("Accesso alla gestione dei moduli non disponibile.");
        else setError("Impossibile caricare i moduli.");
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

  function reload() {
    const signal = scope.current?.signal;
    if (signal) void load(signal);
  }

  async function save(setting: ModuleSetting) {
    const signal = scope.current?.signal;
    if (!signal || busy) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const saved = await request<ModuleSetting>(path + "/" + setting.module, {
        method: "PUT",
        body: JSON.stringify({
          enabled: !setting.enabled,
          revision: setting.revision,
        }),
        signal,
      });
      if (signal.aborted) return;
      setPending(null);
      setSettings(
        (current) =>
          current?.map((row) => (row.module === saved.module ? saved : row)) ??
          null,
      );
      setFeedback(saved.enabled ? "Modulo attivato." : "Modulo disattivato.");
      changed();
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428) {
        setPending(null);
        setSettings(null);
        setFresh(true);
      } else if (
        reason instanceof ApiError &&
        [403, 409, 422].includes(reason.status)
      ) {
        setPending(null);
        await load(signal);
        if (!signal.aborted)
          setFeedback(
            "La configurazione è cambiata. Verifica lo stato dei moduli.",
          );
      } else setError("Impossibile salvare la modifica.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="member-directory" aria-label="Gestione moduli">
      <h3>Moduli di {name}</h3>
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}
      {fresh && <FreshLogin membership confirmed={reload} />}
      {!settings && !fresh && busy && <p role="status">Caricamento moduli…</p>}
      {!settings && !fresh && !busy && error && (
        <button type="button" className="secondary" onClick={reload}>
          Riprova
        </button>
      )}
      {pending && (
        <fieldset>
          <legend>
            {pending.enabled ? "Disattivare" : "Attivare"}{" "}
            {labels[pending.module]}?
          </legend>
          {pending.enabled && (
            <p>La disattivazione sospende l’accesso al modulo nel workspace.</p>
          )}
          <button
            type="button"
            className={pending.enabled ? "danger" : "primary"}
            disabled={busy}
            onClick={() => void save(pending)}
          >
            {pending.enabled
              ? "Conferma disattivazione"
              : "Conferma attivazione"}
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
        </fieldset>
      )}
      {settings?.length ? (
        <table aria-label="Moduli configurabili">
          <thead>
            <tr>
              <th scope="col">Modulo</th>
              <th scope="col">Stato</th>
              <th scope="col">Azioni</th>
            </tr>
          </thead>
          <tbody>
            {settings.map((setting) => (
              <tr key={setting.module}>
                <td>{labels[setting.module]}</td>
                <td>
                  {setting.enabled && setting.can_enable
                    ? "Attivo"
                    : "Disattivato"}
                  {!setting.can_enable && <small>Richiede Progetti</small>}
                </td>
                <td>
                  <button
                    type="button"
                    className="secondary"
                    aria-label={
                      (setting.enabled ? "Disattiva " : "Attiva ") +
                      labels[setting.module]
                    }
                    disabled={
                      busy ||
                      pending !== null ||
                      (!setting.enabled && !setting.can_enable)
                    }
                    onClick={() => {
                      setPending(setting);
                      setFeedback("");
                      setError("");
                    }}
                  >
                    {setting.enabled ? "Disattiva" : "Attiva"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        settings && <p role="status">Nessun modulo configurabile.</p>
      )}
    </section>
  );
}
