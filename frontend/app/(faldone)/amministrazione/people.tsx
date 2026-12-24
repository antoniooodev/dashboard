import type { MembershipStatus } from "../../model";
import { Icon } from "../icons";
import { usePages } from "../pages";
import { initials } from "../rail";
import { useWorkspace } from "../workspace";
import { roleLabels, type Member, type MemberPage } from "./members";
import { SectionStatus, stateLabels } from "./parts";
import { useTypedQuery } from "../typed-query";

export interface PeopleFilters {
  query: string;
  state: string;
  role: string;
  team: string;
}
const states = [
  ["", "Tutti", "registered"],
  ["active", "Attivi", "active"],
  ["suspended", "Sospesi", "suspended"],
  ["revoked", "Revocati", "revoked"],
] as const;

/** Everyone who has or had access to the workspace. */
export function People({
  filters: { query, state, role, team },
  change,
}: {
  filters: PeopleFilters;
  change: (filters: Partial<PeopleFilters>) => void;
}) {
  const { id: workspace, open } = useWorkspace();
  const [text, setText] = useTypedQuery(query, (typed) =>
    change({ query: typed }),
  );
  const status = state in stateLabels ? (state as MembershipStatus) : "";
  const local = role in roleLabels ? role : "";
  const { data, items, pager, error, retry } = usePages<MemberPage, Member>(
    `workspaces/${workspace}/admin/members?` +
      new URLSearchParams({
        q: query,
        status: status || "all",
        role: local || "all",
        ...(team && { team }),
      }),
    ({ members }) => members,
    "after",
    "Mostra altre persone",
  );
  return (
    <>
      <h1>Persone</h1>
      <div className="choices" role="group" aria-label="Stato dell’accesso">
        {states.map(([value, label, count]) => (
          <button
            key={value}
            type="button"
            aria-pressed={status === value}
            onClick={() => change({ state: value })}
          >
            {label}
            {data && " " + data.counts[count]}
          </button>
        ))}
      </div>
      <div className="library-filters">
        <label className="library-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            aria-label="Cerca una persona"
            placeholder="Cerca per nome"
            maxLength={160}
            value={text}
            onChange={({ target }) => setText(target.value)}
          />
        </label>
        <label>
          <span className="visually-hidden">Ruolo</span>
          <select
            className="input"
            value={local}
            onChange={({ target }) => change({ role: target.value })}
          >
            <option value="">Tutti i ruoli</option>
            {Object.entries(roleLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {((data?.teams.length ?? 0) > 0 || team) && (
          <label>
            <span className="visually-hidden">Team</span>
            <select
              className="input"
              value={team}
              onChange={({ target }) => change({ team: target.value })}
            >
              <option value="">Tutti i team</option>
              {team && !data?.teams.some(({ id }) => id === team) && (
                <option value={team}>Team scelto</option>
              )}
              {data?.teams.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error === 404 && team ? (
        <p className="problem" role="alert">
          Questo team non è più disponibile.{" "}
          <button
            type="button"
            className="link"
            onClick={() => change({ team: "" })}
          >
            Mostra tutti i team
          </button>
        </p>
      ) : !data ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <ul className="documents" aria-label="Persone del workspace">
          {items.map((member) => (
            <li key={member.id} data-color="none">
              <button
                type="button"
                className="document-row"
                data-opens={"member:" + member.id}
                onClick={() => open("member:" + member.id)}
              >
                <span className="document-kind" aria-hidden="true">
                  {initials(member.name)}
                </span>
                <span className="document-text">
                  <strong>{member.name}</strong>
                  <span className="quiet">{roleLabels[member.role]}</span>
                </span>
                <span className="access" data-state={member.status}>
                  {stateLabels[member.status]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status">Nessuna persona corrisponde ai filtri.</p>
      )}
      {data && pager}
    </>
  );
}
