"use client";

import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./fresh-login";
const capabilities = {
  "membership.audit": "Audit delle membership",
  "modules.calendar": "Calendario",
  "modules.chat": "Chat",
  "modules.finance": "Finanze",
  "modules.meetings": "Riunioni",
  "modules.notes": "Note",
  "modules.projects": "Progetti",
  "modules.storage": "Libreria",
  "modules.tasks": "Attività",
};
type Capability = keyof typeof capabilities;
type Grant = {
  account_id: string;
  expires_at: string | null;
  revision: number;
};
type Role = {
  id: string;
  name: string;
  active: boolean;
  revision: number;
  capabilities: Capability[];
};
type State = {
  owner: boolean;
  members: { id: string; name: string; role: "user" | "admin" }[];
  super_admins: Grant[];
  roles: Role[];
  grants: (Grant & { role_id: string })[];
};

export function WorkspaceScopedRoles({ workspace }: { workspace: string }) {
  const path = "platform/workspaces/" + workspace + "/scoped-roles";
  const [data, setData] = useState<State | null>(null);
  const [account, setAccount] = useState("");
  const [adminRevision, setAdminRevision] = useState<{
    role: "admin" | "user";
    revision: number;
  } | null>(null);
  const [superAccount, setSuperAccount] = useState("");
  const [roleName, setRoleName] = useState("");
  const [selected, setSelected] = useState<Capability[]>([]);
  const [roleId, setRoleId] = useState("");
  const [days, setDays] = useState(7);
  const [problem, setProblem] = useState(0);
  const [busy, setBusy] = useState(true);
  const [result, setResult] = useState("");
  const [generation, setGeneration] = useState(0);
  const refresh = () => setGeneration((n) => n + 1);

  useEffect(() => {
    const abort = new AbortController();
    request<State>(path, { signal: abort.signal }).then(
      (state) => {
        if (!abort.signal.aborted) {
          setData(state);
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
  }, [path, generation]);

  async function submit(route: string, body?: object, admin = false) {
    setBusy(true);
    setProblem(0);
    setResult("");
    try {
      const updated = await request<{
        role: "admin" | "user";
        revision: number;
      }>(
        route,
        body
          ? {
              method: "PUT",
              body: JSON.stringify(body),
              ...(admin && {
                headers: { "Idempotency-Key": crypto.randomUUID() },
              }),
            }
          : undefined,
      );
      if (admin) setAdminRevision(updated);
      if (body) {
        setResult("Modifica salvata.");
        refresh();
      }
    } catch (error) {
      setProblem(error instanceof ApiError ? error.status : 500);
      setAdminRevision(null);
      if (error instanceof ApiError && error.status === 409) refresh();
    } finally {
      setBusy(false);
    }
  }
  const validity = () => new Date(Date.now() + days * 86400000).toISOString();
  const memberName = (id: string) =>
    data?.members.find((member) => member.id === id)?.name ?? id;
  const adminPath = "platform/workspace-roles/" + workspace + "/" + account;
  const accountPattern = "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
  return (
    <section
      className="settings-group"
      aria-label="Ruoli e deleghe nel workspace"
    >
      <h3>Ruoli e deleghe nel workspace</h3>
      {data && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit(
                adminPath,
                adminRevision
                  ? {
                      role: adminRevision.role === "admin" ? "user" : "admin",
                      revision: adminRevision.revision,
                    }
                  : undefined,
                true,
              );
            }}
          >
            <fieldset disabled={busy || problem === 428}>
              <legend>Ruolo della membership</legend>
              <label>
                Membro
                <select
                  required
                  value={account}
                  onChange={(event) => {
                    setAccount(event.target.value);
                    setAdminRevision(null);
                  }}
                >
                  <option value="">Seleziona membro</option>
                  {data.members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
                </select>
              </label>
              {adminRevision && (
                <p>
                  Ruolo attuale{" "}
                  {adminRevision.role === "admin" ? "Admin" : "User"}
                </p>
              )}
              <button type="submit" className="secondary">
                {!adminRevision
                  ? "Verifica ruolo"
                  : adminRevision.role === "admin"
                    ? "Imposta User"
                    : "Imposta Admin"}
              </button>
            </fieldset>
          </form>
          {data.owner && (
            <>
              <label>
                Validità della delega
                <select
                  value={days}
                  onChange={(event) => setDays(Number(event.target.value))}
                >
                  <option value={1}>24 ore</option>
                  <option value={7}>7 giorni</option>
                  <option value={30}>30 giorni</option>
                </select>
              </label>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const id = superAccount.toLowerCase();
                  void submit(path + "/super-admins/" + id, {
                    revision:
                      data.super_admins.find((grant) => grant.account_id === id)
                        ?.revision ?? 0,
                    expires_at: validity(),
                  });
                }}
              >
                <fieldset disabled={busy || problem === 428}>
                  <legend>Super Admin</legend>
                  <label>
                    ID account
                    <input
                      required
                      maxLength={36}
                      pattern={accountPattern}
                      value={superAccount}
                      onChange={(event) => setSuperAccount(event.target.value)}
                    />
                  </label>
                  <button type="submit" className="secondary">
                    Concedi o rinnova Super Admin
                  </button>
                </fieldset>
              </form>
              <ul className="list">
                {data.super_admins
                  .filter((grant) => grant.expires_at)
                  .map((grant) => (
                    <li key={grant.account_id}>
                      <span>
                        {memberName(grant.account_id)} ·{" "}
                        {new Date(grant.expires_at!).toLocaleString("it-IT")}
                      </span>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void submit(
                            path + "/super-admins/" + grant.account_id,
                            { revision: grant.revision, expires_at: null },
                          )
                        }
                      >
                        Revoca Super Admin
                      </button>
                    </li>
                  ))}
              </ul>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const role = data.roles.find((value) => value.id === roleId);
                  void submit(
                    path + "/custom/" + (role?.id ?? crypto.randomUUID()),
                    {
                      name: roleName,
                      revision: role?.revision ?? 0,
                      active: true,
                      capabilities: selected,
                    },
                  );
                }}
              >
                <fieldset disabled={busy || problem === 428}>
                  <legend>Ruolo personalizzato</legend>
                  <label>
                    Ruolo
                    <select
                      value={roleId}
                      onChange={(event) => {
                        const role = data.roles.find(
                          (value) => value.id === event.target.value,
                        );
                        setRoleId(event.target.value);
                        setRoleName(role?.name ?? "");
                        setSelected(role?.capabilities ?? []);
                      }}
                    >
                      <option value="">Nuovo ruolo</option>
                      {data.roles.map((role) => (
                        <option key={role.id} value={role.id}>
                          {role.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Nome
                    <input
                      required
                      maxLength={80}
                      value={roleName}
                      onChange={(event) => setRoleName(event.target.value)}
                    />
                  </label>
                  {(Object.keys(capabilities) as Capability[]).map((key) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={selected.includes(key)}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? [...selected, key]
                              : selected.filter((item) => item !== key),
                          )
                        }
                      />
                      {key.startsWith("modules.")
                        ? "Gestione modulo " + capabilities[key]
                        : capabilities[key]}
                    </label>
                  ))}
                  <button
                    type="submit"
                    className="secondary"
                    disabled={!selected.length}
                  >
                    Salva ruolo personalizzato
                  </button>
                  {data.roles
                    .filter((role) => role.id === roleId && role.active)
                    .map((role) => (
                      <button
                        key={role.id}
                        type="button"
                        className="secondary"
                        onClick={() =>
                          void submit(path + "/custom/" + role.id, {
                            name: role.name,
                            revision: role.revision,
                            active: false,
                            capabilities: role.capabilities,
                          })
                        }
                      >
                        Disattiva ruolo
                      </button>
                    ))}
                </fieldset>
              </form>
              {account &&
                data.roles.some(
                  (role) => role.id === roleId && role.active,
                ) && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void submit(
                        path + "/custom/" + roleId + "/accounts/" + account,
                        {
                          revision:
                            data.grants.find(
                              (grant) =>
                                grant.account_id === account &&
                                grant.role_id === roleId,
                            )?.revision ?? 0,
                          expires_at: validity(),
                        },
                      )
                    }
                  >
                    Assegna il ruolo al membro selezionato
                  </button>
                )}
              <ul className="list">
                {data.grants
                  .filter((grant) => grant.expires_at)
                  .map((grant) => (
                    <li key={grant.account_id + grant.role_id}>
                      <span>
                        {memberName(grant.account_id)} ·{" "}
                        {
                          data.roles.find((role) => role.id === grant.role_id)
                            ?.name
                        }{" "}
                        · {new Date(grant.expires_at!).toLocaleString("it-IT")}
                      </span>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void submit(
                            path +
                              "/custom/" +
                              grant.role_id +
                              "/accounts/" +
                              grant.account_id,
                            { revision: grant.revision, expires_at: null },
                          )
                        }
                      >
                        Revoca ruolo personalizzato
                      </button>
                    </li>
                  ))}
              </ul>
            </>
          )}
        </>
      )}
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
            Modifica indisponibile. Verifica ruolo, account e workspace.
          </p>
        )
      )}
      <p role="status">{result}</p>
    </section>
  );
}
