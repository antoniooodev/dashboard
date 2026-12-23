"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./fresh-login";
const kindLabels = {
  export: "Esportazione",
  restore: "Ripristino",
  decommission: "Dismissione",
};
const stateLabels = {
  requested: "In attesa di approvazione",
  approved: "Approvata",
  rejected: "Respinta",
  completed: "Completata",
  failed: "Fallita",
};
type Kind = keyof typeof kindLabels;
type Operation = {
  operation_id: string;
  kind: Kind;
  state: keyof typeof stateLabels;
  evidence_id: string | null;
  requested_by: string;
  occurred_at: string;
};
type Data = { items: Operation[]; can_review: boolean; can_request: boolean };

export function WorkspaceOperations({ workspace }: { workspace: string }) {
  const path = "platform/workspaces/" + workspace + "/operations";
  const [data, setData] = useState<Data | null>(null);
  const [kind, setKind] = useState<Kind>("export");
  const [evidence, setEvidence] = useState("");
  const [problem, setProblem] = useState(0);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(true);
  const [account, setAccount] = useState("");
  const [revision, setRevision] = useState(0);
  const pendingRequest = useRef<{ key: string; body: string } | null>(null);
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      request<Data>(path, { signal: abort.signal }),
      request<{ account_id: string }>("me", { signal: abort.signal }),
    ]).then(
      ([result, me]) => {
        if (!abort.signal.aborted) {
          setData(result);
          setAccount(me.account_id);
          setBusy(false);
        }
      },
      (error) => {
        if (!abort.signal.aborted) {
          setProblem(error instanceof ApiError ? error.status : 500);
          setBusy(false);
        }
      },
    );
    return () => abort.abort();
  }, [path, revision]);
  async function submit(route: string, body: string) {
    setBusy(true);
    setProblem(0);
    setMessage("");
    try {
      await request(path + "/" + route, { method: "POST", body });
      pendingRequest.current = null;
      setMessage("Decisione registrata.");
      refresh();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.status : 500);
      setBusy(false);
    }
  }

  return (
    <section className="settings-group" aria-label="Operazioni sul workspace">
      <h3>Operazioni sul workspace</h3>
      {data?.can_request && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const body = JSON.stringify({
              kind,
              evidence_id: kind === "restore" ? evidence : null,
            });
            if (pendingRequest.current?.body !== body)
              pendingRequest.current = { key: crypto.randomUUID(), body };
            void submit(pendingRequest.current.key, body);
          }}
        >
          <fieldset disabled={busy || problem === 428}>
            <legend>Nuova richiesta</legend>
            <label>
              Operazione
              <select
                value={kind}
                onChange={(event) => setKind(event.target.value as Kind)}
              >
                {Object.entries(kindLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {kind === "restore" && (
              <label>
                ID verifica di ripristino
                <input
                  required
                  maxLength={36}
                  value={evidence}
                  onChange={(event) => setEvidence(event.target.value)}
                />
              </label>
            )}
            <button type="submit" className="secondary">
              Invia per approvazione
            </button>
          </fieldset>
        </form>
      )}
      {data &&
        (data.items.length ? (
          <ul className="list">
            {data.items.map((item) => (
              <li key={item.operation_id}>
                <strong>
                  {kindLabels[item.kind]} · {stateLabels[item.state]}
                </strong>
                <small>
                  {new Date(item.occurred_at).toLocaleString("it-IT")}
                </small>
                {item.evidence_id && <small>Verifica {item.evidence_id}</small>}
                {data.can_review &&
                  item.state === "requested" &&
                  item.requested_by !== account && (
                    <>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void submit(
                            item.operation_id + "/review",
                            JSON.stringify({ approved: true }),
                          )
                        }
                      >
                        Approva
                      </button>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void submit(
                            item.operation_id + "/review",
                            JSON.stringify({ approved: false }),
                          )
                        }
                      >
                        Respingi
                      </button>
                    </>
                  )}
              </li>
            ))}
          </ul>
        ) : (
          <p>Nessuna richiesta registrata.</p>
        ))}
      {problem === 428 ? (
        <FreshLogin
          membership
          newTab
          confirmed={() => {
            setProblem(0);
            refresh();
          }}
        />
      ) : (
        problem !== 0 && (
          <p role="alert">
            {problem === 422
              ? "Verifica lo stato del workspace e l’esito del ripristino."
              : "Operazione indisponibile. Controlla delega e richieste in corso."}
          </p>
        )
      )}
      <p role="status">{message}</p>
    </section>
  );
}
