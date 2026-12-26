import { useState } from "react";
import { request } from "../../model";
import { lowered, type Message, msg, t } from "../../text";
import { Confirm, SectionStatus } from "../amministrazione/parts";
import { AreaSection } from "../places";
import { usePages } from "../pages";
import { Face } from "../person";
import { useReceipt, useResource, useScreen } from "../workspace";
import {
  DurationField,
  expiryIn,
  PersonField,
  ScopeField,
  useChange,
  useMoment,
  type Days,
  type Kind,
  type Person,
  type Scope,
} from "./parts";

export const delegationKinds = {
  workspace_operator: {
    name: msg("Manage a workspace"),
    scope: "workspace",
    effect: msg("They can rename, activate, suspend or archive it."),
  },
  workspace_audit_reader: {
    name: msg("Read the log of a workspace"),
    scope: "workspace",
    effect: msg("They read who changed state, name and holding."),
  },
  workspace_recovery_reader: {
    name: msg("Check the backups of a workspace"),
    scope: "workspace",
    effect: msg("They read the outcome of backups and restore checks."),
  },
  holding_operator: {
    name: msg("Manage a holding"),
    scope: "holding",
    effect: msg("They can rename, activate, suspend or archive it.::holding"),
  },
  holding_audit_reader: {
    name: msg("Read the log of a holding"),
    scope: "holding",
    effect: msg("They read who changed state and name."),
  },
  workspace_provisioner: {
    name: msg("Create workspaces"),
    scope: null,
    effect: msg("They can create new workspaces and manage them."),
  },
  holding_provisioner: {
    name: msg("Create holdings"),
    scope: null,
    effect: msg("They can create new holdings and manage them."),
  },
} satisfies Record<
  string,
  { name: Message; scope: Kind | null; effect: Message }
>;
export type DelegationKind = keyof typeof delegationKinds;

interface Delegation {
  account_id: string;
  account_name: string | null;
  expires_at: string | null;
  revision: number;
}
interface DelegationPage {
  items: Delegation[];
  next: string | null;
}
const messages = {
  403: msg("You can’t give a delegation to yourself."),
  404: msg("The person or scope you chose is no longer available."),
  409: msg(
    "The delegation has changed meanwhile. The list was loaded again: check it and try again.",
  ),
  422: msg(
    "This person can’t receive the delegation. Check that their account is active.",
  ),
};

export function Delegations() {
  const [kind, setKind] = useState<DelegationKind>("workspace_operator");
  const [scopes, setScopes] = useState<Record<Kind, Scope | null>>({
    workspace: null,
    holding: null,
  });
  const { scope: domain, effect } = delegationKinds[kind];
  const scope = domain && scopes[domain];
  return (
    <AreaSection
      object="flag"
      title={t("Delegations")}
      summary={t(
        "They govern the platform for a limited time. They don’t give access to content.",
      )}
    >
      <div className="place-form">
        <label className="field">
          {t("What it allows")}
          <select
            className="input"
            value={kind}
            onChange={({ target }) => setKind(target.value as DelegationKind)}
          >
            {Object.entries(delegationKinds).map(([value, { name }]) => (
              <option key={value} value={value}>
                {t(name)}
              </option>
            ))}
          </select>
        </label>
        <p className="quiet">{t(effect)}</p>
        {domain && (
          <ScopeField
            key={domain}
            kind={domain}
            value={scope}
            change={(value) => setScopes({ ...scopes, [domain]: value })}
          />
        )}
      </div>
      {(!domain || scope) && (
        <Delegated key={kind + (scope?.id ?? "")} kind={kind} scope={scope} />
      )}
    </AreaSection>
  );
}

function Delegated({
  kind,
  scope,
}: {
  kind: DelegationKind;
  scope: Scope | null;
}) {
  const moment = useMoment();
  const receipt = useReceipt();
  const change = useChange(messages);
  const [asking, setAsking] = useState("");
  const [person, setPerson] = useState<Person | null>(null);
  const [days, setDays] = useState<Days>(7);
  const path = "platform/delegations/" + kind;
  const { data, items, pager, error, retry } = usePages<
    DelegationPage,
    Delegation
  >(
    path + (scope ? "?scope_id=" + scope.id : ""),
    (page) => page.items,
    "after",
    t("Show more delegations"),
  );
  function put(account: string, expires_at: string | null, message: string) {
    const current = items.find(({ account_id }) => account_id === account);
    const body = JSON.stringify({
      ...(scope && { scope_id: scope.id }),
      revision: current?.revision ?? 0,
      expected_expires_at: current?.expires_at ?? null,
      expires_at,
    });
    return change.save(
      () =>
        request(`${path}/${account}`, {
          method: "PUT",
          headers: receipt(kind + account + body),
          body,
        }),
      message,
    );
  }
  if (!data || error === 428)
    return <SectionStatus error={error} retry={retry} />;
  return (
    <>
      <section>
        <div className="list-head">
          <h2>{t("Who has this delegation")}</h2>
        </div>
        {items.length ? (
          <ul className="settings-list">
            {items.map(({ account_id, account_name, expires_at }) => {
              const name =
                account_name ?? t("Account {id}", { id: account_id });
              const expired =
                expires_at !== null && Date.parse(expires_at) <= Date.now();
              return (
                <li key={account_id}>
                  <Face person={{ name }} workspace="" />
                  <div>
                    <strong>{name}</strong>
                    <span>
                      {expires_at === null
                        ? t("Revoked::delegation")
                        : `${expired ? t("Expired on") : t("Until::day")} ${moment(expires_at)}`}
                    </span>
                  </div>
                  {asking === account_id ? (
                    <Confirm
                      label={t("Revoke the delegation of {name}", { name })}
                      effect={t(
                        "They can no longer: {delegation}. What they have already done stays.",
                        { delegation: lowered(t(delegationKinds[kind].name)) },
                      )}
                      action={t("Revoke the delegation")}
                      busy={change.busy}
                      confirm={() =>
                        void put(
                          account_id,
                          null,
                          t("Delegation revoked: {name}.", { name }),
                        ).then((saved) => saved && setAsking(""))
                      }
                      cancel={() => setAsking("")}
                    />
                  ) : (
                    expires_at !== null &&
                    !expired && (
                      <button
                        type="button"
                        className="button"
                        onClick={() => {
                          change.clear();
                          setAsking(account_id);
                        }}
                      >
                        {t("Revoke")}
                        <span className="visually-hidden"> {name}</span>
                      </button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>{t("No one, for now.")}</p>
        )}
        {pager}
      </section>
      {change.feedback}
      <section>
        <div className="list-head">
          <h2>{t("Assign or renew")}</h2>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!person) return;
            void put(
              person.id,
              expiryIn(days),
              t("Delegation assigned: {name}.", { name: person.name }),
            ).then((saved) => saved && setPerson(null));
          }}
        >
          <PersonField label={t("Person")} value={person} change={setPerson} />
          <DurationField days={days} change={setDays} />
          <div className="actions">
            <button
              className="button primary"
              disabled={change.busy || !person}
            >
              {t("Assign the delegation")}
            </button>
          </div>
        </form>
      </section>
    </>
  );
}

/** Lets one person hand over the work of one other, and nothing else. */
export function HandoverDelegation() {
  const [scope, setScope] = useState<Scope | null>(null);
  const [operator, setOperator] = useState<Person | null>(null);
  const [member, setMember] = useState<Person | null>(null);
  const same = operator !== null && operator.id === member?.id;
  return (
    <AreaSection
      object="trolley"
      title={t("Handover")}
      summary={t(
        "Entrust someone with the departure of a single person, with their projects, shared tasks, events and folders.",
      )}
    >
      <div className="place-form">
        <ScopeField
          kind="workspace"
          value={scope}
          change={(next) => {
            setScope(next);
            setOperator(null);
            setMember(null);
          }}
        />
        {scope && (
          <>
            <PersonField
              key={"operator" + scope.id}
              label={t("Who takes care of it")}
              workspace={scope.id}
              value={operator}
              change={setOperator}
            />
            <PersonField
              key={"member" + scope.id}
              label={t("Who leaves the workspace")}
              workspace={scope.id}
              value={member}
              change={setMember}
            />
          </>
        )}
        {same && <p>{t("Choose two different people.")}</p>}
      </div>
      {scope && operator && member && !same && (
        <Handover
          key={operator.id + member.id}
          path={`platform/offboarding-delegations/${scope.id}/${operator.id}/${member.id}`}
          operator={operator.name}
          member={member.name}
        />
      )}
    </AreaSection>
  );
}

function Handover({
  path,
  operator,
  member,
}: {
  path: string;
  operator: string;
  member: string;
}) {
  const { revision } = useScreen();
  const moment = useMoment();
  const receipt = useReceipt();
  const change = useChange({
    ...messages,
    422: msg(
      "The person who takes care of it must already be able to administer the people of the workspace, at least until the chosen expiry.",
    ),
  });
  const { data, error, retry } = useResource<{
    expires_at: string | null;
    revision: number;
  }>(path, revision);
  const [days, setDays] = useState<Days>(7);
  const [asking, setAsking] = useState(false);
  if (!data || error === 428)
    return <SectionStatus error={error} retry={retry} />;
  const active =
    data.expires_at !== null && Date.parse(data.expires_at) > Date.now();
  function put(expires_at: string | null, message: string) {
    const body = JSON.stringify({
      revision: data!.revision,
      expected_expires_at: data!.expires_at,
      expires_at,
    });
    return change.save(
      () =>
        request(path, {
          method: "PUT",
          headers: receipt(path + body),
          body,
        }),
      message,
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void put(expiryIn(days), t("Delegation assigned."));
      }}
    >
      <p>
        {active
          ? t("{operator} can hand over the work of {member} until {moment}.", {
              operator,
              member,
              moment: moment(data.expires_at!),
            })
          : t("{operator} has no delegation for {member}.", {
              operator,
              member,
            })}
      </p>
      <DurationField days={days} change={setDays} />
      {change.feedback}
      {asking && active ? (
        <Confirm
          label={t("Revoke the delegation")}
          effect={t(
            "{operator} will no longer be able to hand over the work of {member}.",
            { operator, member },
          )}
          action={t("Revoke the delegation")}
          busy={change.busy}
          confirm={() =>
            void put(null, t("Delegation revoked.")).then(
              (saved) => saved && setAsking(false),
            )
          }
          cancel={() => setAsking(false)}
        />
      ) : (
        <div className="actions">
          <button className="button primary" disabled={change.busy}>
            {active ? t("Renew the delegation") : t("Assign the delegation")}
          </button>
          {active && (
            <button
              type="button"
              className="button"
              onClick={() => setAsking(true)}
            >
              {t("Revoke")}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
