import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { CircleDot, Copy, Mail } from "lucide-react";
import { PropertyChip } from "./composer-ui";
import { FreshLogin } from "./project-team";

const invitationLabels = {
  pending: "In attesa",
  accepted: "Accettato",
  expired: "Scaduto",
  cancelled: "Annullato",
};
const deliveryLabels = {
  queued: "Email in coda",
  sent: "Email consegnata al server di posta",
  failed: "Invio email non riuscito",
  discarded: "Invio email annullato",
};
interface InvitationDirectory {
  pending: number;
  next: string | null;
  invitations: {
    id: string;
    email: string;
    status: keyof typeof invitationLabels;
    delivery?: keyof typeof deliveryLabels;
    expiresAt: string;
  }[];
}
type IssuedInvitation = {
  id: string;
  url: string;
  delivery?: "queued";
};

export function WorkspaceInvitations({
  workspace,
  name,
  timezone,
  initialStatus = "all",
  expire,
}: {
  workspace: string;
  name: string;
  timezone: string;
  initialStatus?: "all" | "pending";
  expire: () => void;
}) {
  const path = "workspaces/" + workspace + "/admin/invitations";
  const [directory, setDirectory] = useState<
    (InvitationDirectory & { filter: string }) | null
  >(null);
  const [filter, setFilter] = useState<string>(initialStatus);
  const [issued, setIssued] = useState<IssuedInvitation | null>(null);
  const [email, setEmail] = useState("");
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const lookup = useRef<AbortController | null>(null);
  const results = directory?.filter === filter ? directory : null;
  const pending = busy || loading;
  const showError = useCallback(
    (reason: unknown) => {
      if (reason instanceof ApiError && reason.status === 401) {
        setDirectory(null);
        setIssued(null);
        expire();
      } else if (reason instanceof ApiError && reason.status === 428) {
        setDirectory(null);
        setIssued(null);
        setFresh(true);
      } else if (reason instanceof ApiError && reason.status === 403) {
        setDirectory(null);
        setIssued(null);
        setFresh(false);
        setError("Accesso agli inviti non disponibile.");
      } else if (reason instanceof ApiError && reason.status === 409)
        setError("Per questo indirizzo c’è già un invito in attesa.");
      else setError("Operazione sugli inviti non riuscita.");
    },
    [expire],
  );
  const load = useCallback(
    async (signal: AbortSignal, selected: string, before?: string) => {
      if (signal.aborted) return;
      setLoading(true);
      setError("");
      const query = new URLSearchParams({ status: selected });
      if (before) query.set("before", before);
      try {
        const directory = await request<InvitationDirectory>(
          path + "?" + query,
          {
            signal,
          },
        );
        if (signal.aborted) return;
        setDirectory((previous) => ({
          ...directory,
          filter: selected,
          invitations:
            before && previous?.filter === selected
              ? [...previous.invitations, ...directory.invitations]
              : directory.invitations,
        }));
        setFresh(false);
      } catch (reason) {
        if (!signal.aborted) showError(reason);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [path, showError],
  );
  useEffect(() => {
    const abort = new AbortController();
    lookup.current = abort;
    void load(abort.signal, filter);
    return () => abort.abort();
  }, [filter, load]);

  function loadPage(before?: string) {
    if (lookup.current) return load(lookup.current.signal, filter, before);
  }

  async function change(id?: string) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      if (id) {
        await request(path + "/" + id, { method: "DELETE" });
        setIssued((previous) => (previous?.id === id ? null : previous));
        setStatus("Invito annullato.");
      } else {
        const invitation = await request<IssuedInvitation>(path, {
          method: "POST",
          body: JSON.stringify({ email }),
        });
        setIssued(invitation);
        setEmail("");
        setStatus(
          invitation.delivery
            ? "Invito in coda per l’invio via email."
            : "Link di invito creato.",
        );
      }
      await loadPage();
    } catch (reason) {
      showError(reason);
    } finally {
      setBusy(false);
    }
  }

  const clock = new Intl.DateTimeFormat("it-IT", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: timezone,
  });
  return (
    <section className="member-directory" aria-label="Inviti del workspace">
      <h3>Inviti di {name}</h3>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {status && <p role="status">{status}</p>}
      {fresh && <FreshLogin membership confirmed={() => void loadPage()} />}
      {loading && !results && <p role="status">Caricamento inviti…</p>}
      {directory && (
        <>
          <form
            className="invite-bar"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending) void change();
            }}
          >
            <label className="filter-search">
              <Mail size={16} aria-hidden="true" />
              <span className="visually-hidden">Indirizzo email</span>
              <input
                type="email"
                required
                maxLength={254}
                placeholder="nome@azienda.it"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <button className="primary" disabled={pending}>
              Crea link di invito
            </button>
          </form>
          {issued && (
            <fieldset className="invite-link">
              <legend>Link di invito</legend>
              <label className="visually-hidden" htmlFor="invite-link-url">
                Link da condividere
              </label>
              <span className="account-id-field">
                <input
                  id="invite-link-url"
                  readOnly
                  value={issued.url}
                  onFocus={(event) => event.target.select()}
                />
                <button
                  type="button"
                  className="secondary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(issued.url);
                      setStatus("Link copiato.");
                    } catch {
                      setStatus("Seleziona il link e copialo.");
                    }
                  }}
                >
                  <Copy size={14} aria-hidden="true" />
                  Copia link
                </button>
              </span>
            </fieldset>
          )}
          <div className="filter-bar invite-filters">
            <span className="invite-count">
              In attesa · {directory.pending}
            </span>
            <PropertyChip icon={<CircleDot />} label="Stato invito">
              <select
                value={filter}
                disabled={busy}
                onChange={(event) => setFilter(event.target.value)}
              >
                <option value="all">Tutti gli inviti</option>
                <option value="pending">In attesa</option>
                <option value="expired">Scaduti</option>
                <option value="accepted">Accettati</option>
                <option value="cancelled">Annullati</option>
              </select>
            </PropertyChip>
          </div>
          {!results ? (
            error && (
              <button
                type="button"
                className="secondary"
                onClick={() => void loadPage()}
              >
                Riprova
              </button>
            )
          ) : results.invitations.length ? (
            <table aria-label="Elenco inviti al workspace">
              <thead>
                <tr>
                  <th scope="col">Email</th>
                  <th scope="col">Stato e scadenza</th>
                  <th scope="col">Azioni</th>
                </tr>
              </thead>
              <tbody>
                {results.invitations.map((invitation) => (
                  <tr key={invitation.id}>
                    <td>{invitation.email}</td>
                    <td>
                      {invitationLabels[invitation.status]}{" "}
                      <small>
                        <time dateTime={invitation.expiresAt}>
                          {clock.format(new Date(invitation.expiresAt))}
                        </time>
                      </small>
                      {invitation.delivery && (
                        <small> · {deliveryLabels[invitation.delivery]}</small>
                      )}
                    </td>
                    <td>
                      {invitation.status === "pending" && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={pending}
                          aria-label={"Annulla invito per " + invitation.email}
                          onClick={() => void change(invitation.id)}
                        >
                          Annulla invito
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p role="status">
              {filter === "all"
                ? "Nessun invito creato."
                : "Nessun invito corrispondente."}
            </p>
          )}
          {results?.next && (
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => void loadPage(results.next ?? undefined)}
            >
              {loading ? "Caricamento inviti…" : "Mostra altri inviti"}
            </button>
          )}
        </>
      )}
    </section>
  );
}
