import { useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { msg, t } from "../../text";
import { Confirm, SectionStatus } from "../amministrazione/parts";
import { Outdated, useDraft } from "../draft";
import { AreaSection } from "../places";
import { usePages } from "../pages";
import { Face } from "../person";
import { initials } from "../rail";
import { useReceipt, useResource, useScreen } from "../workspace";
import {
  DurationField,
  expiryIn,
  PersonField,
  StateBadge,
  useChange,
  useMoment,
  type Days,
  type Person,
  type Scope,
  type ScopePage,
} from "./parts";
import { SubjectSheet } from "./subject-sheet";

type Role = "user" | "admin";
type Capability = "membership.audit" | `modules.${WorkspaceModule}`;
interface Grant {
  account_id: string;
  account_name?: string | null;
  expires_at: string | null;
  revision: number;
}
interface CustomRole {
  id: string;
  name: string;
  active: boolean;
  revision: number;
  capabilities: Capability[];
}
interface Roles {
  owner: boolean;
  members: { id: string; name: string; role: Role }[];
  super_admins: Grant[];
  roles: CustomRole[];
  grants: (Grant & { role_id: string })[];
}
const live = ({ expires_at }: Grant) =>
  expires_at !== null && Date.parse(expires_at) > Date.now();
const rolesPath = (workspace: string) =>
  `platform/workspaces/${workspace}/scoped-roles`;

/** The owner reaches every active workspace, a Super Admin the entrusted ones. */
export function RoleWorkspaces() {
  const { profile } = useScreen();
  return (
    <AreaSection
      object="crown"
      title={t("Roles in workspaces")}
      summary={t("A role lets people administer, not read private content")}
    >
      {profile.platform_ownership_role === "owner" ? (
        <EveryWorkspace />
      ) : (
        <WorkspaceLinks
          items={(profile.delegated_workspaces ?? []).map((workspace) => ({
            ...workspace,
            state: "active",
          }))}
        />
      )}
    </AreaSection>
  );
}

function EveryWorkspace() {
  const { data, items, pager, error, retry } = usePages<ScopePage, Scope>(
    "platform/governance/scopes/workspace",
    (page) => page.items,
    "after",
    t("Show more workspaces"),
  );
  if (!data || error === 428)
    return <SectionStatus error={error} retry={retry} />;
  return (
    <>
      <WorkspaceLinks items={items} />
      {pager}
    </>
  );
}

function WorkspaceLinks({ items }: { items: Scope[] }) {
  const { open } = useScreen();
  if (!items.length) return <p role="status">{t("No workspaces.")}</p>;
  return (
    <ul className="settings-list">
      {items.map(({ id, name, state }) => (
        <li key={id}>
          <span className="monogram" aria-hidden="true">
            {initials(name)}
          </span>
          {state === "active" ? (
            <button
              type="button"
              className="settings-open"
              data-opens={"roles:" + id}
              onClick={() => open("roles:" + id)}
            >
              <strong>{name}</strong>
            </button>
          ) : (
            <div>
              <strong>{name}</strong>
              <span>{t("Roles can be changed when it’s active")}</span>
            </div>
          )}
          <StateBadge kind="workspace" state={state} />
        </li>
      ))}
    </ul>
  );
}

export function RolesSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const resource = useResource<Roles>(rolesPath(workspace), revision);
  return (
    <SubjectSheet
      title={t("Roles")}
      object="crown"
      workspace={workspace}
      resource={resource}
    >
      {(roles) => (
        <>
          <Admins workspace={workspace} members={roles.members} />
          {roles.owner && <SuperAdmins workspace={workspace} roles={roles} />}
          {roles.owner && <CustomRoles workspace={workspace} roles={roles} />}
        </>
      )}
    </SubjectSheet>
  );
}

function Admins({
  workspace,
  members,
}: {
  workspace: string;
  members: Roles["members"];
}) {
  const change = useChange({
    409: msg(
      "The role has changed meanwhile. The list was loaded again: check it and try again.",
    ),
  });
  const receipt = useReceipt();
  const [asking, setAsking] = useState("");
  async function apply({ id, name, role }: Roles["members"][number]) {
    const next: Role = role === "admin" ? "user" : "admin";
    const path = `platform/workspace-roles/${workspace}/${id}`;
    const saved = await change.save(
      async () => {
        const current = await request<{ role: Role; revision: number }>(path);
        // A lost answer or another manager may have made the change already.
        if (current.role === next) return current;
        const body = JSON.stringify({ role: next, revision: current.revision });
        return request<{ role: Role; revision: number }>(path, {
          method: "PUT",
          headers: receipt(id + body),
          body,
        });
      },
      next === "admin"
        ? t("{name} is now an Admin.", { name })
        : t("{name} is no longer an Admin.", { name }),
    );
    if (saved) setAsking("");
  }
  return (
    <section>
      <h3>{t("Admin")}</h3>
      <p className="quiet">
        {t("They administer people, modules and settings of this workspace.")}
      </p>
      {change.feedback}
      {members.length ? (
        <ul className="settings-list">
          {members.map((member) => {
            const admin = member.role === "admin";
            const action = admin ? t("Remove Admin") : t("Make Admin");
            return (
              <li key={member.id}>
                <Face person={{ name: member.name }} workspace="" />
                <div>
                  <strong>{member.name}</strong>
                  <span>{admin ? t("Admin") : t("Member::role")}</span>
                </div>
                {asking === member.id ? (
                  <Confirm
                    label={`${action}: ${member.name}`}
                    effect={
                      admin
                        ? t(
                            "They stay in the workspace, but can no longer administer it.",
                          )
                        : t(
                            "They can manage people, modules and settings of the workspace.",
                          )
                    }
                    action={action}
                    busy={change.busy}
                    confirm={() => void apply(member)}
                    cancel={() => setAsking("")}
                  />
                ) : (
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      change.clear();
                      setAsking(member.id);
                    }}
                  >
                    {action}
                    <span className="visually-hidden"> {member.name}</span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p>{t("There is no one else in this workspace.")}</p>
      )}
      {members.length === 100 && (
        <p className="quiet">{t("You see the first 100 people here.")}</p>
      )}
    </section>
  );
}

/** Lists live grants and gives new ones. Both kinds of grant expire. */
function Grants({
  grants,
  path,
  workspace,
  label,
  effect,
  revokeEffect,
}: {
  grants: Grant[];
  path: string;
  workspace: string;
  label: string;
  effect: string;
  revokeEffect: string;
}) {
  const moment = useMoment();
  const change = useChange({
    404: msg(
      "This person can’t receive the role: they must be an active member of the workspace.",
    ),
    409: msg(
      "The delegation has changed meanwhile. The list was loaded again: check it and try again.",
    ),
  });
  const [person, setPerson] = useState<Person | null>(null);
  const [days, setDays] = useState<Days>(7);
  const [asking, setAsking] = useState("");
  const listed = grants.filter(live);
  const put = (account: string, expires_at: string | null, message: string) =>
    change.save(
      () =>
        request(`${path}/${account}`, {
          method: "PUT",
          body: JSON.stringify({
            revision:
              grants.find(({ account_id }) => account_id === account)
                ?.revision ?? 0,
            expires_at,
          }),
        }),
      message,
    );
  return (
    <>
      {listed.length > 0 && (
        <ul className="settings-list">
          {listed.map(({ account_id, account_name, expires_at }) => {
            const name = account_name ?? t("Account {id}", { id: account_id });
            return (
              <li key={account_id}>
                <Face person={{ name }} workspace="" />
                <div>
                  <strong>{name}</strong>
                  <span>
                    {t("Until {moment}", { moment: moment(expires_at!) })}
                  </span>
                </div>
                {asking === account_id ? (
                  <Confirm
                    label={t("Revoke {label}: {name}", { label, name })}
                    effect={revokeEffect}
                    action={t("Revoke")}
                    busy={change.busy}
                    confirm={() =>
                      void put(
                        account_id,
                        null,
                        t("Delegation revoked: {name}.", { name }),
                      )
                    }
                    cancel={() => setAsking("")}
                  />
                ) : (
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
                )}
              </li>
            );
          })}
        </ul>
      )}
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
        <PersonField
          label={t("Who becomes {label}", { label })}
          workspace={workspace}
          value={person}
          change={setPerson}
        />
        <DurationField days={days} change={setDays} />
        <p className="quiet">{effect}</p>
        {change.feedback}
        <div className="actions">
          <button className="button" disabled={change.busy || !person}>
            {t("Assign")}
          </button>
        </div>
      </form>
    </>
  );
}

const SuperAdmins = ({
  workspace,
  roles,
}: {
  workspace: string;
  roles: Roles;
}) => (
  <section>
    <h3>{t("Super Admin")}</h3>
    <Grants
      grants={roles.super_admins}
      path={rolesPath(workspace) + "/super-admins"}
      workspace={workspace}
      label={t("Super Admin")}
      effect={t(
        "For the chosen time, they can decide who is an Admin in this workspace.",
      )}
      revokeEffect={t(
        "They can no longer choose the Admins. The ones already chosen stay.",
      )}
    />
  </section>
);

function CustomRoles({
  workspace,
  roles: { roles, grants },
}: {
  workspace: string;
  roles: Roles;
}) {
  const { open } = useScreen();
  const sheet = (id: string) => `custom:${workspace}:${id}`;
  return (
    <section>
      <h3>{t("Custom roles")}</h3>
      {roles.length > 0 && (
        <ul className="settings-list">
          {roles.map(({ id, name, active }) => {
            const people = grants.filter(
              (grant) => grant.role_id === id && live(grant),
            ).length;
            return (
              <li key={id}>
                <button
                  type="button"
                  className="settings-open"
                  data-opens={sheet(id)}
                  onClick={() => open(sheet(id))}
                >
                  <strong>{name}</strong>
                  <span>
                    {!active
                      ? t("Off::module")
                      : people === 1
                        ? t("1 person")
                        : people
                          ? t("{count} people", { count: people })
                          : t("No people")}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="actions">
        <button
          type="button"
          className="button"
          data-opens={sheet("new")}
          onClick={() => open(sheet("new"))}
        >
          {t("New role")}
        </button>
      </div>
    </section>
  );
}

const capabilities: Capability[] = [
  ...(Object.keys(workspaceModuleLabels) as WorkspaceModule[]).map(
    (module) => `modules.${module}` as const,
  ),
  "membership.audit",
];
const capabilityLabel = (capability: Capability) =>
  capability === "membership.audit"
    ? t("Read the access log")
    : t("Turn {module} on and off", {
        module: t(
          workspaceModuleLabels[capability.slice(8) as WorkspaceModule],
        ),
      });

export function CustomRoleSheet({
  workspace,
  id,
  created,
}: {
  workspace: string;
  id: string;
  created: (sheet: string) => void;
}) {
  const { revision } = useScreen();
  const resource = useResource<Roles>(rolesPath(workspace), revision);
  // The browser names the new role, so a repeated request creates only one.
  const [fresh] = useState<CustomRole>(() => ({
    id: crypto.randomUUID(),
    name: "",
    active: true,
    revision: 0,
    capabilities: [],
  }));
  const role =
    id === "new" ? fresh : resource.data?.roles.find((one) => one.id === id);
  return (
    <SubjectSheet
      title={id === "new" ? t("New role") : (role?.name ?? t("Custom role"))}
      object="crown"
      workspace={workspace}
      resource={resource}
    >
      {({ grants }) =>
        !role ? (
          <p>{t("This role is gone.")}</p>
        ) : (
          <>
            <CustomRoleForm
              workspace={workspace}
              role={role}
              saved={() =>
                id === "new" && created(`custom:${workspace}:${role.id}`)
              }
            />
            {id !== "new" && role.active && (
              <section>
                <h3>{t("Who has this role")}</h3>
                <Grants
                  grants={grants.filter(({ role_id }) => role_id === id)}
                  path={`${rolesPath(workspace)}/custom/${id}/accounts`}
                  workspace={workspace}
                  label={role.name}
                  effect={t(
                    "For the chosen time, they can do only what the role allows.",
                  )}
                  revokeEffect={t(
                    "They lose right away what the role allows. They stay in the workspace.",
                  )}
                />
              </section>
            )}
          </>
        )
      }
    </SubjectSheet>
  );
}

function CustomRoleForm({
  workspace,
  role,
  saved,
}: {
  workspace: string;
  role: CustomRole;
  saved: () => void;
}) {
  const change = useChange({
    409: msg("The role has changed meanwhile. Check it and try again."),
  });
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft(role);
  const [asking, setAsking] = useState(false);
  async function save(next: CustomRole, message: string) {
    const result = await change.save(
      () =>
        request<{ revision: number }>(
          `${rolesPath(workspace)}/custom/${role.id}`,
          {
            method: "PUT",
            body: JSON.stringify({
              name: next.name.trim(),
              capabilities: next.capabilities,
              active: next.active,
              revision: base.revision,
            }),
          },
        ),
      message,
    );
    if (!result) return;
    adopt({ ...next, revision: result.value.revision });
    setAsking(false);
    saved();
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save(draft, t("Role saved."));
      }}
    >
      <label className="field">
        {t("Role name")}
        <input
          className="input"
          required
          maxLength={80}
          value={draft.name}
          onChange={({ target }) => setDraft({ ...draft, name: target.value })}
        />
      </label>
      <fieldset className="switches">
        <legend>{t("What it can do")}</legend>
        {capabilities.map((capability) => (
          <label key={capability} className="check">
            <input
              type="checkbox"
              role="switch"
              checked={draft.capabilities.includes(capability)}
              onChange={({ target }) =>
                setDraft({
                  ...draft,
                  capabilities: capabilities.filter((other) =>
                    other === capability
                      ? target.checked
                      : draft.capabilities.includes(other),
                  ),
                })
              }
            />
            {capabilityLabel(capability)}
          </label>
        ))}
      </fieldset>
      {change.feedback}
      {outdated && <Outdated adopt={() => adopt()} />}
      {asking ? (
        <Confirm
          label={t("Turn off {name}?", { name: role.name })}
          effect={t(
            "People who have it lose these permissions right away. If you turn it on again, you need to assign it again.",
          )}
          action={t("Turn off the role")}
          busy={change.busy}
          confirm={() =>
            void save({ ...base, active: false }, t("Role turned off."))
          }
          cancel={() => setAsking(false)}
        />
      ) : (
        <div className="actions">
          <button
            className="button primary"
            disabled={
              change.busy ||
              !dirty ||
              !draft.name.trim() ||
              !draft.capabilities.length
            }
          >
            {role.revision ? t("Save") : t("Create the role")}
          </button>
          {role.revision > 0 &&
            (role.active ? (
              <button
                type="button"
                className="button"
                onClick={() => setAsking(true)}
              >
                {t("Turn off")}
              </button>
            ) : (
              <button
                type="button"
                className="button"
                disabled={change.busy}
                onClick={() =>
                  void save(
                    { ...draft, active: true },
                    t("Role turned on again."),
                  )
                }
              >
                {t("Reactivate")}
              </button>
            ))}
        </div>
      )}
    </form>
  );
}
