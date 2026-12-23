"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ApiError, request, type WorkspaceBranding } from "./model";
import { FreshLogin } from "./project-team";
import { WorkspaceLogoSettings } from "./workspace-logo-settings";

type Settings = WorkspaceBranding & { revision: number };

export function WorkspaceBrandingSettings({
  workspace,
}: {
  workspace: string;
}) {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [monogram, setMonogram] = useState("");
  const [palette, setPalette] = useState("");
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const scope = useRef<AbortController>(null);
  const paletteLabel = useId();
  const monogramHelp = useId();
  const path = "platform/workspaces/" + workspace + "/branding";

  function apply(value: Settings) {
    setSettings(value);
    setMonogram(value.monogram ?? "");
    setPalette(value.palette ?? "");
  }

  function restart() {
    setBusy(false);
    setSettings(null);
    setError("");
    setFresh(false);
    setAttempt((value) => value + 1);
  }

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    scope.current = abort;
    request<Settings>(path, { signal: abort.signal }).then(
      (value) => {
        if (!abort.signal.aborted) apply(value);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 428) setFresh(true);
        else setError("Impossibile caricare l’aspetto del workspace.");
      },
    );
    return () => abort.abort();
  }, [open, path, attempt]);

  async function save() {
    const signal = scope.current?.signal;
    if (!settings || !signal || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const value = await request<Settings>(path, {
        method: "PUT",
        signal,
        body: JSON.stringify({
          revision: settings.revision,
          palette: palette || null,
          monogram: monogram || null,
        }),
      });
      if (!signal.aborted) {
        apply(value);
        setNotice("Aspetto del workspace aggiornato.");
      }
    } catch (reason) {
      if (signal.aborted) return;
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 428 || status === 409) {
        setSettings(null);
        if (status === 428) setFresh(true);
        else setError("L’aspetto è cambiato. Ricarica le impostazioni.");
      } else setError("Impossibile salvare l’aspetto del workspace.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <details
      className="settings-group"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) restart();
      }}
    >
      <summary>Aspetto del workspace</summary>
      <form
        aria-label="Aspetto del workspace"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={busy || !settings}>
          <label>
            Monogramma
            <input
              aria-describedby={monogramHelp}
              maxLength={3}
              pattern="[A-Z0-9]{1,3}"
              value={monogram}
              onChange={(event) =>
                setMonogram(event.target.value.toUpperCase())
              }
            />
          </label>
          <small id={monogramHelp}>
            Fino a tre lettere o cifre. Lascia vuoto per usare l’iniziale del
            workspace.
          </small>
          <label>
            <span id={paletteLabel}>Colore</span>
            <select
              aria-labelledby={paletteLabel}
              value={palette}
              onChange={(event) => setPalette(event.target.value)}
            >
              <option value="">Predefinito</option>
              <option value="iris">Iris</option>
              <option value="blue">Blu</option>
              <option value="teal">Verde petrolio</option>
            </select>
          </label>
          <button type="submit" className="secondary">
            Salva aspetto
          </button>
        </fieldset>
      </form>
      {open && settings && <WorkspaceLogoSettings path={path + "/logo"} />}
      {!settings && !error && !fresh && (
        <p role="status">Caricamento delle impostazioni…</p>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {fresh && (
        <FreshLogin
          membership
          newTab
          confirmed={restart}
          description="Conferma l’accesso per modificare l’aspetto del workspace."
        />
      )}
      {(fresh || error) && !settings && (
        <button type="button" className="secondary" onClick={restart}>
          Ricarica impostazioni
        </button>
      )}
    </details>
  );
}
