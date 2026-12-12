"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ApiError, projectStatusLabels, request } from "./model";
import type { ProjectDetails as Details } from "./model";
import { ProjectOverviewPanel } from "./project-overview";
import { ProjectDependencies } from "./project-dependencies";
import { ProjectPlanning } from "./project-planning";
import type { ProjectResource } from "./project-overview";
import { DraftTemplates, type ProjectTemplateFields } from "./draft-templates";
import {
  CalendarCheck,
  CalendarDays,
  CircleDot,
  Hash,
  Palette,
  Shapes,
  Users,
} from "lucide-react";
import { PropertyChip } from "./composer-ui";

export type { ProjectResource } from "./project-overview";

type ProjectDraft = {
  name: string;
  category: string;
  color: string;
  code?: string;
  description: string;
  status: string;
  starts_on: string | null;
  ends_on: string | null;
  workspace_team_id?: string | null;
};

export function ProjectForm({
  details,
  teamsPath,
  workspace,
  expire,
  busy,
  onSave,
  onCancel,
  initialName = "",
}: {
  details?: Details;
  teamsPath: string;
  workspace?: string;
  expire: () => void;
  busy: boolean;
  onSave: (draft: ProjectDraft) => void;
  onCancel: () => void;
  /** Name already typed in the Composer. */
  initialName?: string;
}) {
  const [validation, setValidation] = useState("");
  const [template, setTemplate] = useState<{
    fields: ProjectTemplateFields;
    key: string;
  } | null>(null);
  const [teams, setTeams] = useState<
    NonNullable<Details["workspace_team"]>[] | null
  >(null);
  const [teamError, setTeamError] = useState(false);
  const [teamAttempt, setTeamAttempt] = useState(0);
  const initialTeam = details?.workspace_team;
  const [selectedTeam, setSelectedTeam] = useState(initialTeam?.id ?? "");
  useEffect(() => {
    const abort = new AbortController();
    request<NonNullable<Details["workspace_team"]>[]>(teamsPath, {
      signal: abort.signal,
    }).then(
      (options) => {
        if (!abort.signal.aborted) setTeams(options);
      },
      (failure: unknown) => {
        if (abort.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) expire();
        else setTeamError(true);
      },
    );
    return () => abort.abort();
  }, [teamsPath, expire, teamAttempt]);

  return (
    <form
      className="composer-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const data = new FormData(event.currentTarget);
        const code = String(data.get("code")).trim();
        const start = String(data.get("starts_on"));
        const end = String(data.get("ends_on"));
        if (code && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,35}$/.test(code)) {
          setValidation(
            "Usa lettere, numeri, trattini o trattini bassi per il codice.",
          );
          return;
        }
        if (start && end && start > end) {
          setValidation(
            "La data d’inizio deve precedere o coincidere con la data di fine.",
          );
          return;
        }
        setValidation("");
        onSave({
          name: String(data.get("name")),
          category: String(data.get("category")),
          color: String(data.get("color")),
          code: code || undefined,
          description: String(data.get("description")),
          status: String(data.get("status")),
          starts_on: start || null,
          ends_on: end || null,
          ...(selectedTeam !== (initialTeam?.id ?? "") && {
            workspace_team_id: selectedTeam || null,
          }),
        });
      }}
    >
      {workspace && !details && (
        <DraftTemplates<ProjectTemplateFields>
          workspace={workspace}
          kind="project"
          expire={expire}
          draft={(form) => {
            const name = String(form.get("name") ?? "");
            return {
              name,
              fields: {
                name,
                category: form.get("category"),
                color: form.get("color"),
                description: form.get("description"),
              },
            };
          }}
          apply={(fields) => setTemplate({ fields, key: crypto.randomUUID() })}
        />
      )}
      {(() => {
        const field = (label: string, control: ReactNode, icon?: ReactNode) => (
          <PropertyChip label={label} icon={icon}>
            {control}
          </PropertyChip>
        );
        const text = (label: string, control: ReactNode, icon: ReactNode) => (
          <label className="pchip pchip-text">
            <span className="pchip-icon" aria-hidden="true">
              {icon}
            </span>
            <span className="visually-hidden">{label}</span>
            {control}
          </label>
        );
        const name = (
          <input
            key={"name/" + template?.key}
            name="name"
            defaultValue={details?.name ?? template?.fields.name ?? initialName}
            placeholder="Nome del progetto"
            data-autofocus
            autoFocus
            required
            maxLength={100}
          />
        );
        const description = (
          <textarea
            key={"description/" + template?.key}
            name="description"
            rows={3}
            maxLength={4000}
            defaultValue={
              details?.description ?? template?.fields.description ?? ""
            }
            placeholder="Descrivi l’obiettivo in una frase"
          />
        );
        const area = text(
          "Area",
          <input
            key={"category/" + template?.key}
            name="category"
            defaultValue={details?.category ?? template?.fields.category ?? ""}
            required
            maxLength={60}
            placeholder="Area"
          />,
          <Shapes />,
        );
        const code = text(
          "Codice progetto",
          <input
            name="code"
            defaultValue={details?.code ?? ""}
            required={Boolean(details)}
            placeholder={details ? undefined : "Codice automatico"}
            maxLength={36}
          />,
          <Hash />,
        );
        const team = field(
          "Team del workspace",
          <select
            value={selectedTeam}
            onChange={(event) => setSelectedTeam(event.target.value)}
            disabled={!teams || (!teams.length && !initialTeam)}
          >
            <option value="">Nessun team</option>
            {initialTeam && !teams?.some(({ id }) => id === initialTeam.id) && (
              <option value={initialTeam.id}>{initialTeam.name}</option>
            )}
            {teams?.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>,
          <Users />,
        );
        const status = field(
          "Stato progetto",
          <select name="status" defaultValue={details?.status ?? "active"}>
            {Object.entries(projectStatusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>,
          <CircleDot />,
        );
        const color = field(
          "Colore",
          <select
            key={"color/" + template?.key}
            name="color"
            defaultValue={details?.color ?? template?.fields.color ?? "violet"}
          >
            <option value="violet">Viola</option>
            <option value="blue">Blu</option>
            <option value="teal">Verde</option>
            <option value="amber">Ambra</option>
          </select>,
          <Palette />,
        );
        const starts = field(
          "Data d’inizio",
          <input
            name="starts_on"
            type="date"
            defaultValue={details?.starts_on ?? ""}
          />,
          <CalendarDays />,
        );
        const ends = field(
          "Data di fine",
          <input
            name="ends_on"
            type="date"
            defaultValue={details?.ends_on ?? ""}
          />,
          <CalendarCheck />,
        );
        const teamMessage =
          !teams &&
          (teamError ? (
            <p role="alert" className="error">
              Team del workspace non disponibili.{" "}
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  setTeamError(false);
                  setTeamAttempt((attempt) => attempt + 1);
                }}
              >
                Riprova
              </button>
            </p>
          ) : (
            <p role="status">Caricamento team…</p>
          ));
        return (
          <>
            <label className="composer-title">
              <span className="visually-hidden">Nome progetto</span>
              {name}
            </label>
            <label className="composer-body">
              <span className="visually-hidden">Descrizione progetto</span>
              {description}
            </label>
            {area}
            {code}
            {team}
            {status}
            {color}
            {starts}
            {ends}
            {teamMessage && <div className="composer-note">{teamMessage}</div>}
          </>
        );
      })()}
      {validation && (
        <p role="alert" className="error">
          {validation}
        </p>
      )}
      <footer>
        <button className="secondary" type="button" onClick={onCancel}>
          Annulla
        </button>
        <button className="primary" disabled={busy}>
          {busy ? "Salvataggio…" : details ? "Salva progetto" : "Crea progetto"}
        </button>
      </footer>
    </form>
  );
}

function formatDate(date: string | null) {
  return date
    ? new Date(date + "T12:00:00Z").toLocaleDateString("it-IT", {
        dateStyle: "medium",
        timeZone: "UTC",
      })
    : "—";
}

export function ProjectDetails({
  path,
  teamsPath,
  canManage,
  expire,
  changed,
  openResource,
  openExpenses,
  timezone,
}: {
  path: string;
  teamsPath: string;
  canManage: boolean;
  expire: () => void;
  changed: () => void;
  openResource?: (resource: ProjectResource) => void;
  openExpenses: () => void;
  timezone?: string;
}) {
  const [details, setDetails] = useState<Details | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    request<Details>(path, { signal: abort.signal }).then(
      (current) => {
        if (!abort.signal.aborted) setDetails(current);
      },
      (failure: unknown) => {
        if (abort.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) expire();
        else setError("Scheda progetto non disponibile.");
      },
    );
    return () => abort.abort();
  }, [path, reload, expire]);

  function refresh() {
    setDetails(null);
    setEditing(false);
    setError("");
    setConflict(false);
    setReload((n) => n + 1);
  }

  async function save(draft: ProjectDraft, version: number) {
    setBusy(true);
    setError("");
    setConflict(false);
    try {
      await request(path, {
        method: "PUT",
        body: JSON.stringify({ ...draft, version }),
      });
      setSaved(true);
      refresh();
      changed();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) expire();
      else if (failure instanceof ApiError && failure.status === 409) {
        setConflict(true);
        setError(
          "Il codice è già in uso o il progetto è stato aggiornato. Verifica il codice oppure ricarica la scheda.",
        );
      } else if (failure instanceof ApiError && failure.status === 404) {
        setConflict(true);
        setError("Il progetto o il team selezionato non è più disponibile.");
      } else setError("Impossibile salvare le modifiche al progetto.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}{" "}
          {(!details || conflict) && (
            <button className="secondary" type="button" onClick={refresh}>
              Ricarica scheda
            </button>
          )}
        </p>
      )}
      {!details && !error && <p role="status">Caricamento progetto…</p>}
      {details &&
        (editing ? (
          <ProjectForm
            details={details}
            teamsPath={teamsPath}
            expire={expire}
            busy={busy}
            onSave={(draft) => void save(draft, details.version)}
            onCancel={() => {
              setEditing(false);
              setError("");
              setConflict(false);
            }}
          />
        ) : (
          <section className="project-details" aria-label="Dati del progetto">
            <h3>{details.name}</h3>
            {details.description && <p>{details.description}</p>}
            <dl>
              <div>
                <dt>Codice</dt>
                <dd>{details.code}</dd>
              </div>
              <div>
                <dt>Area</dt>
                <dd>{details.category}</dd>
              </div>
              <div>
                <dt>Stato</dt>
                <dd>{projectStatusLabels[details.status]}</dd>
              </div>
              <div>
                <dt>Responsabile</dt>
                <dd>{details.lead_name ?? "Da assegnare"}</dd>
              </div>
              <div>
                <dt>Team del workspace</dt>
                <dd>{details.workspace_team?.name ?? "—"}</dd>
              </div>
              <div>
                <dt>Data d’inizio</dt>
                <dd>{formatDate(details.starts_on)}</dd>
              </div>
              <div>
                <dt>Data di fine</dt>
                <dd>{formatDate(details.ends_on)}</dd>
              </div>
            </dl>
            {saved && <p role="status">Progetto aggiornato.</p>}
            {details.can_edit && (
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  setSaved(false);
                  setEditing(true);
                }}
              >
                Modifica progetto
              </button>
            )}
            <ProjectOverviewPanel
              path={path.replace(/\/details$/, "/overview")}
              exportPath={path.replace(/\/details$/, "/task-plan.csv")}
              reportPath={path.replace(/\/details$/, "/report.json")}
              expire={expire}
              openResource={openResource}
              openExpenses={openExpenses}
              timezone={timezone}
            />
            <ProjectDependencies
              path={path.replace(/\/details$/, "")}
              expire={expire}
            />
            {canManage && (
              <ProjectPlanning
                path={path.replace(/\/details$/, "/planning")}
                expire={expire}
              />
            )}
          </section>
        ))}
    </>
  );
}
