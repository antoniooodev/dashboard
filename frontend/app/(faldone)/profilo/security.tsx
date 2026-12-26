import { useState } from "react";
import { request } from "../../model";
import { rememberReturn } from "../../sign-in";
import { EmblemObject, type Emblem } from "../art";
import { Confirm, SectionStatus } from "../amministrazione/parts";
import { RegisterDays } from "../amministrazione/register";
import { Outdated, useDraft } from "../draft";
import { AreaSection } from "../places";
import { usePages } from "../pages";
import { useMoment } from "../piattaforma/parts";
import { FreshSignIn, Problem } from "../sheet";
import { useAction, useResource, useScreen } from "../workspace";
import {
  accountEvent,
  securityNotices,
  type AccountEvent,
  type Notice,
  type NoticePage,
} from "./inbox";

interface AccountSession {
  id: string;
  browser_family: string;
  created_at: string;
  expires_at: string;
  current: boolean;
}
interface Security {
  canManageCredentials: boolean;
  canEnrollPasskey?: true;
  canChangeRecoveryEmail?: true;
  sessions: AccountSession[];
}
const useSecurity = () =>
  useResource<Security>("me/security", useScreen().revision);

const freshReason =
  "Per questa modifica serve un accesso recente. Conferma, poi ripeti la scelta.";

type Credential = "password" | "authenticator" | "passkey" | "recovery-email";
const credentials: [Credential, Emblem, string, string, string][] = [
  [
    "password",
    "key",
    "Password",
    "La scegli tu. Nessuno del workspace può vederla.",
    "Cambia la password",
  ],
  [
    "authenticator",
    "phone",
    "Doppia verifica",
    "Un codice dal telefono, oltre alla password. Serve per amministrare.",
    "Configura l’app dei codici",
  ],
  [
    "passkey",
    "vault",
    "Passkey",
    "Entri con l’impronta, il volto o una chiave fisica.",
    "Aggiungi una passkey",
  ],
  [
    "recovery-email",
    "envelope",
    "Email di recupero",
    "Quella nuova vale solo dopo che apri il link di conferma.",
    "Cambia l’email di recupero",
  ],
];

/** The identity provider changes credentials on its own pages. */
export function Credentials() {
  const { refresh } = useScreen();
  const { data, error, retry } = useSecurity();
  const { run, busy, problem } = useAction(refresh);
  const available: Record<Credential, boolean | undefined> = {
    password: data?.canManageCredentials,
    authenticator: data?.canManageCredentials,
    passkey: data?.canEnrollPasskey,
    "recovery-email": data?.canChangeRecoveryEmail,
  };
  const some = credentials.some(([action]) => available[action]);
  // Local sessions enter without any credential.
  const local = useResource<{ local: boolean }>(
    data && !some ? "auth/mode" : null,
    0,
  ).data?.local;
  async function start(action: Credential) {
    const started = await run(
      () =>
        request<{ authorizationUrl: string }>("me/security/actions/" + action, {
          method: "POST",
        }),
      { 0: "Non riesco ad aprire la pagina di gestione. Riprova." },
    );
    if (!started) return;
    // The provider comes back to the entrance, which reads this address.
    rememberReturn();
    location.assign(started.value.authorizationUrl);
  }
  return (
    <AreaSection
      object="key"
      title="Accesso"
      summary="Come entri nel tuo account"
    >
      {!data ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <>
          <p className={some ? "quiet" : undefined}>
            {some
              ? "Queste modifiche si fanno nella pagina di accesso. Ti chiederà di entrare di nuovo, poi torni qui."
              : local
                ? "Questa è una copia di prova: si entra senza password, quindi password, doppia verifica e passkey non esistono ancora. Compaiono quando Forma usa il servizio di accesso."
                : "In questa installazione non si cambiano da qui. Rivolgiti a chi gestisce gli accessi."}
          </p>
          <ul className="settings-list" aria-label="Modi per entrare">
            {credentials.map(([action, object, name, detail, label]) => (
              <li key={action}>
                <EmblemObject name={object} />
                <div>
                  <strong>{name}</strong>
                  <span>{detail}</span>
                </div>
                {available[action] ? (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void start(action)}
                  >
                    {label}
                  </button>
                ) : (
                  <span className="quiet">Non attiva qui</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      <Problem>{problem}</Problem>
    </AreaSection>
  );
}

const browserName = ({ browser_family: family }: AccountSession) =>
  family === "Unknown" ? "Browser non riconosciuto" : family;

export function Devices() {
  const { refresh } = useScreen();
  const { data, error, retry } = useSecurity();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState("");
  const moment = useMoment();
  const others = data?.sessions.filter(({ current }) => !current) ?? [];
  async function end(session: AccountSession) {
    setDone("");
    const ended = await run(
      () => request("me/sessions/" + session.id, { method: "DELETE" }),
      { 404: "Quel dispositivo era già uscito." },
    );
    if (ended) setDone(`${browserName(session)} è uscito dal tuo account.`);
  }
  async function endOthers() {
    setDone("");
    const ended = await run(() =>
      request<{ revoked: number }>("me/sessions/revoke-others", {
        method: "POST",
      }),
    );
    if (!ended) return;
    const { revoked } = ended.value;
    setAsking(false);
    setDone(
      revoked === 0
        ? "Gli altri dispositivi erano già usciti."
        : revoked === 1
          ? "Un dispositivo è uscito dal tuo account."
          : revoked + " dispositivi sono usciti dal tuo account.",
    );
  }
  return (
    <AreaSection
      object="laptop"
      title="Dispositivi"
      summary="Dove il tuo account è aperto adesso. Se non ne riconosci uno, fallo uscire e cambia la password."
    >
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      {!data ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <ul className="settings-list" aria-label="Dispositivi collegati">
          {data.sessions.map((session) => (
            <li key={session.id}>
              <EmblemObject name="laptop" />
              <div>
                <strong>
                  {browserName(session)}
                  {session.current && ", questo dispositivo"}
                </strong>
                <span>
                  Entrato il {moment(session.created_at)}. Senza attività esce
                  il {moment(session.expires_at)}
                </span>
              </div>
              {!session.current && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void end(session)}
                >
                  Fai uscire
                  <span className="visually-hidden">
                    {" "}
                    {browserName(session)}, entrato il{" "}
                    {moment(session.created_at)}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {asking ? (
        <Confirm
          label="Far uscire tutti gli altri dispositivi?"
          effect="Dovrai entrare di nuovo su ognuno. Questo resta collegato."
          action="Fai uscire tutti gli altri"
          busy={busy}
          confirm={() => void endOthers()}
          cancel={() => {
            clear();
            setAsking(false);
          }}
        />
      ) : (
        others.length > 0 && (
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => {
                setDone("");
                setAsking(true);
              }}
            >
              Fai uscire tutti gli altri
            </button>
          </div>
        )
      )}
      {fresh && (
        <FreshSignIn
          reason={freshReason}
          multifactor={false}
          confirmed={() => {
            clear();
            refresh();
          }}
        />
      )}
      <SignInRules />
    </AreaSection>
  );
}

interface Policy {
  revision: number;
  anomaly_notices: boolean;
  session_hours: number;
}
const policyPath = "me/security/policy";
function SignInRules() {
  const { data, error, retry } = useResource<Policy>(
    policyPath,
    useScreen().revision,
  );
  return (
    <section aria-labelledby="sign-in-rules">
      <div className="list-head">
        <h2 id="sign-in-rules">Regole per i nuovi accessi</h2>
      </div>
      {data ? (
        <PolicyForm policy={data} />
      ) : (
        <SectionStatus error={error} retry={retry} />
      )}
    </section>
  );
}

function PolicyForm({ policy }: { policy: Policy }) {
  const { refresh } = useScreen();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft(policy);
  const [done, setDone] = useState(false);
  const change = (values: Partial<Policy>) => {
    setDone(false);
    setDraft({ ...draft, ...values });
  };
  async function save() {
    setDone(false);
    const saved = await run(
      () =>
        request<Policy>(policyPath, {
          method: "PUT",
          body: JSON.stringify({ ...draft, revision: base.revision }),
        }),
      {
        409: "Nel frattempo le regole sono cambiate da un’altra parte. Non ho salvato.",
      },
    );
    if (!saved) return;
    adopt(saved.value);
    setDone(true);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="field">
        Durata massima di un accesso
        <select
          className="input"
          value={draft.session_hours}
          onChange={({ target }) =>
            change({ session_hours: Number(target.value) })
          }
        >
          {[2, 4, 8].map((hours) => (
            <option key={hours} value={hours}>
              {hours} ore
            </option>
          ))}
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          role="switch"
          checked={draft.anomaly_notices}
          onChange={({ target }) => change({ anomaly_notices: target.checked })}
        />
        <span>
          Avvisami degli accessi insoliti
          <span className="quiet">
            Da un tipo di browser mai usato, o tanti in poco tempo
          </span>
        </span>
      </label>
      <Problem>{problem}</Problem>
      {outdated && <Outdated adopt={() => adopt()} />}
      {fresh && (
        <FreshSignIn
          reason={freshReason}
          multifactor={false}
          confirmed={clear}
        />
      )}
      <div role="status">{done && !dirty && <p>Salvato.</p>}</div>
      <div className="actions">
        <button
          className="button primary"
          disabled={busy || !dirty || outdated}
        >
          Salva le regole
        </button>
      </div>
    </form>
  );
}

const eventObjects: Record<AccountEvent, Emblem> = {
  signed_in: "key",
  signed_out: "portal",
  session_revoked: "laptop",
  new_browser: "monitor",
  sign_in_burst: "bolt",
};
const counts: Record<AccountEvent, string> = {
  signed_in: "accessi",
  signed_out: "uscite",
  session_revoked: "dispositivi fatti uscire",
  new_browser: "nuovi tipi di browser",
  sign_in_burst: "serie di accessi ravvicinati",
};

export function AccountActivity() {
  const { revision } = useScreen();
  const totals = useResource<Partial<Record<AccountEvent, number>>>(
    "me/security/activity",
    revision,
  );
  const events = usePages<NoticePage, Notice>(
    securityNotices,
    ({ items }) => items,
    "before",
    "Mostra le voci precedenti",
  );
  return (
    <AreaSection
      object="numbers"
      title="Attività dell’account"
      summary="Accessi e uscite, con quello che è sembrato insolito"
    >
      <section aria-labelledby="activity-totals">
        <h2 id="activity-totals">Ultimi 30 giorni</h2>
        {totals.data ? (
          <dl className="figures">
            {(Object.keys(counts) as AccountEvent[]).map((kind) => (
              <div key={kind}>
                <dt>{counts[kind]}</dt>
                <dd>{totals.data?.[kind] ?? 0}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <SectionStatus error={totals.error} retry={totals.retry} />
        )}
      </section>
      {events.data ? (
        <>
          <RegisterDays
            entries={events.items.map(({ kind, occurred_at }) => ({
              at: occurred_at ?? "",
              object: eventObjects[kind as AccountEvent] ?? "key",
              text: accountEvent(kind),
            }))}
          />
          {events.pager}
        </>
      ) : (
        <SectionStatus error={events.error} retry={events.retry} />
      )}
    </AreaSection>
  );
}
