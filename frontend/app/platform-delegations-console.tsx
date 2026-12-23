"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

export const platformDelegationLabels = {
  workspace_operator: "Gestione workspace",
  holding_operator: "Gestione holding",
  workspace_audit_reader: "Audit workspace",
  holding_audit_reader: "Audit holding",
  workspace_recovery_reader: "Backup e ripristino del workspace",
  workspace_provisioner: "Creazione workspace",
  holding_provisioner: "Creazione holding",
};
type Kind = keyof typeof platformDelegationLabels;
type Scope = { kind: Kind; id: string };
type Grant = {
  account_id: string;
  expires_at: string | null;
  revision: number;
};
type Page = { items: Grant[]; next: string | null };
type ScopeOption = {
  id: string;
  name: string;
  state: keyof typeof scopeStates;
};
type ScopePage = { items: ScopeOption[]; next: string | null };
const uuidPattern = "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const scopeStates = {
  active: "Attivo",
  draft: "Bozza",
  suspended: "Sospeso",
  archived: "Archiviato",
};

const clock = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

const errors: Record<number, string> = {
  400: "Controlla gli identificativi e la scadenza inseriti.",
  401: "Accedi di nuovo a Forma per continuare.",
  403: "La gestione delle deleghe richiede il ruolo di Owner.",
  404: "L’account o l’ambito indicato non è disponibile.",
  409: "La delega è cambiata. Aggiorna l’elenco e selezionala di nuovo.",
  422: "Verifica che l’account sia idoneo e che la scadenza sia valida.",
};

export function ScopePicker({
  domain,
  selected,
  select,
}: {
  domain: "workspace" | "holding";
  selected: string;
  select: (id: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState<ScopePage | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState(false);
  const active = useRef<AbortController>(null);
  const search = useCallback(
    async (query: string, after?: string) => {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      setBusy(true);
      setProblem(false);
      if (!after) setPage(null);
      const params = new URLSearchParams({ q: query });
      if (after) params.set("after", after);
      try {
        const data = await request<ScopePage>(
          "platform/governance/scopes/" + domain + "?" + params,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted)
          setPage((current) => ({
            ...data,
            items:
              after && current ? [...current.items, ...data.items] : data.items,
          }));
      } catch {
        if (!controller.signal.aborted) setProblem(true);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [domain],
  );
  useEffect(() => {
    void search("");
    return () => active.current?.abort();
  }, [search]);
  return (
    <>
      <label>
        Cerca {domain}
        <input
          type="search"
          value={filter}
          maxLength={160}
          onChange={(event) => setFilter(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              setApplied(filter);
              select("");
              void search(filter);
            }
          }}
        />
      </label>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          setApplied(filter);
          select("");
          void search(filter);
        }}
      >
        Cerca
      </button>
      {busy && <small role="status">Ricerca ambiti…</small>}
      {problem && (
        <p role="alert">
          Ricerca non riuscita. Riprova oppure usa l’ID dell’ambito.
        </p>
      )}
      {page &&
        (page.items.length > 0 ? (
          <label>
            {domain === "workspace" ? "Workspace" : "Holding"}
            <select
              value={
                page.items.some(({ id }) => selected === id) ? selected : ""
              }
              onChange={(event) => select(event.target.value)}
            >
              <option value="">Seleziona</option>
              {page.items.map(({ id, name, state }) => (
                <option key={id} value={id}>
                  {name} · {scopeStates[state]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <small role="status">Nessun ambito corrispondente.</small>
        ))}
      {page?.next && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void search(applied, page.next ?? undefined)}
        >
          Mostra altri ambiti
        </button>
      )}
    </>
  );
}

function DelegationList({ scope }: { scope: Scope }) {
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<Grant | null>(null);
  const [account, setAccount] = useState("");
  const [expires, setExpires] = useState("");
  const [revoke, setRevoke] = useState(false);
  const active = useRef<AbortController>(null);
  const receipt = useRef<{ fingerprint: string; key: string } | null>(null);
  const editor = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const revokeTrigger = useRef<HTMLButtonElement>(null);
  const path = "platform/delegations/" + scope.kind;

  const load = useCallback(
    async (cursor?: string) => {
      const signal = active.current?.signal;
      if (!signal) return;
      setBusy(true);
      setProblem(null);
      const params = new URLSearchParams();
      if (scope.id) params.set("scope_id", scope.id);
      if (cursor) params.set("after", cursor);
      try {
        const next = await request<Page>(
          path + (params.size ? "?" + params : ""),
          { signal },
        );
        if (!signal.aborted)
          setPage((previous) => ({
            ...next,
            items:
              cursor && previous
                ? [...previous.items, ...next.items]
                : next.items,
          }));
      } catch (failure) {
        if (!signal.aborted) {
          setProblem(failure instanceof ApiError ? failure.status : 500);
          setPage(null);
        }
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [path, scope.id],
  );

  useEffect(() => {
    const control = new AbortController();
    active.current = control;
    void load();
    return () => control.abort();
  }, [load]);
  useEffect(() => {
    if (editing) editor.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (revoke) back.current?.focus();
  }, [revoke]);

  async function save(remove: boolean) {
    const signal = active.current?.signal;
    if (!signal || !page || busy || (remove && !editing?.expires_at)) return;
    const target = account.trim().toLowerCase();
    const expiry = remove ? null : new Date(expires + "Z");
    if (
      expiry &&
      (!Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now())
    ) {
      setProblem(422);
      return;
    }
    const body = JSON.stringify({
      ...(scope.id && { scope_id: scope.id }),
      revision: editing?.revision ?? 0,
      expected_expires_at: editing?.expires_at ?? null,
      expires_at: expiry?.toISOString() ?? null,
    });
    const fingerprint = target + body;
    if (receipt.current?.fingerprint !== fingerprint)
      receipt.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setProblem(null);
    setNote("");
    try {
      await request(path + "/" + target, {
        method: "PUT",
        signal,
        body,
        headers: { "Idempotency-Key": receipt.current.key },
      });
      if (signal.aborted) return;
      receipt.current = null;
      setEditing(null);
      setAccount("");
      setExpires("");
      setRevoke(false);
      setNote(remove ? "Delega revocata." : "Delega salvata.");
      await load();
    } catch (failure) {
      if (!signal.aborted) {
        const code = failure instanceof ApiError ? failure.status : 500;
        if ([401, 403, 428].includes(code)) setPage(null);
        setProblem(code);
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function select(grant: Grant) {
    setEditing(grant);
    setAccount(grant.account_id);
    setExpires(grant.expires_at?.slice(0, 16) ?? "");
    setProblem(null);
    setNote("");
  }

  function clear() {
    setEditing(null);
    setAccount("");
    setExpires("");
    setRevoke(false);
    setProblem(null);
  }

  return (
    <section aria-label="Deleghe dell’ambito selezionato" aria-busy={busy}>
      <h3 className="platform-account-reference">
        {platformDelegationLabels[scope.kind]}
        {scope.id && (
          <small className="platform-scope-reference">{scope.id}</small>
        )}
      </h3>
      {note && <p role="status">{note}</p>}
      {!page && busy && <p role="status">Caricamento deleghe…</p>}
      {problem === 428 ? (
        <>
          <FreshLogin
            membership
            newTab
            confirmed={() => void load()}
            description="Conferma l’accesso con autenticazione a più fattori per gestire le deleghe."
          />
          <button
            type="button"
            className="secondary"
            onClick={() => void load()}
          >
            Ricarica dopo la verifica
          </button>
        </>
      ) : problem !== null ? (
        <>
          <p role="alert">
            {errors[problem] ??
              "Impossibile completare l’operazione sulle deleghe."}
          </p>
          {(problem === 409 || (!page && problem >= 500)) && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                clear();
                void load();
              }}
            >
              Aggiorna elenco
            </button>
          )}
        </>
      ) : null}
      {page && (
        <>
          {page.items.length === 0 ? (
            <p className="empty">
              Nessuna delega registrata per questo ambito.
            </p>
          ) : (
            <ul className="list">
              {page.items.map((grant) => (
                <li className="project-team-row" key={grant.account_id}>
                  <div className="project-row">
                    <div className="row-body">
                      <strong className="platform-account-reference">
                        {grant.account_id}
                      </strong>
                      <small>
                        {grant.expires_at ? (
                          <>
                            <span>
                              {new Date(grant.expires_at).getTime() > Date.now()
                                ? "Scade il "
                                : "Scaduta il "}
                            </span>
                            <time dateTime={grant.expires_at}>
                              {clock.format(new Date(grant.expires_at))} UTC
                            </time>
                          </>
                        ) : (
                          "Revocata"
                        )}
                      </small>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || revoke}
                    aria-label={"Configura delega per " + grant.account_id}
                    onClick={() => select(grant)}
                  >
                    Configura
                  </button>
                </li>
              ))}
            </ul>
          )}
          {page.next && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void load(page.next ?? undefined)}
            >
              Mostra altre deleghe
            </button>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save(false);
            }}
          >
            {revoke ? (
              <fieldset disabled={busy || problem === 409}>
                <legend>Revocare la delega?</legend>
                <p className="platform-account-reference">
                  L’account {account} perderà l’accesso associato a questa
                  delega.
                </p>
                <div className="platform-governance-actions">
                  <button
                    type="button"
                    className="secondary"
                    ref={back}
                    onClick={() => {
                      setRevoke(false);
                      requestAnimationFrame(() =>
                        revokeTrigger.current?.focus(),
                      );
                    }}
                  >
                    Indietro
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => void save(true)}
                  >
                    Conferma revoca
                  </button>
                </div>
              </fieldset>
            ) : (
              <fieldset disabled={busy || problem === 409}>
                <legend>
                  {editing ? "Modifica delega" : "Assegna delega"}
                </legend>
                <label>
                  ID account da delegare
                  <input
                    value={account}
                    onChange={(event) => setAccount(event.target.value)}
                    readOnly={Boolean(editing)}
                    pattern={uuidPattern}
                    maxLength={36}
                    autoComplete="off"
                    required
                  />
                </label>
                <label>
                  Scadenza (UTC)
                  <input
                    ref={editor}
                    type="datetime-local"
                    value={expires}
                    onChange={(event) => setExpires(event.target.value)}
                    required
                  />
                </label>
                <div className="platform-governance-actions">
                  <button type="submit" className="secondary">
                    Salva delega
                  </button>
                  {editing && (
                    <button type="button" className="secondary" onClick={clear}>
                      Aggiungi un’altra delega
                    </button>
                  )}
                  {editing?.expires_at && (
                    <button
                      type="button"
                      className="secondary"
                      ref={revokeTrigger}
                      onClick={() => setRevoke(true)}
                    >
                      Revoca delega
                    </button>
                  )}
                </div>
              </fieldset>
            )}
          </form>
        </>
      )}
    </section>
  );
}

export function PlatformDelegationsConsole() {
  const [kind, setKind] = useState<Kind>("workspace_operator");
  const [identifier, setIdentifier] = useState("");
  const [scope, setScope] = useState<Scope | null>(null);
  const scoped = !kind.endsWith("_provisioner");
  const domain = kind.startsWith("workspace_") ? "workspace" : "holding";
  function selectScope(id: string) {
    setIdentifier(id);
    setScope(null);
  }

  return (
    <section className="card" aria-labelledby="delegations-heading">
      <h2 id="delegations-heading">Deleghe</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setScope({ kind, id: scoped ? identifier.trim().toLowerCase() : "" });
        }}
      >
        <fieldset>
          <legend>Ambito delle deleghe</legend>
          <label>
            Tipo di delega
            <select
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as Kind);
                setIdentifier("");
                setScope(null);
              }}
            >
              {Object.entries(platformDelegationLabels).map(
                ([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ),
              )}
            </select>
          </label>
          {scoped && (
            <>
              <ScopePicker
                key={domain}
                domain={domain}
                selected={identifier}
                select={selectScope}
              />
              <label>
                {domain === "workspace" ? "ID workspace" : "ID holding"}
                <input
                  value={identifier}
                  onChange={(event) => selectScope(event.target.value)}
                  pattern={uuidPattern}
                  maxLength={36}
                  autoComplete="off"
                  required
                />
              </label>
            </>
          )}
          <button type="submit" className="secondary">
            Apri deleghe
          </button>
        </fieldset>
      </form>
      {scope && <DelegationList scope={scope} key={scope.kind + scope.id} />}
    </section>
  );
}
