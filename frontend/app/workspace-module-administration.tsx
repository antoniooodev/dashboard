import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request, workspaceModuleLabels } from "./model";
import type { WorkspaceModule } from "./model";
import {
  CalendarDays,
  Files,
  FolderKanban,
  ListChecks,
  MessageCircle,
  NotebookPen,
  Receipt,
  Video,
  type IconComponent,
} from "./icons";

const moduleIcons: Record<WorkspaceModule, IconComponent> = {
  calendar: CalendarDays,
  chat: MessageCircle,
  finance: Receipt,
  meetings: Video,
  notes: NotebookPen,
  projects: FolderKanban,
  storage: Files,
  tasks: ListChecks,
};
import { WorkspaceFeatureSettings } from "./workspace-feature-settings";
import { FreshLogin } from "./project-team";

interface ModuleSetting {
  module: WorkspaceModule;
  enabled: boolean;
  revision: number;
  can_enable: boolean;
}

const deactivationMessages: Partial<Record<WorkspaceModule, string>> = {
  projects:
    "Disattivare Progetti sospende anche Attività, Calendario e Riunioni.",
  calendar: "Disattivare Calendario sospende anche Riunioni.",
  storage: "Disattivare File sospende anche gli allegati di Note e Attività.",
};

const activationRequirements: Partial<Record<WorkspaceModule, string>> = {
  calendar: "Richiede Progetti",
  chat: "Richiede il servizio Chat",
  meetings: "Richiede Calendario e il servizio audio e video",
  storage: "Richiede una quota",
  tasks: "Richiede Progetti",
};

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
      setFeedback(saved.enabled ? "Modulo attivato." : "Modulo disattivato.");
      changed();
      await load(signal);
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
        <fieldset className="settings-confirm">
          <legend>
            {pending.enabled ? "Disattivare" : "Attivare"}{" "}
            {workspaceModuleLabels[pending.module]}?
          </legend>
          {pending.enabled && (
            <p>
              {deactivationMessages[pending.module] ??
                "La disattivazione sospende l’accesso al modulo nel workspace."}
            </p>
          )}
          <span className="settings-confirm-actions">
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
          </span>
        </fieldset>
      )}
      {settings?.length ? (
        <ul className="module-grid" aria-label="Moduli configurabili">
          {settings.map((setting) => {
            const Icon = moduleIcons[setting.module];
            const state = setting.enabled
              ? setting.can_enable
                ? "Attivo"
                : "Sospeso"
              : "Disattivato";
            return (
              <li
                key={setting.module}
                className={"module-card" + (setting.enabled ? " on" : "")}
              >
                <span className="module-icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <span className="module-text">
                  <strong>{workspaceModuleLabels[setting.module]}</strong>
                  <span className={"module-state " + state.toLowerCase()}>
                    {state}
                  </span>
                  {!setting.can_enable && (
                    <small>{activationRequirements[setting.module]}</small>
                  )}
                </span>
                <button
                  type="button"
                  className="secondary"
                  aria-label={
                    (setting.enabled ? "Disattiva " : "Attiva ") +
                    workspaceModuleLabels[setting.module]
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
              </li>
            );
          })}
        </ul>
      ) : (
        settings && <p role="status">Nessun modulo configurabile.</p>
      )}
      {settings?.some(({ module }) => module === "projects") && (
        <WorkspaceFeatureSettings path={path + "/features"} changed={changed} />
      )}
    </section>
  );
}
