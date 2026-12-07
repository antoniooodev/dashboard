import { useCallback, useEffect, useRef, useState } from "react";
import { CircleDot, Shield, UsersRound } from "lucide-react";
import { PropertyChip, SearchField } from "./composer-ui";
import { ApiError, request, type MembershipStatus } from "./model";
import { FreshLogin } from "./project-team";
import { MemberOffboarding } from "./member-offboarding";
import { AssistedCredentialReset } from "./assisted-credential-reset";

interface Member {
  id: string;
  name: string;
  status: MembershipStatus;
  role: "user" | "admin";
  revision: number;
  canChangeStatus: boolean;
  canOffboard?: boolean;
  canResetCredentials?: true;
}

interface TeamReference {
  id: string;
  name: string;
}

interface MemberPage {
  counts: {
    registered: number;
    active: number;
    suspended: number;
    revoked: number;
  };
  teams: TeamReference[];
  members: Member[];
  next: string | null;
}

const statusLabels = {
  active: "Attiva",
  suspended: "Sospesa",
  revoked: "Revocata",
};
const roleLabels = {
  user: "Utente",
  admin: "Admin",
};
const directoryErrors = {
  denied: "Accesso all’elenco membri non disponibile.",
  unavailable: "Impossibile caricare l’elenco membri.",
  teamUnavailable: "Il team selezionato non è più disponibile.",
};
const actions = {
  active: {
    label: "Riattiva",
    prompt: "Riattivare",
    confirm: "Conferma riattivazione",
    feedback: "Accesso riattivato.",
  },
  suspended: {
    label: "Sospendi",
    prompt: "Sospendere",
    confirm: "Conferma sospensione",
    feedback: "Accesso sospeso.",
  },
  revoked: {
    label: "Revoca",
    prompt: "Revocare definitivamente",
    confirm: "Conferma revoca",
    feedback: "Accesso revocato.",
  },
};

function DirectoryResults({
  path,
  workspace,
  resourcePath,
  expire,
  onTeams,
}: {
  path: string;
  workspace: string;
  resourcePath: string;
  expire: () => void;
  onTeams: (teams: TeamReference[]) => void;
}) {
  const [page, setPage] = useState<MemberPage | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<keyof typeof directoryErrors | null>(null);
  const [pending, setPending] = useState<{
    member: Member;
    status: MembershipStatus;
  } | null>(null);
  const [offboarding, setOffboarding] = useState<Member | null>(null);
  const [resetMember, setResetMember] = useState<Member | null>(null);
  const [saving, setSaving] = useState(false);
  const [needsFresh, setNeedsFresh] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [saveError, setSaveError] = useState("");
  const lookup = useRef<AbortController | null>(null);
  const offboardingTrigger = useRef<HTMLButtonElement | null>(null);
  const resetTrigger = useRef<HTMLButtonElement | null>(null);
  const feedbackElement = useRef<HTMLParagraphElement | null>(null);
  const load = useCallback(
    async (abort: AbortController, after?: string) => {
      setBusy(true);
      setError(null);
      try {
        const result = await request<MemberPage>(
          path + (after ? "&after=" + encodeURIComponent(after) : ""),
          { signal: abort.signal },
        );
        if (abort.signal.aborted) return;
        onTeams(result.teams);
        setPage((previous) => ({
          ...result,
          members:
            after && previous
              ? [...previous.members, ...result.members]
              : result.members,
        }));
      } catch (e) {
        if (abort.signal.aborted) return;
        setPage(null);
        const status = e instanceof ApiError ? e.status : null;
        if (status === 401 || status === 403) onTeams([]);
        if (status === 401) expire();
        if (status === 403) setError("denied");
        else if (status === 404) setError("teamUnavailable");
        else setError("unavailable");
      } finally {
        if (!abort.signal.aborted) setBusy(false);
      }
    },
    [path, expire, onTeams],
  );
  useEffect(() => {
    const abort = new AbortController();
    lookup.current = abort;
    const timer = setTimeout(() => void load(abort), 150);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [load]);

  async function saveStatus({ member, status }: NonNullable<typeof pending>) {
    const abort = lookup.current;
    if (!abort || saving) return;
    setSaving(true);
    setNeedsFresh(false);
    setSaveError("");
    try {
      await request(resourcePath + "/" + member.id + "/status", {
        method: "PUT",
        body: JSON.stringify({ status, revision: member.revision }),
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      setPending(null);
      setFeedback(actions[status].feedback);
      await load(abort);
    } catch (e) {
      if (abort.signal.aborted) return;
      if (e instanceof ApiError && e.status === 401) expire();
      else if (e instanceof ApiError && e.status === 428) setNeedsFresh(true);
      else if (e instanceof ApiError && e.status === 422) {
        setPending(null);
        setSaveError(
          "Prima della revoca serve un passaggio di consegne per le responsabilità aziendali.",
        );
        await load(abort);
      } else if (
        e instanceof ApiError &&
        (e.status === 409 || e.status === 403)
      ) {
        setPending(null);
        setSaveError(
          "Lo stato o i permessi sono cambiati. Controlla l’elenco aggiornato.",
        );
        await load(abort);
      } else setSaveError("Modifica non riuscita. Riprova.");
    } finally {
      if (!abort.signal.aborted) setSaving(false);
    }
  }

  if (error)
    return (
      <div>
        <p role="alert">{directoryErrors[error]}</p>
        {error === "unavailable" && (
          <button
            className="secondary"
            onClick={() => lookup.current && void load(lookup.current)}
          >
            Riprova
          </button>
        )}
      </div>
    );
  if (!page) return <p role="status">Caricamento membri…</p>;
  const hasActions = page.members.some(
    (member) =>
      member.canChangeStatus ||
      member.canOffboard ||
      member.canResetCredentials,
  );
  const actionOpen =
    pending !== null || offboarding !== null || resetMember !== null;
  return (
    <>
      {feedback && (
        <p role="status" tabIndex={-1} ref={feedbackElement}>
          {feedback}
        </p>
      )}
      {saveError && (
        <p role="alert" className="error">
          {saveError}
        </p>
      )}
      {pending && (
        <fieldset disabled={saving}>
          <legend>Conferma cambio stato</legend>
          <p>
            {actions[pending.status].prompt} l’accesso al workspace per{" "}
            {pending.member.name}?
          </p>
          {needsFresh ? (
            <FreshLogin membership confirmed={() => void saveStatus(pending)} />
          ) : (
            <button
              type="button"
              className={pending.status === "active" ? "primary" : "danger"}
              onClick={() => void saveStatus(pending)}
            >
              {actions[pending.status].confirm}
            </button>
          )}
          <button
            type="button"
            className="secondary"
            autoFocus
            onClick={() => {
              setPending(null);
              setNeedsFresh(false);
              setSaveError("");
            }}
          >
            Annulla
          </button>
        </fieldset>
      )}
      {offboarding && (
        <MemberOffboarding
          member={offboarding}
          resourcePath={resourcePath}
          expire={expire}
          close={() => {
            setOffboarding(null);
            requestAnimationFrame(() => offboardingTrigger.current?.focus());
          }}
          complete={(transferred) => {
            setOffboarding(null);
            setFeedback(
              transferred
                ? "Passaggio di consegne completato. Accesso revocato."
                : "Accesso al workspace revocato.",
            );
            if (lookup.current) void load(lookup.current);
            requestAnimationFrame(() => feedbackElement.current?.focus());
          }}
        />
      )}
      {resetMember && (
        <AssistedCredentialReset
          key={resetMember.id}
          target={{ id: resetMember.id, name: resetMember.name, workspace }}
          onClose={() => {
            setResetMember(null);
            requestAnimationFrame(() => resetTrigger.current?.focus());
          }}
        />
      )}
      <dl aria-label="Conteggi membri">
        <div>
          <dt>Registrati</dt>
          <dd>{page.counts.registered}</dd>
        </div>
        <div>
          <dt>Attivi</dt>
          <dd>{page.counts.active}</dd>
        </div>
        <div>
          <dt>Sospesi</dt>
          <dd>{page.counts.suspended}</dd>
        </div>
        <div>
          <dt>Revocati</dt>
          <dd>{page.counts.revoked ?? 0}</dd>
        </div>
      </dl>
      {page.members.length ? (
        <table aria-label="Elenco membri del workspace">
          <thead>
            <tr>
              <th scope="col">Nome</th>
              <th scope="col">Ruolo</th>
              <th scope="col">Stato membership</th>
              {hasActions && <th scope="col">Accesso</th>}
            </tr>
          </thead>
          <tbody>
            {page.members.map((member) => (
              <tr key={member.id}>
                <td>{member.name}</td>
                <td>{roleLabels[member.role]}</td>
                <td>{statusLabels[member.status]}</td>
                {hasActions && (
                  <td>
                    {(member.canChangeStatus ||
                      member.canOffboard ||
                      member.canResetCredentials) && (
                      <div className="member-status-actions">
                        {member.canChangeStatus &&
                          (
                            [
                              member.status === "active"
                                ? "suspended"
                                : "active",
                              "revoked",
                            ] as const
                          ).map((status) =>
                            status === "revoked" &&
                            member.canOffboard ? null : (
                              <button
                                key={status}
                                type="button"
                                className="secondary"
                                disabled={busy || saving || actionOpen}
                                aria-label={
                                  actions[status].label + " " + member.name
                                }
                                onClick={() => {
                                  setFeedback("");
                                  setSaveError("");
                                  setPending({ member, status });
                                }}
                              >
                                {actions[status].label}
                              </button>
                            ),
                          )}
                        {member.canOffboard && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={busy || saving || actionOpen}
                            aria-label={
                              "Passaggio di consegne per " + member.name
                            }
                            onClick={(event) => {
                              offboardingTrigger.current = event.currentTarget;
                              setFeedback("");
                              setSaveError("");
                              setOffboarding(member);
                            }}
                          >
                            Passaggio di consegne
                          </button>
                        )}
                        {member.canResetCredentials && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={busy || saving || actionOpen}
                            aria-label={
                              "Reset password assistito per " + member.name
                            }
                            onClick={(event) => {
                              resetTrigger.current = event.currentTarget;
                              setFeedback("");
                              setSaveError("");
                              setResetMember(member);
                            }}
                          >
                            Reset password
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p role="status">Nessun membro corrispondente.</p>
      )}
      {page.next && (
        <button
          className="secondary"
          disabled={busy || saving || actionOpen}
          onClick={() => {
            if (lookup.current && page.next)
              void load(lookup.current, page.next);
          }}
        >
          {busy ? "Caricamento membri…" : "Mostra altri membri"}
        </button>
      )}
    </>
  );
}

export function MemberDirectory({
  workspace,
  name,
  initialStatus,
  expire,
}: {
  workspace: string;
  name: string;
  initialStatus?: MembershipStatus;
  expire: () => void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<string>(initialStatus ?? "all");
  const [role, setRole] = useState("all");
  const [team, setTeam] = useState("");
  const [teams, setTeams] = useState<TeamReference[]>([]);
  const filters = new URLSearchParams({ q: query.trim(), status, role });
  if (team) filters.set("team", team);
  const resourcePath = "workspaces/" + workspace + "/admin/members";
  const path = resourcePath + "?" + filters;
  return (
    <div className="member-directory">
      <h3>Membri di {name}</h3>
      <div className="filter-bar">
        <SearchField
          label="Cerca per nome"
          placeholder="Cerca per nome"
          maxLength={160}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <PropertyChip icon={<CircleDot />} label="Stato membership">
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">Tutti gli stati</option>
            <option value="active">Attivi</option>
            <option value="suspended">Sospesi</option>
            <option value="revoked">Revocati</option>
          </select>
        </PropertyChip>
        <PropertyChip icon={<Shield />} label="Ruolo">
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="all">Tutti i ruoli</option>
            <option value="user">{roleLabels.user}</option>
            <option value="admin">{roleLabels.admin}</option>
          </select>
        </PropertyChip>
        <PropertyChip
          icon={<UsersRound />}
          label="Team"
          placeholder="Tutti i team"
        >
          <select
            value={team}
            disabled={teams.length === 0}
            onChange={(e) => setTeam(e.target.value)}
          >
            <option value="">Tutti i team</option>
            {teams.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </PropertyChip>
      </div>
      <DirectoryResults
        key={path}
        path={path}
        workspace={workspace}
        resourcePath={resourcePath}
        expire={expire}
        onTeams={setTeams}
      />
    </div>
  );
}
