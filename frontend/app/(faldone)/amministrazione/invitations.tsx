import { useState } from "react";
import { localEventDay, request } from "../../model";
import { usePages } from "../pages";
import { FreshSignIn, Problem } from "../sheet";
import { fullDayLabel, timeLabel } from "../week";
import { useAction, useWorkspace } from "../workspace";
import { Confirm, freshReason, SectionStatus } from "./parts";

const states = {
  pending: "In attesa",
  accepted: "Accettato",
  expired: "Scaduto",
  cancelled: "Annullato",
};
const deliveries = {
  queued: "email in coda",
  sent: "email spedita",
  failed: "email non spedita",
  discarded: "email annullata",
};
interface Invitation {
  id: string;
  email: string;
  status: keyof typeof states;
  delivery?: keyof typeof deliveries;
  expiresAt: string;
}
interface InvitationPage {
  pending: number;
  invitations: Invitation[];
  next: string | null;
}
interface Issued {
  id: string;
  url: string;
  email: string;
  queued: boolean;
}

export function Invitations({
  state,
  change,
}: {
  state: string;
  change: (state: string) => void;
}) {
  const { id: workspace, refresh } = useWorkspace();
  const path = `workspaces/${workspace}/admin/invitations`;
  const status = state in states ? state : "";
  const { data, items, pager, error, retry } = usePages<
    InvitationPage,
    Invitation
  >(
    path + "?status=" + (status || "all"),
    ({ invitations }) => invitations,
    "before",
    "Mostra altri inviti",
  );
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [email, setEmail] = useState("");
  // The link is a secret: it stays on this screen and never in the address.
  const [issued, setIssued] = useState<Issued | null>(null);
  const [asking, setAsking] = useState("");
  const [done, setDone] = useState("");
  async function invite() {
    setDone("");
    const sent = await run(
      () =>
        request<{ id: string; url: string; delivery?: "queued" }>(path, {
          method: "POST",
          body: JSON.stringify({ email }),
        }),
      {
        400: "Questo indirizzo email non è valido.",
        409: "Per questo indirizzo c’è già un invito in attesa.",
      },
    );
    if (!sent) return;
    const { id, url, delivery } = sent.value;
    setIssued({ id, url, email, queued: delivery === "queued" });
    setEmail("");
  }
  async function cancel({ id, email }: Invitation) {
    setDone("");
    const cancelled = await run(
      () => request(`${path}/${id}`, { method: "DELETE" }),
      { 404: "Questo invito non si può più annullare." },
    );
    if (!cancelled) return;
    setAsking("");
    setIssued((previous) => (previous?.id === id ? null : previous));
    setDone(`L’invito per ${email} non vale più.`);
  }
  return (
    <>
      <h1>Inviti</h1>
      {error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <>
          <form
            className="with-button invite-form"
            onSubmit={(event) => {
              event.preventDefault();
              void invite();
            }}
          >
            <label className="field">
              Indirizzo email
              <input
                className="input"
                type="email"
                required
                maxLength={254}
                autoComplete="off"
                placeholder="nome@azienda.it"
                value={email}
                onChange={({ target }) => setEmail(target.value)}
              />
            </label>
            <button className="button primary" disabled={busy}>
              Crea l’invito
            </button>
          </form>
          <p className="quiet">
            Vale 24 ore, una volta sola e soltanto per chi accede con questo
            indirizzo.
          </p>
          <div role="status">
            {done && <p>{done}</p>}
            {issued && (
              <p>
                {issued.queued
                  ? `L’email per ${issued.email} è in coda. Puoi anche mandare il link tu.`
                  : `Invito pronto. Manda tu il link a ${issued.email}: se lasci questa pagina non potrai più rileggerlo.`}
              </p>
            )}
          </div>
          {issued && <IssuedLink key={issued.id} url={issued.url} />}
          <Problem>{problem}</Problem>
          {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
          <div className="library-filters">
            <label>
              <span className="visually-hidden">Stato dell’invito</span>
              <select
                className="input"
                value={status}
                onChange={({ target }) => change(target.value)}
              >
                <option value="">Tutti gli inviti</option>
                {Object.entries(states).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                    {value === "pending" && data ? ` (${data.pending})` : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!data ? (
            <SectionStatus error={error} retry={retry} />
          ) : items.length ? (
            <ul className="settings-list" aria-label="Inviti del workspace">
              {items.map((invitation) => (
                <li key={invitation.id}>
                  <InvitationText invitation={invitation} />
                  {invitation.status === "pending" &&
                    (asking === invitation.id ? (
                      <Confirm
                        label={`Annullare l’invito per ${invitation.email}?`}
                        effect="Il link smette di funzionare subito."
                        action="Annulla l’invito"
                        cancelLabel="Lascia l’invito"
                        busy={busy}
                        confirm={() => void cancel(invitation)}
                        cancel={() => setAsking("")}
                      />
                    ) : (
                      <button
                        type="button"
                        className="button"
                        onClick={() => setAsking(invitation.id)}
                      >
                        Annulla
                        <span className="visually-hidden">
                          {" "}
                          l’invito per {invitation.email}
                        </span>
                      </button>
                    ))}
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">
              {status
                ? "Nessun invito in questo stato."
                : "Nessun invito finora."}
            </p>
          )}
          {data && pager}
        </>
      )}
    </>
  );
}

function InvitationText({
  invitation: { email, status, delivery, expiresAt },
}: {
  invitation: Invitation;
}) {
  const { zone } = useWorkspace();
  const until = `${fullDayLabel(localEventDay(expiresAt, zone))}, ${timeLabel(expiresAt, zone)}`;
  return (
    <div>
      <strong>{email}</strong>
      <span>
        {states[status]}
        {status === "pending" && `, scade ${until}`}
        {/* An invitation also expires when its author loses the delegation. */}
        {status === "expired" &&
          Date.parse(expiresAt) < Date.now() &&
          ` ${until}`}
        {delivery && `, ${deliveries[delivery]}`}
      </span>
    </div>
  );
}

function IssuedLink({ url }: { url: string }) {
  const [copied, setCopied] = useState("");
  return (
    <div className="with-button invite-form">
      <label className="field">
        Link da mandare
        <input
          className="input"
          readOnly
          value={url}
          onFocus={({ target }) => target.select()}
        />
      </label>
      <button
        type="button"
        className="button"
        onClick={() =>
          void navigator.clipboard.writeText(url).then(
            () => setCopied("Link copiato."),
            () => setCopied("Seleziona il link e copialo."),
          )
        }
      >
        Copia il link
      </button>
      <p role="status">{copied}</p>
    </div>
  );
}
