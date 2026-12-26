import { useState } from "react";
import { request } from "../../model";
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
const called = ({ id, name }: Account) => name ?? "Account " + id;

/** The platform has one owner. Passing it on takes both people. */
export function OwnershipSection() {
  const { revision, profile } = useScreen();
  const { data, error, retry } = useResource<Ownership>(path, revision);
  const moment = useMoment();
  const receipt = useReceipt();
  const change = useChange({
    404: "La persona scelta o la proposta non è più disponibile.",
    409: "La successione è cambiata nel frattempo. Ho ricaricato i dati: controlla e riprova.",
    422: "Questa persona non può diventare titolare. Controlla che il suo account sia attivo.",
  });
  const [person, setPerson] = useState<Person | null>(null);
  const [asking, setAsking] = useState(false);
  if (!data || error === 428)
    return (
      <AreaSection
        object="crown"
        title="Titolare"
        summary="Chi assegna le deleghe. Non legge i contenuti dei workspace."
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
      title="Titolare"
      summary="Chi assegna le deleghe. Non legge i contenuti dei workspace."
    >
      <div className="person">
        <Face person={{ name: called(owner) }} workspace="" />
        <span>
          <strong>{called(owner)}</strong>
          <span>È titolare della piattaforma</span>
        </span>
      </div>
      {offer && (
        <p>
          {can_accept
            ? "Ti ha proposto di subentrare"
            : `Ha proposto di subentrare a ${called(offer.nominee)}`}
          . La proposta scade il {moment(offer.expires_at)}.
        </p>
      )}
      {change.feedback}
      {offer && (can_accept || can_cancel) ? (
        asking ? (
          <Confirm
            label={can_accept ? "Diventa titolare" : "Ritira la proposta"}
            effect={
              can_accept
                ? `Diventi titolare al posto di ${called(owner)}, che perde subito questo ruolo. Per tornare indietro dovrai proporlo tu.`
                : `${called(offer.nominee)} non potrà più accettare.`
            }
            action={can_accept ? "Accetta e subentra" : "Ritira la proposta"}
            busy={change.busy}
            confirm={() =>
              void (can_accept
                ? send("accept", "Ora sei titolare della piattaforma.")
                : send("cancel", "Proposta ritirata."))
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
              {can_accept ? "Diventa titolare" : "Ritira la proposta"}
            </button>
          </div>
        )
      ) : (
        can_offer && (
          <section>
            <div className="list-head">
              <h2>Proponi un successore</h2>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (person) setAsking(true);
              }}
            >
              <PersonField
                label="Chi vorresti al tuo posto"
                value={person}
                change={(next) => {
                  setPerson(next);
                  setAsking(false);
                }}
              />
              {asking && person ? (
                <Confirm
                  label="Invia la proposta"
                  effect={`Resti titolare finché ${person.name} non accetta. Puoi ritirare la proposta prima di allora.`}
                  action="Invia la proposta"
                  busy={change.busy}
                  confirm={() =>
                    void send("offer", "Proposta inviata.", person.id)
                  }
                  cancel={() => setAsking(false)}
                />
              ) : (
                <div className="actions">
                  <button className="button" disabled={!person}>
                    Prepara la proposta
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
      title="Password"
      summary="Aiuta chi non riesce più a entrare. Non vedrai mai la sua password."
    >
      {!access.data || access.error === 428 ? (
        <SectionStatus error={access.error} retry={access.retry} />
      ) : !access.data.enabled ? (
        <p>
          L’invio dei link per cambiare la password non è configurato su questa
          piattaforma.
        </p>
      ) : (
        <div className="place-form">
          <PersonField label="Persona" value={person} change={setPerson} />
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
