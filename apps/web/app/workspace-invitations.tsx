import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "./model";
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
  expire,
}: {
  workspace: string;
  name: string;
  timezone: string;
  expire: () => void;
}) {
  const path = "workspaces/" + workspace + "/admin/invitations";
  const [directory, setDirectory] = useState<InvitationDirectory | null>(null);
  const [issued, setIssued] = useState<IssuedInvitation | null>(null);
  const [email, setEmail] = useState("");
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const showError = useCallback(
    (reason: unknown) => {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428) {
        setDirectory(null);
        setIssued(null);
        setFresh(true);
      } else if (reason instanceof ApiError && reason.status === 403) {
        setDirectory(null);
        setIssued(null);
        setError("Accesso agli inviti non disponibile.");
      } else if (reason instanceof ApiError && reason.status === 409)
        setError("Per questo indirizzo c’è già un invito in attesa.");
      else setError("Operazione sugli inviti non riuscita.");
    },
    [expire],
  );
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const data = await request<InvitationDirectory>(path, { signal });
        if (!signal?.aborted) {
          setDirectory(data);
          setFresh(false);
        }
      } catch (reason) {
        if (!signal?.aborted) showError(reason);
      }
    },
    [path, showError],
  );
  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    return () => abort.abort();
  }, [load]);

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
      await load();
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
      {fresh && <FreshLogin membership confirmed={() => void load()} />}
      {!directory && !fresh && !error && (
        <p role="status">Caricamento inviti…</p>
      )}
      {directory && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) void change();
            }}
          >
            <label>
              Indirizzo email
              <input
                type="email"
                required
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <footer>
              <button className="primary" disabled={busy}>
                Crea link di invito
              </button>
            </footer>
          </form>
          {issued && (
            <fieldset>
              <legend>Link di invito</legend>
              <label>
                Link da condividere
                <input
                  readOnly
                  value={issued.url}
                  onFocus={(event) => event.target.select()}
                />
              </label>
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
                Copia link
              </button>
            </fieldset>
          )}
          <p>In attesa · {directory.pending}</p>
          {directory.invitations.length ? (
            <table aria-label="Elenco inviti al workspace">
              <thead>
                <tr>
                  <th scope="col">Email</th>
                  <th scope="col">Stato e scadenza</th>
                  <th scope="col">Azioni</th>
                </tr>
              </thead>
              <tbody>
                {directory.invitations.map((invitation) => (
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
                          disabled={busy}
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
            <p>Nessun invito creato.</p>
          )}
        </>
      )}
    </section>
  );
}
