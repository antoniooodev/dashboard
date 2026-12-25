"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft } from "./icons";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";
import { WorkspaceHoldingAssignment } from "./workspace-holding-assignment";
import { WorkspaceConfigurationClone } from "./workspace-configuration-clone";
import { WorkspaceMemberLimit } from "./workspace-member-limit";
import { WorkspaceBrandingSettings } from "./workspace-branding";
import { WorkspaceDomain } from "./workspace-domain";
import { WorkspaceOperations } from "./workspace-operations";
import { WorkspaceScopedRoles } from "./workspace-scoped-roles";
import { HoldingResourceReport } from "./holding-resource-report";
import { WorkspaceServiceCredentials } from "./workspace-service-credentials";

const copy = {
  workspace: {
    path: "platform/workspaces",
    title: "Gestione workspace",
    assigned: "Workspace assegnati",
    empty: "Nessun workspace assegnato.",
    create: "Nuovo workspace",
    name: "Nome del workspace",
    newName: "Nome del nuovo workspace",
    created: "Workspace creato in bozza.",
    changed: "Workspace aggiornato.",
    denied: "La gestione dei workspace richiede una delega attiva.",
    transition:
      "L’accesso al workspace sarà sospeso. I dati saranno conservati.",
  },
  holding: {
    path: "platform/holdings",
    title: "Gestione holding",
    assigned: "Holding assegnate",
    empty: "Nessuna holding assegnata.",
    create: "Nuova holding",
    name: "Nome della holding",
    newName: "Nome della nuova holding",
    created: "Holding creata in bozza.",
    changed: "Holding aggiornata.",
    denied: "La gestione delle holding richiede una delega attiva.",
    transition:
      "La riattivazione sarà necessaria per accogliere nuovi collegamenti.",
  },
};
const labels = {
  draft: "Bozza",
  active: "Attivo",
  suspended: "Sospeso",
  archived: "Archiviato",
};
type State = keyof typeof labels;
const transitions: Record<State, State[]> = {
  draft: ["draft", "active"],
  active: ["active", "suspended", "archived"],
  suspended: ["suspended", "active", "archived"],
  archived: ["archived", "active"],
};
interface Workspace {
  id: string;
  name: string;
  state: State;
  revision: number;
}
interface WorkspacePage {
  items: Workspace[];
  next: string | null;
  can_create: boolean;
  can_clone?: true;
  can_manage_member_limits?: true;
  can_report?: true;
}

function errorStatus(error: unknown) {
  return error instanceof ApiError ? error.status : 500;
}

const errors: Record<number, string> = {
  401: "Accedi a Forma per continuare.",
  409: "I dati sono cambiati. Ricarica l’elenco prima di riprovare.",
  422: "Il passaggio di stato richiesto non è disponibile.",
};

export function PlatformLifecycleConsole({
  resource,
}: {
  resource: keyof typeof copy;
}) {
  const text = copy[resource];
  const { path } = text;
  const stateNames =
    resource === "holding"
      ? {
          draft: "Bozza",
          active: "Attiva",
          suspended: "Sospesa",
          archived: "Archiviata",
        }
      : labels;
  const [data, setData] = useState<WorkspacePage | null>(null);
  const [editing, setEditing] = useState<Workspace | null>(null);
  const [association, setAssociation] = useState<Workspace | null>(null);
  const [cloning, setCloning] = useState<Workspace | null>(null);
  const [reporting, setReporting] = useState<Workspace | null>(null);
  const reportButton = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState({ name: "", state: "draft" as State });
  const [createName, setCreateName] = useState("");
  const [feedback, setFeedback] = useState("");
  const [problem, setProblem] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const scope = useRef<AbortController | null>(null);
  const receipt = useRef<{ name: string; key: string } | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const associationButton = useRef<HTMLButtonElement>(null);
  const cloneButton = useRef<HTMLButtonElement>(null);
  const editorName = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(
    async (cursor?: string) => {
      const signal = scope.current?.signal;
      if (!signal) return;
      setBusy(true);
      setProblem(null);
      try {
        const next = await request<WorkspacePage>(
          path + (cursor ? "?after=" + encodeURIComponent(cursor) : ""),
          { signal },
        );
        if (!signal.aborted)
          setData((previous) => ({
            ...next,
            items:
              cursor && previous
                ? [...previous.items, ...next.items]
                : next.items,
          }));
      } catch (error) {
        if (!signal.aborted) {
          setData(null);
          setEditing(null);
          setProblem(errorStatus(error));
        }
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [path],
  );

  useEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    void load();
    return () => controller.abort();
  }, [load]);
  useEffect(() => {
    if (editing) editorName.current?.focus();
  }, [editing]);

  async function save(action: "create" | "change") {
    const signal = scope.current?.signal;
    if (!signal || busy || (action === "change" && !editing)) return;
    const name = (action === "create" ? createName : draft.name).trim();
    if (!name) {
      setProblem(400);
      return;
    }
    const target = action === "change" ? editing : null;
    if (!target && receipt.current?.name !== name)
      receipt.current = { name, key: crypto.randomUUID() };
    setBusy(true);
    setProblem(null);
    setFeedback("");
    try {
      await request<Workspace>(path + (target ? "/" + target.id : ""), {
        method: target ? "PUT" : "POST",
        ...(target
          ? {}
          : { headers: { "Idempotency-Key": receipt.current!.key } }),
        body: JSON.stringify(
          target
            ? { name, state: draft.state, revision: target.revision }
            : { name },
        ),
        signal,
      });
      if (signal.aborted) return;
      setEditing(null);
      if (!target) {
        setCreateName("");
        receipt.current = null;
      }
      setFeedback(target ? text.changed : text.created);
      listHeading.current?.focus();
      await load();
    } catch (error) {
      if (signal.aborted) return;
      const status = errorStatus(error);
      if (status === 401 || status === 403) {
        setData(null);
        setEditing(null);
      }
      setProblem(status);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <main className="content workspace-governance">
      <header className="page-heading">
        <h1>{text.title}</h1>
        <a href="/precedente" className="secondary">
          <ArrowLeft size={16} aria-hidden="true" /> Torna a Forma
        </a>
      </header>
      <section
        className="card"
        aria-labelledby="delegated-workspaces"
        aria-busy={busy}
      >
        <h2 ref={listHeading} id="delegated-workspaces" tabIndex={-1}>
          {text.assigned}
        </h2>
        {feedback && <p role="status">{feedback}</p>}
        {busy && !data && <p role="status">Caricamento…</p>}
        {problem === 428 ? (
          <>
            <FreshLogin
              membership
              newTab
              confirmed={() => void load()}
              description="Per proseguire serve una verifica recente con autenticazione a più fattori."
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
          problem !== null && (
            <p role="alert">
              {(problem === 403 ? text.denied : errors[problem]) ??
                (problem === 400
                  ? "Verifica il nome inserito."
                  : "La gestione è temporaneamente non disponibile.")}{" "}
              {![400, 401, 403, 422].includes(problem) && (
                <button
                  type="button"
                  onClick={() => {
                    setEditing(null);
                    void load();
                  }}
                >
                  Ricarica
                </button>
              )}
            </p>
          )
        )}
        {data && problem !== 428 && (
          <>
            {data.items.length === 0 ? (
              <p className="empty">{text.empty}</p>
            ) : (
              <ul className="list">
                {data.items.map((workspace) => (
                  <li className="project-team-row" key={workspace.id}>
                    <div className="project-row">
                      <div className="row-body">
                        <strong title={workspace.name}>{workspace.name}</strong>
                        <small>{stateNames[workspace.state]}</small>
                      </div>
                    </div>
                    <div className="platform-governance-actions">
                      <button
                        type="button"
                        className="secondary"
                        disabled={
                          busy || Boolean(editing || association || cloning)
                        }
                        aria-label={"Configura " + workspace.name}
                        onClick={(event) => {
                          editButton.current = event.currentTarget;
                          setDraft({
                            name: workspace.name,
                            state: workspace.state,
                          });
                          setEditing(workspace);
                          setFeedback("");
                        }}
                      >
                        Configura
                      </button>
                      {resource === "workspace" && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={
                            busy || Boolean(editing || association || cloning)
                          }
                          aria-label={"Holding di " + workspace.name}
                          onClick={(event) => {
                            associationButton.current = event.currentTarget;
                            setAssociation(workspace);
                          }}
                        >
                          Holding
                        </button>
                      )}
                      {data.can_clone && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={
                            busy || Boolean(editing || association || cloning)
                          }
                          aria-label={
                            "Duplica configurazione di " + workspace.name
                          }
                          onClick={(event) => {
                            cloneButton.current = event.currentTarget;
                            setCloning(workspace);
                            setFeedback("");
                          }}
                        >
                          Duplica configurazione
                        </button>
                      )}
                      {data.can_report && workspace.state === "active" && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy || Boolean(editing || reporting)}
                          aria-label={"Allocazioni di " + workspace.name}
                          onClick={(event) => {
                            reportButton.current = event.currentTarget;
                            setReporting(workspace);
                          }}
                        >
                          Allocazioni
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {data.next && (
              <button
                className="secondary"
                type="button"
                disabled={busy || Boolean(editing || association || cloning)}
                onClick={() => void load(data.next!)}
              >
                {resource === "workspace"
                  ? "Mostra altri workspace"
                  : "Mostra altre holding"}
              </button>
            )}
            {reporting && data.can_report && (
              <HoldingResourceReport
                holding={reporting}
                close={() => {
                  setReporting(null);
                  requestAnimationFrame(() => reportButton.current?.focus());
                }}
              />
            )}
            {editing && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void save("change");
                }}
              >
                <fieldset disabled={busy || problem === 409}>
                  <legend>Configura {editing.name}</legend>
                  <label>
                    {text.name}
                    <input
                      ref={editorName}
                      required
                      maxLength={120}
                      value={draft.name}
                      onChange={(event) =>
                        setDraft({ ...draft, name: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    Stato
                    <select
                      value={draft.state}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          state: event.target.value as State,
                        })
                      }
                    >
                      {transitions[editing.state].map((state) => (
                        <option key={state} value={state}>
                          {stateNames[state]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {draft.state !== editing.state &&
                    (draft.state === "suspended" ||
                      draft.state === "archived") && <p>{text.transition}</p>}
                  <button
                    className={
                      draft.state !== editing.state &&
                      (draft.state === "suspended" ||
                        draft.state === "archived")
                        ? "danger"
                        : "primary"
                    }
                  >
                    Salva modifica
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const button = editButton.current;
                      setEditing(null);
                      setProblem(null);
                      requestAnimationFrame(() => button?.focus());
                    }}
                  >
                    Annulla
                  </button>
                </fieldset>
              </form>
            )}
            {editing && data.can_manage_member_limits && (
              <WorkspaceMemberLimit key={editing.id} workspace={editing.id} />
            )}
            {editing && data.can_manage_member_limits && (
              <WorkspaceBrandingSettings
                key={editing.id + "/branding"}
                workspace={editing.id}
              />
            )}
            {editing && data.can_manage_member_limits && (
              <WorkspaceDomain
                key={editing.id + "/domain"}
                workspace={editing.id}
              />
            )}
            {editing && data.can_manage_member_limits && (
              <WorkspaceOperations
                key={editing.id + "/operations"}
                workspace={editing.id}
              />
            )}
            {editing?.state === "active" && data.can_manage_member_limits && (
              <WorkspaceScopedRoles
                key={editing.id + "/roles"}
                workspace={editing.id}
              />
            )}
            {editing?.state === "active" && data.can_manage_member_limits && (
              <WorkspaceServiceCredentials
                key={editing.id + "/service-credentials"}
                workspace={editing.id}
              />
            )}
            {association && (
              <WorkspaceHoldingAssignment
                key={association.id}
                workspace={association}
                close={() => {
                  const button = associationButton.current;
                  setAssociation(null);
                  requestAnimationFrame(() => button?.focus());
                }}
              />
            )}
            {cloning && (
              <WorkspaceConfigurationClone
                key={cloning.id}
                source={cloning}
                close={() => {
                  setCloning(null);
                  requestAnimationFrame(() => cloneButton.current?.focus());
                }}
                created={() => {
                  setCloning(null);
                  setFeedback(
                    "Configurazione duplicata in un nuovo workspace in bozza.",
                  );
                  listHeading.current?.focus();
                  void load();
                }}
              />
            )}
          </>
        )}
      </section>
      {data?.can_create && problem !== 428 && (
        <section className="card" aria-labelledby="create-workspace">
          <h2 id="create-workspace">{text.create}</h2>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save("create");
            }}
          >
            <label>
              {text.newName}
              <input
                required
                maxLength={120}
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
              />
            </label>
            <button
              className="primary"
              disabled={busy || Boolean(editing || association || cloning)}
            >
              Crea bozza
            </button>
          </form>
        </section>
      )}
    </main>
  );
}
