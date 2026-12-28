import { useState } from "react";
import { request } from "../../model";
import { rememberReturn } from "../../sign-in";
import { type Message, msg, t } from "../../text";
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
  type AccountEvent,
  type Notice,
  type NoticePage,
} from "../notices";
import { securityNotices } from "./inbox";

interface AccountSession {
  id: string;
  browser_family: string;
  created_at: string;
  expires_at: string;
  current: boolean;
}
export interface Security {
  canManageCredentials: boolean;
  canEnrollPasskey?: true;
  canChangeRecoveryEmail?: true;
  sessions: AccountSession[];
}
const useSecurity = () =>
  useResource<Security>("me/security", useScreen().revision);

const freshReason = msg(
  "For this change, you need a recent sign-in. Confirm, then make the choice again.",
);

type Credential = "password" | "authenticator" | "passkey" | "recovery-email";
const credentials: [Credential, Emblem, Message, Message, Message][] = [
  [
    "password",
    "key",
    msg("Password"),
    msg("You choose it. No one in the workspace can see it."),
    msg("Change the password"),
  ],
  [
    "authenticator",
    "phone",
    msg("Two-step verification"),
    msg(
      "A code from your phone, besides the password. You need it to administer.",
    ),
    msg("Set up the code app"),
  ],
  [
    "passkey",
    "vault",
    msg("Passkey"),
    msg("Sign in with your fingerprint, your face or a physical key."),
    msg("Add a passkey"),
  ],
  [
    "recovery-email",
    "envelope",
    msg("Recovery email"),
    msg("The new one counts only after you open the confirmation link."),
    msg("Change the recovery email"),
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
      { 0: msg("Couldn’t open the management page. Try again.") },
    );
    if (!started) return;
    // The provider comes back to the entrance, which reads this address.
    rememberReturn();
    location.assign(started.value.authorizationUrl);
  }
  return (
    <AreaSection
      cards
      object="key"
      title={t("Sign-in")}
      summary={t("How you sign in to your account")}
    >
      {!data ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <>
          <p className={some ? "quiet" : undefined}>
            {some
              ? t(
                  "These changes are made on the sign-in page. It asks you to sign in again, then you come back here.",
                )
              : local
                ? t(
                    "This is a test copy: you enter without a password, so password, two-step verification and passkeys don’t exist yet. They appear when Forma uses the sign-in service.",
                  )
                : t(
                    "In this installation they can’t be changed from here. Contact the people who manage sign-ins.",
                  )}
          </p>
          <ul className="settings-list" aria-label={t("Ways to sign in")}>
            {credentials.map(([action, object, name, detail, label]) => (
              <li key={action}>
                <EmblemObject name={object} />
                <div>
                  <strong>{t(name)}</strong>
                  <span>{t(detail)}</span>
                </div>
                {available[action] ? (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void start(action)}
                  >
                    {t(label)}
                  </button>
                ) : (
                  <span className="quiet">{t("Not active here")}</span>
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
  family === "Unknown" ? t("Unrecognized browser") : family;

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
      { 404: msg("That device was already signed out.") },
    );
    if (ended)
      setDone(
        t("{browser} is signed out of your account.", {
          browser: browserName(session),
        }),
      );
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
        ? t("The other devices were already signed out.")
        : revoked === 1
          ? t("One device was signed out of your account.")
          : t("{count} devices were signed out of your account.", {
              count: revoked,
            }),
    );
  }
  return (
    <AreaSection
      cards
      object="laptop"
      title={t("Devices")}
      summary={t(
        "Where your account is open now. If you don’t recognize one, sign it out and change your password.",
      )}
    >
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      {!data ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <ul className="settings-list" aria-label={t("Connected devices")}>
          {data.sessions.map((session) => (
            <li key={session.id}>
              <EmblemObject name="laptop" />
              <div>
                <strong>
                  {browserName(session)}
                  {session.current && ", " + t("this device")}
                </strong>
                <span>
                  {t(
                    "Signed in {moment}. Without activity, signs out {expiry}",
                    {
                      moment: moment(session.created_at),
                      expiry: moment(session.expires_at),
                    },
                  )}
                </span>
              </div>
              {!session.current && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void end(session)}
                >
                  {t("Sign out::device")}
                  <span className="visually-hidden">
                    {" "}
                    {t("{browser}, signed in {moment}", {
                      browser: browserName(session),
                      moment: moment(session.created_at),
                    })}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {asking ? (
        <Confirm
          label={t("Sign out all the other devices?")}
          effect={t(
            "You’ll have to sign in again on each one. This one stays connected.",
          )}
          action={t("Sign out all the others")}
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
              {t("Sign out all the others")}
            </button>
          </div>
        )
      )}
      {fresh && (
        <FreshSignIn
          reason={t(freshReason)}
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
        <h2 id="sign-in-rules">{t("Rules for new sign-ins")}</h2>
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
        409: msg(
          "The rules have changed elsewhere meanwhile. Nothing was saved.",
        ),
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
        {t("Longest duration of a sign-in")}
        <select
          className="input"
          value={draft.session_hours}
          onChange={({ target }) =>
            change({ session_hours: Number(target.value) })
          }
        >
          {[2, 4, 8].map((hours) => (
            <option key={hours} value={hours}>
              {t("{hours} hours", { hours })}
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
          {t("Alert me about unusual sign-ins")}
          <span className="quiet">
            {t("From a kind of browser never used, or many in a short time")}
          </span>
        </span>
      </label>
      <Problem>{problem}</Problem>
      {outdated && <Outdated adopt={() => adopt()} />}
      {fresh && (
        <FreshSignIn
          reason={t(freshReason)}
          multifactor={false}
          confirmed={clear}
        />
      )}
      <div role="status">{done && !dirty && <p>{t("Saved.")}</p>}</div>
      <div className="actions">
        <button
          className="button primary"
          disabled={busy || !dirty || outdated}
        >
          {t("Save the rules")}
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
const counts: Record<AccountEvent, Message> = {
  signed_in: msg("sign-ins"),
  signed_out: msg("sign-outs"),
  session_revoked: msg("devices signed out"),
  new_browser: msg("new kinds of browser"),
  sign_in_burst: msg("bursts of sign-ins"),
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
    t("Show earlier entries"),
  );
  return (
    <AreaSection
      object="numbers"
      title={t("Account activity")}
      summary={t("Sign-ins and sign-outs, with what seemed unusual")}
    >
      <section aria-labelledby="activity-totals">
        <h2 id="activity-totals">{t("Last 30 days")}</h2>
        {totals.data ? (
          <dl className="figures">
            {(Object.keys(counts) as AccountEvent[]).map((kind) => (
              <div key={kind}>
                <dt>{t(counts[kind])}</dt>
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
