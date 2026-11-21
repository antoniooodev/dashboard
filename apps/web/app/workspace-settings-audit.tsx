import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface AuditEventIdentity {
  actor_name: string | null;
  target_name: string | null;
  occurred_at: string;
}

type SettingsEvent = AuditEventIdentity &
  (
    | {
        source: "module";
        change: { module: "calendar" | "notes"; enabled: boolean };
      }
    | { source: "calendar_publisher"; change: { enabled: boolean } }
    | {
        source: "storage_quota";
        change: { previousQuotaBytes: string; quotaBytes: string };
      }
    | {
        source: "timezone";
        change: { previousTimezone: string; timezone: string };
      }
  );

interface AuditPage {
  events: SettingsEvent[];
  next: string | null;
}

const sources = {
  module: "Moduli",
  calendar_publisher: "Pubblicazione eventi",
  storage_quota: "Quota storage",
  timezone: "Fuso orario",
};
const bytes = new Intl.NumberFormat("it-IT");

function describeChange(event: SettingsEvent) {
  switch (event.source) {
    case "module": {
      const { enabled, module } = event.change;
      const name = module === "calendar" ? "Calendario" : "Note";
      return name + (enabled ? " · attivato" : " · disattivato");
    }
    case "calendar_publisher":
      return (
        (event.change.enabled ? "Permesso concesso" : "Permesso revocato") +
        " a " +
        (event.target_name ?? "identità non disponibile")
      );
    case "storage_quota": {
      const { previousQuotaBytes, quotaBytes } = event.change;
      return (
        "Da " +
        bytes.format(BigInt(previousQuotaBytes)) +
        " a " +
        bytes.format(BigInt(quotaBytes)) +
        " byte"
      );
    }
    case "timezone":
      return (
        "Da " + event.change.previousTimezone + " a " + event.change.timezone
      );
  }
}

function SettingsAuditPage({
  path,
  timezone,
  expire,
}: {
  path: string;
  timezone: string;
  expire: () => void;
}) {
  const [page, setPage] = useState<AuditPage | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<"denied" | "fresh" | "unavailable" | null>(
    null,
  );
  const activeRequest = useRef<AbortController | null>(null);
  const load = useCallback(
    async (signal: AbortSignal, before?: string) => {
      setBusy(true);
      setError(null);
      try {
        const query = before ? "&before=" + encodeURIComponent(before) : "";
        const result = await request<AuditPage>(path + query, { signal });
        if (signal.aborted) return;
        setPage((previous) => ({
          events:
            before && previous
              ? [...previous.events, ...result.events]
              : result.events,
          next: result.next,
        }));
      } catch (reason) {
        if (signal.aborted) return;
        setPage(null);
        const status = reason instanceof ApiError ? reason.status : null;
        if (status === 401) expire();
        else if (status === 403) setError("denied");
        else if (status === 428) setError("fresh");
        else setError("unavailable");
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [path, expire],
  );
  useEffect(() => {
    const controller = new AbortController();
    activeRequest.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  function reload() {
    if (activeRequest.current) void load(activeRequest.current.signal);
  }

  if (error === "fresh") return <FreshLogin membership confirmed={reload} />;
  if (error === "denied")
    return (
      <p role="alert">
        Accesso al registro della configurazione non disponibile.
      </p>
    );
  if (error === "unavailable")
    return (
      <div>
        <p role="alert">
          Impossibile caricare il registro della configurazione.
        </p>
        <button type="button" className="secondary" onClick={reload}>
          Riprova
        </button>
      </div>
    );
  if (!page) return <p role="status">Caricamento del registro…</p>;
  if (!page.events.length)
    return <p role="status">Nessun evento di configurazione corrispondente.</p>;

  const clock = new Intl.DateTimeFormat("it-IT", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: timezone,
  });
  return (
    <>
      <table aria-label="Registro delle modifiche di configurazione">
        <thead>
          <tr>
            <th scope="col">Configurazione</th>
            <th scope="col">Modifica</th>
            <th scope="col">Data e ora</th>
          </tr>
        </thead>
        <tbody>
          {page.events.map((event, index) => (
            <tr key={event.occurred_at + ":" + index}>
              <td>{sources[event.source]}</td>
              <td>
                <strong>{describeChange(event)}</strong>
                <small>
                  Da {event.actor_name ?? "identità non disponibile"}
                </small>
              </td>
              <td>
                <time dateTime={event.occurred_at}>
                  {clock.format(new Date(event.occurred_at))}
                </time>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {page.next && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            if (activeRequest.current && page.next)
              void load(activeRequest.current.signal, page.next);
          }}
        >
          {busy ? "Caricamento del registro…" : "Mostra eventi precedenti"}
        </button>
      )}
    </>
  );
}

export function WorkspaceSettingsAudit({
  workspace,
  name,
  timezone,
  expire,
}: {
  workspace: string;
  name: string;
  timezone: string;
  expire: () => void;
}) {
  const [source, setSource] = useState("all");
  const path =
    "workspaces/" +
    workspace +
    "/admin/settings-audit?" +
    new URLSearchParams({ source });
  return (
    <section
      className="member-directory membership-audit"
      aria-label="Registro della configurazione"
    >
      <h3>Registro configurazione di {name}</h3>
      <label>
        Tipo di configurazione
        <select
          value={source}
          onChange={(event) => setSource(event.target.value)}
        >
          <option value="all">Tutte</option>
          {Object.entries(sources).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <SettingsAuditPage
        key={path}
        path={path}
        timezone={timezone}
        expire={expire}
      />
    </section>
  );
}
