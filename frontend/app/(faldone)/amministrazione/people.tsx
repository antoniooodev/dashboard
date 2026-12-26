import type { MembershipStatus } from "../../model";
import { msg, t } from "../../text";
import { Icon } from "../icons";
import { usePages } from "../pages";
import { Face } from "../person";
import { AreaSection } from "../places";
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
  ["", msg("Everyone::filter"), "registered"],
  ["active", msg("Active::people"), "active"],
  ["suspended", msg("Suspended::people"), "suspended"],
  ["revoked", msg("Revoked::people"), "revoked"],
] as const;

/** Everyone who has or had access to the workspace. */
export function People({
  filters: { query, state, role, team },
  change,
  invite,
}: {
  filters: PeopleFilters;
  change: (filters: Partial<PeopleFilters>) => void;
  /** Leads to the invitations, for readers who may send them. */
  invite?: () => void;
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
    t("Show more people"),
  );
  return (
    <AreaSection
      object="profile"
      title={t("People")}
      summary={
        data &&
        (data.counts.active === 1
          ? t("One with active access")
          : t("{active} with active access", { active: data.counts.active }))
      }
      actions={
        invite && (
          <button type="button" className="button primary" onClick={invite}>
            <Icon name="plus" size={16} />
            {t("Invite")}
          </button>
        )
      }
    >
      <div className="filters">
        <label className="find">
          <Icon name="search" size={16} />
          <input
            type="search"
            aria-label={t("Search for a person")}
            placeholder={t("Search by name")}
            maxLength={160}
            value={text}
            onChange={({ target }) => setText(target.value)}
          />
        </label>
        <select
          className="filter"
          aria-label={t("Role")}
          value={local}
          onChange={({ target }) => change({ role: target.value })}
        >
          <option value="">{t("All roles")}</option>
          {Object.entries(roleLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </select>
        {((data?.teams.length ?? 0) > 0 || team) && (
          <select
            className="filter"
            aria-label={t("Team")}
            value={team}
            onChange={({ target }) => change({ team: target.value })}
          >
            <option value="">{t("All teams")}</option>
            {team && !data?.teams.some(({ id }) => id === team) && (
              <option value={team}>{t("Chosen team")}</option>
            )}
            {data?.teams.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
        <div className="choices" role="group" aria-label={t("Access status")}>
          {states.map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              aria-pressed={status === value}
              onClick={() => change({ state: value })}
            >
              {t(label)}
              {data && " " + data.counts[count]}
            </button>
          ))}
        </div>
      </div>
      {error === 404 && team ? (
        <p className="problem" role="alert">
          {t("This team is no longer available.")}{" "}
          <button
            type="button"
            className="link"
            onClick={() => change({ team: "" })}
          >
            {t("Show all teams")}
          </button>
        </p>
      ) : !data ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <ul className="directory" aria-label={t("People in the workspace")}>
          {items.map((member) => (
            <li key={member.id}>
              <button
                type="button"
                className="person"
                data-opens={"member:" + member.id}
                onClick={() => open("member:" + member.id)}
              >
                <Face person={{ name: member.name }} workspace={workspace} />
                <strong>{member.name}</strong>
                <span>{t(roleLabels[member.role])}</span>
                <span className="access" data-state={member.status}>
                  {t(stateLabels[member.status])}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p role="status">{t("No one matches the filters.")}</p>
      )}
      {data && pager}
    </AreaSection>
  );
}
