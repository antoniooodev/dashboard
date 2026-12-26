import { useState } from "react";
import { request } from "../../model";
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
    name: "Gestire un workspace",
    scope: "workspace",
    effect: "Può rinominarlo, attivarlo, sospenderlo o archiviarlo.",
  },
  workspace_audit_reader: {
    name: "Leggere il registro di un workspace",
    scope: "workspace",
    effect: "Legge chi ha cambiato stato, nome e holding.",
  },
  workspace_recovery_reader: {
    name: "Controllare i backup di un workspace",
    scope: "workspace",
    effect: "Legge l’esito dei backup e delle verifiche di ripristino.",
  },
  holding_operator: {
    name: "Gestire una holding",
    scope: "holding",
    effect: "Può rinominarla, attivarla, sospenderla o archiviarla.",
  },
  holding_audit_reader: {
    name: "Leggere il registro di una holding",
    scope: "holding",
    effect: "Legge chi ha cambiato stato e nome.",
  },
  workspace_provisioner: {
    name: "Creare workspace",
    scope: null,
    effect: "Può creare nuovi workspace e gestirli.",
  },
  holding_provisioner: {
    name: "Creare holding",
    scope: null,
    effect: "Può creare nuove holding e gestirle.",
  },
} satisfies Record<
  string,
  { name: string; scope: Kind | null; effect: string }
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
  403: "Non puoi assegnare una delega a te.",
  404: "La persona o l’ambito scelto non è più disponibile.",
  409: "La delega è cambiata nel frattempo. Ho ricaricato l’elenco: controlla e riprova.",
  422: "Questa persona non può ricevere la delega. Controlla che il suo account sia attivo.",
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
      title="Deleghe"
      summary="Governano la piattaforma per un tempo limitato. Non danno accesso ai contenuti."
    >
      <div className="place-form">
        <label className="field">
          Che cosa permette
          <select
            className="input"
            value={kind}
            onChange={({ target }) => setKind(target.value as DelegationKind)}
          >
            {Object.entries(delegationKinds).map(([value, { name }]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <p className="quiet">{effect}</p>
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
    "Mostra altre deleghe",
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
          <h2>Chi ha questa delega</h2>
        </div>
        {items.length ? (
          <ul className="settings-list">
            {items.map(({ account_id, account_name, expires_at }) => {
              const name = account_name ?? "Account " + account_id;
              const expired =
                expires_at !== null && Date.parse(expires_at) <= Date.now();
              return (
                <li key={account_id}>
                  <Face person={{ name }} workspace="" />
                  <div>
                    <strong>{name}</strong>
                    <span>
                      {expires_at === null
                        ? "Revocata"
                        : `${expired ? "Scaduta il" : "Fino al"} ${moment(expires_at)}`}
                    </span>
                  </div>
                  {asking === account_id ? (
                    <Confirm
                      label={`Revoca la delega di ${name}`}
                      effect={`Non potrà più: ${delegationKinds[kind].name.toLowerCase()}. Ciò che ha già fatto resta.`}
                      action="Revoca la delega"
                      busy={change.busy}
                      confirm={() =>
                        void put(
                          account_id,
                          null,
                          `Delega revocata: ${name}.`,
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
                        Revoca<span className="visually-hidden"> {name}</span>
                      </button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>Nessuno, per ora.</p>
        )}
        {pager}
      </section>
      {change.feedback}
      <section>
        <div className="list-head">
          <h2>Assegna o rinnova</h2>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!person) return;
            void put(
              person.id,
              expiryIn(days),
              `Delega assegnata: ${person.name}.`,
            ).then((saved) => saved && setPerson(null));
          }}
        >
          <PersonField label="Persona" value={person} change={setPerson} />
          <DurationField days={days} change={setDays} />
          <div className="actions">
            <button
              className="button primary"
              disabled={change.busy || !person}
            >
              Assegna la delega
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
      title="Passaggio di consegne"
      summary="Affida a qualcuno l’uscita di una sola persona, con i suoi progetti, attività condivise, appuntamenti e cartelle."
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
              label="Chi se ne occupa"
              workspace={scope.id}
              value={operator}
              change={setOperator}
            />
            <PersonField
              key={"member" + scope.id}
              label="Chi lascia il workspace"
              workspace={scope.id}
              value={member}
              change={setMember}
            />
          </>
        )}
        {same && <p>Scegli due persone diverse.</p>}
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
    422: "Chi se ne occupa deve già poter amministrare le persone del workspace, almeno fino alla scadenza scelta.",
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
        void put(expiryIn(days), "Delega assegnata.");
      }}
    >
      <p>
        {active
          ? `${operator} può passare le consegne di ${member} fino al ${moment(data.expires_at!)}.`
          : `${operator} non ha una delega per ${member}.`}
      </p>
      <DurationField days={days} change={setDays} />
      {change.feedback}
      {asking && active ? (
        <Confirm
          label="Revoca la delega"
          effect={`${operator} non potrà più passare le consegne di ${member}.`}
          action="Revoca la delega"
          busy={change.busy}
          confirm={() =>
            void put(null, "Delega revocata.").then(
              (saved) => saved && setAsking(false),
            )
          }
          cancel={() => setAsking(false)}
        />
      ) : (
        <div className="actions">
          <button className="button primary" disabled={change.busy}>
            {active ? "Rinnova la delega" : "Assegna la delega"}
          </button>
          {active && (
            <button
              type="button"
              className="button"
              onClick={() => setAsking(true)}
            >
              Revoca
            </button>
          )}
        </div>
      )}
    </form>
  );
}
