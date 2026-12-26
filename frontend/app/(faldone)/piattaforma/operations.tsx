import { useState } from "react";
import { request } from "../../model";
import { Confirm } from "../amministrazione/parts";
import { useReceipt, useResource, useScreen } from "../workspace";
import { useChange, useMoment, usePlace, type State } from "./parts";
import { SubjectSheet } from "./subject-sheet";

export type OperationKind = "export" | "restore" | "decommission";
const kinds: Record<
  OperationKind,
  {
    name: string;
    ask: string;
    effect: string;
    states: State[];
    needs: string;
  }
> = {
  export: {
    name: "Esportazione",
    ask: "Chiedi l’esportazione",
    effect:
      "Prepara un file con i contenuti condivisi del workspace. Quelli privati restano fuori.",
    states: ["active", "suspended", "archived"],
    needs: "Prima attiva il workspace.",
  },
  restore: {
    name: "Ripristino",
    ask: "Chiedi il ripristino",
    effect: "Riporta i dati a una copia che ha già superato la verifica.",
    states: ["suspended", "archived"],
    needs: "Prima sospendi il workspace.",
  },
  decommission: {
    name: "Dismissione",
    ask: "Chiedi la dismissione",
    effect:
      "Archivia il workspace: nessuno potrà più entrare. I dati restano e il workspace si può riattivare.",
    states: ["suspended"],
    needs: "Prima sospendi il workspace.",
  },
};
const outcomes = {
  requested: "aspetta una firma",
  approved: "approvata, aspetta di essere eseguita",
  rejected: "rifiutata",
  completed: "completata",
  failed: "non riuscita",
};

interface Operation {
  operation_id: string;
  kind: OperationKind;
  state: keyof typeof outcomes;
  occurred_at: string;
}
interface Operations {
  items: Operation[];
  can_request: boolean;
  restore_evidence?: { id: string; occurred_at: string } | null;
}

export function OperationsSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/operations`;
  const resource = useResource<Operations>(path, revision);
  const moment = useMoment();
  return (
    <SubjectSheet
      title="Esporta, ripristina o dismetti"
      object="box"
      workspace={workspace}
      resource={resource}
    >
      {(data) => (
        <>
          {data.can_request && (
            <Request path={path} workspace={workspace} data={data} />
          )}
          <section>
            <h3>Richieste</h3>
            {data.items.length ? (
              <ul className="settings-list">
                {data.items.map((item) => (
                  <li key={item.operation_id}>
                    <div>
                      <strong>{kinds[item.kind].name}</strong>
                      <span>
                        {moment(item.occurred_at)}: {outcomes[item.state]}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Nessuna richiesta finora.</p>
            )}
          </section>
        </>
      )}
    </SubjectSheet>
  );
}

function Request({
  path,
  workspace,
  data,
}: {
  path: string;
  workspace: string;
  data: Operations;
}) {
  const { place } = usePlace("workspace", workspace);
  const moment = useMoment();
  const receipt = useReceipt();
  const change = useChange({
    409: "C’è già una richiesta in corso per questo workspace. Aspetta che si chiuda o che passino 24 ore.",
    422: "Lo stato del workspace è cambiato, oppure la verifica del ripristino non vale più.",
  });
  const [kind, setKind] = useState<OperationKind>("export");
  const { effect, states, needs, ask } = kinds[kind];
  const evidence = data.restore_evidence;
  const pending = data.items.some(
    ({ state, occurred_at }) =>
      state === "requested" && Date.now() - Date.parse(occurred_at) < 86400000,
  );
  const blocked = pending
    ? "Una richiesta aspetta già una firma. Potrai farne un’altra quando si chiude o dopo 24 ore."
    : place && !states.includes(place.state)
      ? needs
      : kind === "restore" && !evidence
        ? "Serve una verifica di ripristino completa e superata nelle ultime 24 ore."
        : "";
  async function send() {
    const body = JSON.stringify({
      kind,
      evidence_id: kind === "restore" ? evidence?.id : null,
    });
    // The key names the request, so a repeated answer adds no second one.
    await change.save(
      () =>
        request(`${path}/${receipt(body)["Idempotency-Key"]}`, {
          method: "POST",
          body,
        }),
      "Richiesta inviata. Ora serve la firma di un’altra persona.",
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="choices" role="group" aria-label="Operazione">
        {(Object.keys(kinds) as OperationKind[]).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === kind}
            onClick={() => {
              change.clear();
              setKind(option);
            }}
          >
            {kinds[option].name}
          </button>
        ))}
      </div>
      <p>{effect}</p>
      {kind === "restore" && evidence && (
        <p>Verifica superata il {moment(evidence.occurred_at)}.</p>
      )}
      <p className="quiet">
        Un’altra persona la approva entro 24 ore. Poi la esegue chi gestisce il
        servizio.
      </p>
      {blocked && <p>{blocked}</p>}
      {change.feedback}
      <div className="actions">
        <button
          className="button primary"
          disabled={change.busy || !place || Boolean(blocked)}
        >
          {ask}
        </button>
      </div>
    </form>
  );
}

export interface AwaitingOperation {
  workspace_id: string;
  workspace_name: string;
  operation_id: string;
  kind: OperationKind;
  occurred_at: string;
  requested_by_name: string;
}
const verbs = {
  export: "Esportare",
  restore: "Ripristinare",
  decommission: "Dismettere",
};

/** Yellow, because the reader has a decision to make. */
export function Signatures({
  items,
  offer,
}: {
  items: AwaitingOperation[];
  /** Opens the proposal to take over the platform, when there is one. */
  offer?: () => void;
}) {
  const [done, setDone] = useState("");
  const count = items.length + (offer ? 1 : 0);
  if (!count && !done) return null;
  return (
    <aside className="signatures" aria-label="Aspetta la tua firma">
      <div className="queue-card">
        <div className="queue-head">
          <h2>{count ? "Serve la tua firma" : "Tutto firmato"}</h2>
          <span className="queue-count" aria-hidden="true">
            {count}
          </span>
        </div>
        <div role="status">{done && <p>{done}</p>}</div>
        <ul>
          {offer && (
            <li>
              <p>
                <strong>Diventare titolare della piattaforma</strong>
              </p>
              <p>Ti hanno proposto di subentrare.</p>
              <div className="actions">
                <button type="button" className="button" onClick={offer}>
                  Guarda e decidi
                </button>
              </div>
            </li>
          )}
          {items.map((item) => (
            <Signature key={item.operation_id} item={item} done={setDone} />
          ))}
        </ul>
        {items.length > 0 && (
          <p className="signatures-note">
            Ogni firma chiede un accesso recente con doppia verifica e resta nel
            registro.
          </p>
        )}
      </div>
    </aside>
  );
}

function Signature({
  item,
  done,
}: {
  item: AwaitingOperation;
  done: (message: string) => void;
}) {
  const moment = useMoment();
  const change = useChange({
    409: "La richiesta non si può più firmare: è scaduta, è già stata decisa o il workspace è cambiato.",
  });
  const [approved, setApproved] = useState<boolean | null>(null);
  const title = `${verbs[item.kind]} ${item.workspace_name}`;
  async function decide(value: boolean) {
    done("");
    const saved = await change.save(
      () =>
        request(
          `platform/workspaces/${item.workspace_id}/operations/${item.operation_id}/review`,
          { method: "POST", body: JSON.stringify({ approved: value }) },
        ),
      "",
    );
    if (saved) done(`${title}: ${value ? "hai approvato" : "hai rifiutato"}.`);
  }
  return (
    <li>
      <p>
        <strong>{title}</strong>
      </p>
      <p>
        Richiesta da {item.requested_by_name}, {moment(item.occurred_at)}.
      </p>
      {change.feedback}
      {approved === null ? (
        <div className="actions">
          <button
            type="button"
            className="button primary"
            onClick={() => setApproved(true)}
          >
            Approva<span className="visually-hidden"> {title}</span>
          </button>
          <button
            type="button"
            className="button"
            onClick={() => setApproved(false)}
          >
            Rifiuta<span className="visually-hidden"> {title}</span>
          </button>
        </div>
      ) : (
        <Confirm
          label={`${approved ? "Approva" : "Rifiuta"} ${title}?`}
          effect={
            approved
              ? kinds[item.kind].effect
              : "La richiesta si chiude. Per riprovare ne servirà una nuova."
          }
          action={approved ? "Firma e approva" : "Firma e rifiuta"}
          busy={change.busy}
          confirm={() => void decide(approved)}
          cancel={() => {
            change.clear();
            setApproved(null);
          }}
        />
      )}
    </li>
  );
}
