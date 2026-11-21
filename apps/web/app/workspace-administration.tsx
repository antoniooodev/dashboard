import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request, type MembershipStatus } from "./model";
import { MemberDirectory } from "./member-directory";
import { FreshLogin } from "./project-team";
import { WorkspaceInvitations } from "./workspace-invitations";
import { CalendarPublisherAdministration } from "./calendar-publisher-administration";
import { WorkspaceModuleAdministration } from "./workspace-module-administration";
import { WorkspaceSettingsAudit } from "./workspace-settings-audit";
import { WorkspaceTimezoneAdministration } from "./workspace-timezone-administration";

interface AuditPage {
  events: {
    member_id: string;
    member_name: string | null;
    actor_name: string | null;
    status: MembershipStatus;
    revision: number;
    occurred_at: string;
  }[];
  next: string | null;
}

const auditLabels = {
  active: "Riattivazione",
  suspended: "Sospensione",
  revoked: "Revoca",
};

function AuditEntries({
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
  const lookup = useRef<AbortController | null>(null);
  const load = useCallback(
    async (signal: AbortSignal, before?: string) => {
      setBusy(true);
      setError(null);
      try {
        const result = await request<AuditPage>(
          path + (before ? "&before=" + encodeURIComponent(before) : ""),
          { signal },
        );
        if (signal.aborted) return;
        setPage((previous) => ({
          next: result.next,
          events:
            before && previous
              ? [...previous.events, ...result.events]
              : result.events,
        }));
      } catch (e) {
        if (signal.aborted) return;
        setPage(null);
        if (e instanceof ApiError && e.status === 401) expire();
        else if (e instanceof ApiError && e.status === 428) setError("fresh");
        else if (e instanceof ApiError && e.status === 403) setError("denied");
        else setError("unavailable");
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [path, expire],
  );
  useEffect(() => {
    const controller = new AbortController();
    lookup.current = controller;
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  function reload() {
    if (lookup.current) void load(lookup.current.signal);
  }
  if (error === "fresh") return <FreshLogin membership confirmed={reload} />;
  if (error === "denied")
    return <p role="alert">Accesso al registro non disponibile.</p>;
  if (error === "unavailable")
    return (
      <div>
        <p role="alert">Impossibile caricare il registro.</p>
        <button type="button" className="secondary" onClick={reload}>
          Riprova
        </button>
      </div>
    );
  if (!page) return <p role="status">Caricamento del registro…</p>;
  if (!page.events.length)
    return <p role="status">Nessun evento corrispondente.</p>;

  const clock = new Intl.DateTimeFormat("it-IT", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: timezone,
  });
  return (
    <>
      <table aria-label="Registro delle modifiche di accesso">
        <thead>
          <tr>
            <th scope="col">Membro</th>
            <th scope="col">Modifica</th>
            <th scope="col">Data e ora</th>
          </tr>
        </thead>
        <tbody>
          {page.events.map((event) => (
            <tr key={event.member_id + ":" + event.revision}>
              <td>{event.member_name ?? "Identità non disponibile"}</td>
              <td>
                <strong>{auditLabels[event.status]}</strong>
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
          onClick={() =>
            lookup.current &&
            page.next &&
            void load(lookup.current.signal, page.next)
          }
        >
          {busy ? "Caricamento del registro…" : "Mostra eventi precedenti"}
        </button>
      )}
    </>
  );
}

function AuditLog({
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
  const [status, setStatus] = useState("all");
  const path =
    "workspaces/" +
    workspace +
    "/admin/audit?" +
    new URLSearchParams({ status });
  return (
    <section
      className="member-directory membership-audit"
      aria-label="Registro delle modifiche"
    >
      <h3>Registro accessi di {name}</h3>
      <label>
        Tipo di modifica
        <select
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="all">Tutte</option>
          <option value="suspended">Sospensioni</option>
          <option value="active">Riattivazioni</option>
          <option value="revoked">Revoche</option>
        </select>
      </label>
      <AuditEntries
        key={path}
        path={path}
        timezone={timezone}
        expire={expire}
      />
    </section>
  );
}

export type AdministrationEntry =
  | { section: "members"; status?: MembershipStatus }
  | { section: "invitations" };

export function WorkspaceAdministration({
  workspace,
  name,
  timezone,
  canReadMembers,
  canReadAudit,
  canReadSettingsAudit,
  canManageInvitations,
  canManageCalendarPublishers,
  canManageWorkspaceModules,
  canManageWorkspaceTimezone,
  initialEntry,
  expire,
  modulesChanged,
}: {
  workspace: string;
  name: string;
  timezone: string;
  canReadMembers: boolean;
  canReadAudit: boolean;
  canReadSettingsAudit: boolean;
  canManageInvitations: boolean;
  canManageCalendarPublishers: boolean;
  canManageWorkspaceModules: boolean;
  canManageWorkspaceTimezone: boolean;
  initialEntry: AdministrationEntry;
  expire: () => void;
  modulesChanged: () => void;
}) {
  const [view, setView] = useState<
    | "members"
    | "audit"
    | "settingsAudit"
    | "invitations"
    | "calendarPublishers"
    | "modules"
    | "timezone"
  >(initialEntry.section);
  const sections = (
    [
      ["members", "Membri", canReadMembers],
      ["audit", "Registro modifiche", canReadAudit],
      ["settingsAudit", "Audit configurazione", canReadSettingsAudit],
      ["invitations", "Inviti", canManageInvitations],
      [
        "calendarPublishers",
        "Pubblicazione eventi",
        canManageCalendarPublishers,
      ],
      ["modules", "Moduli", canManageWorkspaceModules],
      ["timezone", "Fuso orario", canManageWorkspaceTimezone],
    ] as const
  ).filter(([, , available]) => available);
  const selected =
    sections.find(([id]) => id === view)?.[0] ?? sections[0]?.[0];
  if (!selected) return <p>Accesso all’amministrazione non disponibile.</p>;
  return (
    <>
      {sections.length > 1 && (
        <div
          className="task-modes admin-views"
          role="group"
          aria-label="Sezioni amministrazione"
        >
          {sections.map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={selected === id}
              onClick={() => setView(id)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {selected === "members" ? (
        <MemberDirectory
          workspace={workspace}
          name={name}
          initialStatus={
            initialEntry.section === "members" ? initialEntry.status : undefined
          }
          expire={expire}
        />
      ) : selected === "audit" ? (
        <AuditLog
          workspace={workspace}
          name={name}
          timezone={timezone}
          expire={expire}
        />
      ) : selected === "invitations" ? (
        <WorkspaceInvitations
          workspace={workspace}
          name={name}
          timezone={timezone}
          expire={expire}
        />
      ) : selected === "settingsAudit" ? (
        <WorkspaceSettingsAudit
          workspace={workspace}
          name={name}
          timezone={timezone}
          expire={expire}
        />
      ) : selected === "calendarPublishers" ? (
        <CalendarPublisherAdministration
          workspace={workspace}
          name={name}
          expire={expire}
        />
      ) : selected === "modules" ? (
        <WorkspaceModuleAdministration
          workspace={workspace}
          name={name}
          expire={expire}
          changed={modulesChanged}
        />
      ) : (
        <WorkspaceTimezoneAdministration
          workspace={workspace}
          name={name}
          expire={expire}
          changed={modulesChanged}
        />
      )}
    </>
  );
}
