import { useState } from "react";
import { request } from "../../model";
import { usePages } from "../pages";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { useTypedQuery } from "../typed-query";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";
import { useMember, type Member, type MemberPage } from "./members";
import { freshReason, handoverList, type HandoverCounts } from "./parts";

interface Preview {
  revision: number;
  fingerprint: string;
  counts: HandoverCounts;
  /** Null until a successor is chosen. */
  eligible: boolean | null;
  blockers: string[];
}
type Successor = Pick<Member, "id" | "name">;

const blockers: Record<string, string> = {
  successor_unavailable: "Chi riceve deve avere un accesso attivo.",
  project_membership:
    "Chi riceve deve far parte di tutti i progetti coinvolti.",
  calendar_participation:
    "Chi riceve deve partecipare agli appuntamenti da passare.",
  calendar_project_manager:
    "Chi riceve deve poter gestire gli appuntamenti dei progetti coinvolti.",
  calendar_publisher:
    "Chi riceve deve poter pubblicare gli eventi per tutto il workspace.",
  modules_unavailable:
    "Uno dei moduli coinvolti è disattivato. Riattivalo prima di continuare.",
  finance_approvals:
    "Ci sono spese che questa persona deve ancora approvare. Vanno decise prima.",
};

/** Hands company work over to somebody else and revokes the access. */
export function HandoverSheet({ id }: { id: string }) {
  const { id: workspace, revision, refresh } = useWorkspace();
  const { member } = useMember(id);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const receipt = useReceipt();
  const [successor, setSuccessor] = useState<Successor | null>(null);
  const [result, setResult] = useState<string[] | null>(null);
  const path = `workspaces/${workspace}/admin/members/${id}/offboarding`;
  const plan = useResource<Preview>(
    result
      ? null
      : path +
          (successor
            ? "?" + new URLSearchParams({ successor: successor.id })
            : ""),
    revision,
  );
  // The totals do not depend on who receives them.
  const [counts, setCounts] = useState<HandoverCounts | null>(null);
  if (plan.data && plan.data.counts !== counts) setCounts(plan.data.counts);
  const list = counts ? handoverList(counts) : [];
  const name = member?.name ?? "questa persona";
  const ready =
    plan.data &&
    plan.data.blockers.length === 0 &&
    (list.length ? plan.data.eligible : !successor);

  async function complete() {
    if (!plan.data) return;
    const body = JSON.stringify({
      successor_id: successor?.id ?? null,
      revision: plan.data.revision,
      fingerprint: plan.data.fingerprint,
    });
    const saved = await run(
      () =>
        request<{ counts: HandoverCounts }>(path, {
          method: "PUT",
          headers: receipt(body),
          body,
        }),
      {
        409: "Nel frattempo qualcosa è cambiato. Controlla di nuovo che cosa passa, poi conferma.",
      },
    );
    if (saved) setResult(handoverList(saved.value.counts));
  }

  return (
    <Sheet
      title="Passaggio di consegne"
      kind={member?.name ?? "Persona"}
      object="administration"
    >
      {result ? (
        <div role="status">
          <p>L’accesso di {name} è revocato.</p>
          {result.length > 0 && successor && (
            <p>
              {successor.name} ha ricevuto {result.join(", ")}.
            </p>
          )}
        </div>
      ) : plan.error === 428 ? (
        <FreshSignIn reason={freshReason} confirmed={refresh} />
      ) : plan.error === 409 ? (
        <p>L’accesso di questa persona è già stato revocato.</p>
      ) : !counts || (plan.error !== undefined && !plan.data) ? (
        <SheetStatus error={plan.error} retry={plan.retry} />
      ) : (
        <>
          <section>
            <h3>Che cosa passa</h3>
            {list.length ? (
              <ul className="plain-list">
                {list.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : (
              <p>Non ha lavoro del workspace da passare.</p>
            )}
            <p className="quiet">
              Le note e le attività private non si trasferiscono e non diventano
              visibili a nessuno.
            </p>
            {plan.data && plan.data.blockers.length > 0 && (
              <div className="problem">
                <p>Prima di continuare:</p>
                <ul>
                  {plan.data.blockers.map((blocker) => (
                    <li key={blocker}>
                      {blockers[blocker] ??
                        "Serve un altro intervento prima del passaggio."}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
          <section>
            {list.length > 0 && (
              <Successors
                departing={id}
                chosen={successor}
                choose={(next) => {
                  clear();
                  setSuccessor(next);
                }}
              />
            )}
            <Problem>{problem}</Problem>
            {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
            {!plan.data
              ? successor && (
                  <p role="status">Controllo se può ricevere tutto…</p>
                )
              : ready && (
                  <>
                    <p>
                      {successor
                        ? `Tutto passa a ${successor.name} (codice ${successor.id.slice(-8)}). `
                        : ""}
                      {name} non farà più parte del workspace, dei suoi progetti
                      e dei suoi team. Gli inviti che ha mandato smettono di
                      valere. Non si può annullare.
                    </p>
                    <div className="actions">
                      <button
                        type="button"
                        className="button primary"
                        disabled={busy}
                        onClick={() => void complete()}
                      >
                        {list.length
                          ? "Passa tutto e revoca l’accesso"
                          : "Revoca l’accesso"}
                      </button>
                    </div>
                  </>
                )}
          </section>
        </>
      )}
    </Sheet>
  );
}

function Successors({
  departing,
  chosen,
  choose,
}: {
  departing: string;
  chosen: Successor | null;
  choose: (successor: Successor) => void;
}) {
  const { id: workspace } = useWorkspace();
  const [query, setQuery] = useState("");
  const [text, setText] = useTypedQuery(query, setQuery);
  const { data, items, pager, error, retry } = usePages<MemberPage, Member>(
    `workspaces/${workspace}/admin/members?` +
      new URLSearchParams({ q: query, status: "active", role: "all" }),
    ({ members }) => members.filter(({ id }) => id !== departing),
    "after",
    "Mostra altre persone",
  );
  return (
    <>
      <label className="field">
        Chi riceve
        <input
          type="search"
          className="input"
          placeholder="Cerca per nome"
          maxLength={160}
          value={text}
          onChange={({ target }) => setText(target.value)}
        />
      </label>
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : items.length ? (
        <div className="choices" role="group" aria-label="Scegli chi riceve">
          {items.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              aria-pressed={chosen?.id === id}
              onClick={() => choose({ id, name })}
            >
              {name}
              {items.some((other) => other.name === name && other.id !== id) &&
                ` (${id.slice(-8)})`}
            </button>
          ))}
        </div>
      ) : (
        <p role="status">Nessun’altra persona attiva con questo nome.</p>
      )}
      {data && pager}
    </>
  );
}
