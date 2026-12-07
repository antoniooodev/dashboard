import { useCallback, useEffect, useRef, useState } from "react";
import { Globe } from "lucide-react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface WorkspaceTimezone {
  timezone: string;
  revision: number;
}

const timezones = [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])];

export function WorkspaceTimezoneAdministration({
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
  const path = "workspaces/" + workspace + "/admin/timezone";
  const [setting, setSetting] = useState<WorkspaceTimezone | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(true);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const scope = useRef<AbortController | null>(null);

  const load = useCallback(
    async (signal: AbortSignal) => {
      setBusy(true);
      setError("");
      setFresh(false);
      try {
        const value = await request<WorkspaceTimezone>(path, { signal });
        if (signal.aborted) return;
        setSetting(value);
        setDraft(value.timezone);
      } catch (reason) {
        if (signal.aborted) return;
        setSetting(null);
        if (reason instanceof ApiError && reason.status === 401) expire();
        else if (reason instanceof ApiError && reason.status === 428)
          setFresh(true);
        else if (reason instanceof ApiError && reason.status === 403)
          setError("Gestione del fuso orario non disponibile.");
        else setError("Impossibile caricare il fuso orario.");
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [expire, path],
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

  async function save() {
    const signal = scope.current?.signal;
    if (!signal || !setting || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const value = await request<WorkspaceTimezone>(path, {
        method: "PUT",
        body: JSON.stringify({
          timezone: draft.trim(),
          revision: setting.revision,
        }),
        signal,
      });
      if (signal.aborted) return;
      setSetting(value);
      setDraft(value.timezone);
      setNotice("Fuso orario aggiornato.");
      changed();
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 403) {
        setSetting(null);
        setError("Gestione del fuso orario non disponibile.");
      } else if (reason instanceof ApiError && reason.status === 428) {
        setSetting(null);
        setFresh(true);
      } else if (reason instanceof ApiError && reason.status === 409) {
        await load(signal);
        if (!signal.aborted)
          setNotice(
            "Il fuso orario è cambiato. Verifica il valore aggiornato.",
          );
      } else if (reason instanceof ApiError && reason.status === 400)
        setError("Inserisci un fuso orario IANA, ad esempio Europe/Rome.");
      else setError("Impossibile salvare il fuso orario.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="member-directory"
      aria-label="Impostazioni del fuso orario"
    >
      <h3>Fuso orario di {name}</h3>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {fresh && <FreshLogin membership confirmed={reload} />}
      {!setting && !fresh && busy && (
        <p role="status">Caricamento del fuso orario…</p>
      )}
      {!setting && !fresh && !busy && error && (
        <button type="button" className="secondary" onClick={reload}>
          Riprova
        </button>
      )}
      {setting && (
        <form
          className="settings-group"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="settings-row">
            <span className="settings-label">
              <Globe size={16} aria-hidden="true" />
              <label htmlFor="workspace-timezone">
                Fuso orario del workspace
              </label>
              <small id="workspace-timezone-help">
                Predefinito per i nuovi eventi aziendali con orario.
              </small>
            </span>
            <span className="settings-inline-action">
              <input
                id="workspace-timezone"
                list="workspace-timezone-options"
                value={draft}
                maxLength={80}
                required
                disabled={busy}
                onChange={(event) => setDraft(event.target.value)}
                aria-describedby="workspace-timezone-help"
              />
              <datalist id="workspace-timezone-options">
                {timezones.map((zone) => (
                  <option key={zone} value={zone} />
                ))}
              </datalist>
              <button
                className="primary"
                disabled={
                  busy || !draft.trim() || draft.trim() === setting.timezone
                }
              >
                Salva fuso orario
              </button>
            </span>
          </div>
        </form>
      )}
    </section>
  );
}
