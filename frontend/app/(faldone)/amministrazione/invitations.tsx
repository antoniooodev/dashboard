import { useState } from "react";
import { localEventDay, request } from "../../model";
import { msg, t } from "../../text";
import { EmblemObject } from "../art";
import { usePages } from "../pages";
import { AreaSection } from "../places";
import { LinkBox } from "../link-box";
import { FreshSignIn, Problem } from "../sheet";
import { fullDayLabel, timeLabel } from "../week";
import { useAction, useWorkspace } from "../workspace";
import { Confirm, freshReason, SectionStatus } from "./parts";

const states = {
  pending: msg("Waiting"),
  accepted: msg("Accepted::invitation"),
  expired: msg("Expired::invitation"),
  cancelled: msg("Cancelled::invitation"),
};
const deliveries = {
  queued: msg("email queued"),
  sent: msg("email sent"),
  failed: msg("email not sent"),
  discarded: msg("email cancelled"),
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
  code: string;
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
    t("Show more invitations"),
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
        request<{
          id: string;
          url: string;
          code: string;
          delivery?: "queued";
        }>(path, {
          method: "POST",
          body: JSON.stringify({ email }),
        }),
      {
        400: msg("This email address isn’t valid."),
        409: msg("There is already a waiting invitation for this address."),
      },
    );
    if (!sent) return;
    const { id, url, code, delivery } = sent.value;
    setIssued({ id, url, code, email, queued: delivery === "queued" });
    setEmail("");
  }
  async function cancel({ id, email }: Invitation) {
    setDone("");
    const cancelled = await run(
      () => request(`${path}/${id}`, { method: "DELETE" }),
      { 404: msg("This invitation can no longer be cancelled.") },
    );
    if (!cancelled) return;
    setAsking("");
    setIssued((previous) => (previous?.id === id ? null : previous));
    setDone(t("The invitation for {email} is no longer valid.", { email }));
  }
  return (
    <AreaSection
      object="envelope"
      title={t("Invitations")}
      summary={
        data?.pending
          ? data.pending === 1
            ? t("One waiting for an answer")
            : t("{pending} waiting for an answer", { pending: data.pending })
          : t("To bring someone into the workspace")
      }
    >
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
              {t("Email address")}
              <input
                className="input"
                type="email"
                required
                maxLength={254}
                autoComplete="off"
                placeholder={t("name@firm.com")}
                value={email}
                onChange={({ target }) => setEmail(target.value)}
              />
            </label>
            <button className="button primary" disabled={busy}>
              {t("Create the invitation")}
            </button>
          </form>
          <p className="quiet">
            {t(
              "It lasts 24 hours, works once, and only for a person who signs in with this address.",
            )}
          </p>
          <div role="status">
            {done && <p>{done}</p>}
            {issued && (
              <p>
                {issued.queued
                  ? t(
                      "The email to {email} is queued. You can also send the link yourself.",
                      { email: issued.email },
                    )
                  : t(
                      "Invitation ready. Send the link to {email} yourself: if you leave this page, you won’t be able to read it again.",
                      { email: issued.email },
                    )}
              </p>
            )}
          </div>
          {issued && (
            <>
              <LinkBox key={issued.id} url={issued.url} />
              <p className="invite-code">
                <span>{t("Or read out this code")}</span>{" "}
                <strong>
                  {issued.code.slice(0, 4)}-{issued.code.slice(4)}
                </strong>
              </p>
            </>
          )}
          <Problem>{problem}</Problem>
          {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
          <div className="filters">
            <select
              className="filter"
              aria-label={t("Invitation status")}
              value={status}
              onChange={({ target }) => change(target.value)}
            >
              <option value="">{t("All invitations")}</option>
              {Object.entries(states).map(([value, label]) => (
                <option key={value} value={value}>
                  {t(label)}
                  {value === "pending" && data ? ` (${data.pending})` : ""}
                </option>
              ))}
            </select>
          </div>
          {!data ? (
            <SectionStatus error={error} retry={retry} />
          ) : items.length ? (
            <ul
              className="settings-list"
              aria-label={t("Workspace invitations")}
            >
              {items.map((invitation) => (
                <li key={invitation.id}>
                  <EmblemObject name="envelope" />
                  <InvitationText invitation={invitation} />
                  {invitation.status === "pending" &&
                    (asking === invitation.id ? (
                      <Confirm
                        label={t("Cancel the invitation for {email}?", {
                          email: invitation.email,
                        })}
                        effect={t("The link stops working right away.")}
                        action={t("Cancel the invitation")}
                        cancelLabel={t("Keep the invitation")}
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
                        {t("Cancel::invitation")}
                        <span className="visually-hidden">
                          {" "}
                          {t("the invitation for {email}", {
                            email: invitation.email,
                          })}
                        </span>
                      </button>
                    ))}
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">
              {status
                ? t("No invitations in this state.")
                : t("No invitations so far.")}
            </p>
          )}
          {data && pager}
        </>
      )}
    </AreaSection>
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
        {t(states[status])}
        {status === "pending" && t(", expires {until}", { until })}
        {/* An invitation also expires when its author loses the delegation. */}
        {status === "expired" &&
          Date.parse(expiresAt) < Date.now() &&
          ` ${until}`}
        {delivery && `, ${t(deliveries[delivery])}`}
      </span>
    </div>
  );
}
