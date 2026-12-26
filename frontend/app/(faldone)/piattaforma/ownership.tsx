import { useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { PasswordReset } from "../amministrazione/member-sheet";
import { Confirm, SectionStatus } from "../amministrazione/parts";
import { AreaSection } from "../places";
import { Face } from "../person";
import { useReceipt, useResource, useScreen } from "../workspace";
import { PersonField, useChange, useMoment, type Person } from "./parts";

interface Account {
  id: string;
  name: string | null;
}
interface Ownership {
  revision: number;
  owner: Account;
  offer: { nominee: Account; expires_at: string } | null;
  can_offer: boolean;
  can_accept: boolean;
}
const path = "platform/ownership";
const called = ({ id, name }: Account) => name ?? t("Account {id}", { id });

/** The platform has one owner. Passing it on takes both people. */
export function OwnershipSection() {
  const { revision, profile } = useScreen();
  const { data, error, retry } = useResource<Ownership>(path, revision);
  const moment = useMoment();
  const receipt = useReceipt();
  const change = useChange({
    404: msg("The chosen person or the proposal is no longer available."),
    409: msg(
      "The succession has changed meanwhile. The data was loaded again: check it and try again.",
    ),
    422: msg(
      "This person can’t become the owner. Check that their account is active.",
    ),
  });
  const [person, setPerson] = useState<Person | null>(null);
  const [asking, setAsking] = useState(false);
  if (!data || error === 428)
    return (
      <AreaSection
        object="crown"
        title={t("Owner")}
        summary={t(
          "The person who assigns delegations. They don’t read the content of workspaces.",
        )}
      >
        <SectionStatus error={error} retry={retry} />
      </AreaSection>
    );
  const { offer, owner, can_accept, can_offer } = data;
  const can_cancel = owner.id === profile.account_id;
  async function send(
    action: "offer" | "accept" | "cancel",
    message: string,
    nominee?: string,
  ) {
    const body = JSON.stringify({
      action,
      revision: data!.revision,
      nominee_id: nominee,
    });
    const saved = await change.save(
      () => request(path, { method: "PUT", headers: receipt(body), body }),
      message,
    );
    if (!saved) return;
    setAsking(false);
    setPerson(null);
  }
  return (
    <AreaSection
      object="crown"
      title={t("Owner")}
      summary={t(
        "The person who assigns delegations. They don’t read the content of workspaces.",
      )}
    >
      <div className="person">
        <Face person={{ name: called(owner) }} workspace="" />
        <span>
          <strong>{called(owner)}</strong>
          <span>{t("Owns the platform")}</span>
        </span>
      </div>
      {offer && (
        <p>
          {can_accept
            ? t("Proposed you as the new owner.")
            : t("Proposed {name} as the new owner.", {
                name: called(offer.nominee),
              })}{" "}
          {t("The proposal expires on {moment}.", {
            moment: moment(offer.expires_at),
          })}
        </p>
      )}
      {change.feedback}
      {offer && (can_accept || can_cancel) ? (
        asking ? (
          <Confirm
            label={
              can_accept ? t("Become the owner") : t("Withdraw the proposal")
            }
            effect={
              can_accept
                ? t(
                    "You become the owner in place of {called}, who loses this role right away. To go back, they need a new proposal from you.",
                    { called: called(owner) },
                  )
                : t("{called} can no longer accept.", {
                    called: called(offer.nominee),
                  })
            }
            action={
              can_accept
                ? t("Accept and take over")
                : t("Withdraw the proposal")
            }
            busy={change.busy}
            confirm={() =>
              void (can_accept
                ? send("accept", t("You’re now the platform owner."))
                : send("cancel", t("Proposal withdrawn.")))
            }
            cancel={() => setAsking(false)}
          />
        ) : (
          <div className="actions">
            <button
              type="button"
              className={"button" + (can_accept ? " primary" : "")}
              onClick={() => setAsking(true)}
            >
              {can_accept ? t("Become the owner") : t("Withdraw the proposal")}
            </button>
          </div>
        )
      ) : (
        can_offer && (
          <section>
            <div className="list-head">
              <h2>{t("Propose a successor")}</h2>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (person) setAsking(true);
              }}
            >
              <PersonField
                label={t("Who you’d like in your place")}
                value={person}
                change={(next) => {
                  setPerson(next);
                  setAsking(false);
                }}
              />
              {asking && person ? (
                <Confirm
                  label={t("Send the proposal")}
                  effect={t(
                    "You remain the owner until {name} accepts. You can withdraw the proposal before then.",
                    { name: person.name },
                  )}
                  action={t("Send the proposal")}
                  busy={change.busy}
                  confirm={() =>
                    void send("offer", t("Proposal sent."), person.id)
                  }
                  cancel={() => setAsking(false)}
                />
              ) : (
                <div className="actions">
                  <button className="button" disabled={!person}>
                    {t("Prepare the proposal")}
                  </button>
                </div>
              )}
            </form>
          </section>
        )
      )}
    </AreaSection>
  );
}

export function PasswordHelp() {
  const { revision } = useScreen();
  const access = useResource<{ enabled: boolean }>(
    "platform/credential-resets/access",
    revision,
  );
  const [person, setPerson] = useState<Person | null>(null);
  return (
    <AreaSection
      object="key"
      title={t("Password")}
      summary={t(
        "Help someone who can no longer sign in. You’ll never see their password.",
      )}
    >
      {!access.data || access.error === 428 ? (
        <SectionStatus error={access.error} retry={access.retry} />
      ) : !access.data.enabled ? (
        <p>
          {t(
            "Sending links to change the password isn’t configured on this platform.",
          )}
        </p>
      ) : (
        <div className="place-form">
          <PersonField label={t("Person")} value={person} change={setPerson} />
          {person && (
            <PasswordReset
              key={person.id}
              id={person.id}
              name={person.name}
              path={"platform/credential-resets/" + person.id}
            />
          )}
        </div>
      )}
    </AreaSection>
  );
}
