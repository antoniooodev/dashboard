import { useState } from "react";
import { request, type MembershipStatus } from "../../model";
import { msg, t } from "../../text";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import {
  useAction,
  useReceipt,
  useResource,
  useScreen,
  useWorkspace,
} from "../workspace";
import { roleLabels, useMember, type Member } from "./members";
import { Confirm, freshReason, stateLabels } from "./parts";
import type { TeamDirectory } from "./teams";

const changes = {
  active: {
    label: msg("Restore access"),
    effect: msg("They will be able to enter this workspace again."),
    done: msg("Access restored."),
  },
  suspended: {
    label: msg("Suspend access"),
    effect: msg(
      "They won’t be able to enter this workspace until you restore access. What they created stays where it is.",
    ),
    done: msg("Access suspended."),
  },
  revoked: {
    label: msg("Revoke access"),
    effect: msg(
      "They will no longer be part of the workspace, its projects and its teams. Revoking can’t be undone.",
    ),
    done: msg("Access revoked."),
  },
};

/** Access of one person to this workspace. */
export function MemberSheet({ id }: { id: string }) {
  const { id: workspace, overview, revision } = useWorkspace();
  const { member, error, retry } = useMember(id);
  const teams = useResource<TeamDirectory>(
    overview.canManageWorkspaceTeams
      ? `workspaces/${workspace}/teams?includeDepartments=true`
      : null,
    revision,
  ).data?.teams.filter(({ members }) => members.includes(id));
  return (
    <Sheet
      title={member?.name ?? t("Person")}
      kind={t("Person")}
      object="profile"
    >
      {member ? (
        <Access member={member} teams={teams} />
      ) : (
        <SheetStatus error={error} retry={retry} />
      )}
    </Sheet>
  );
}

function Access({
  member,
  teams,
}: {
  member: Member;
  teams: TeamDirectory["teams"] | undefined;
}) {
  const { id: workspace, refresh, open } = useWorkspace();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [asking, setAsking] = useState<MembershipStatus | null>(null);
  const [done, setDone] = useState("");
  const { id, name, status, role, revision } = member;
  const offered: MembershipStatus[] = !member.canChangeStatus
    ? []
    : [
        status === "active" ? "suspended" : "active",
        // A handover also revokes the access.
        ...(member.canOffboard ? [] : (["revoked"] as const)),
      ];
  async function save(next: MembershipStatus) {
    setDone("");
    const saved = await run(
      () =>
        request(`workspaces/${workspace}/admin/members/${id}/status`, {
          method: "PUT",
          body: JSON.stringify({ status: next, revision }),
        }),
      {
        422: msg(
          "They still have responsibilities to hand over. To revoke access, you need the delegation for handovers.",
        ),
      },
    );
    if (!saved) return;
    setAsking(null);
    setDone(t(changes[next].done));
  }
  return (
    <>
      <section>
        <dl className="facts">
          <dt>{t("Access")}</dt>
          <dd>
            <span className="access" data-state={status}>
              {t(stateLabels[status])}
            </span>
          </dd>
          <dt>{t("Role")}</dt>
          <dd>{t(roleLabels[role])}</dd>
          {teams && (
            <>
              <dt>{t("Team")}</dt>
              <dd>
                {teams.length
                  ? teams.map((team, index) => (
                      <span key={team.id}>
                        {index > 0 && ", "}
                        <button
                          type="button"
                          className="link"
                          data-opens={"team:" + team.id}
                          onClick={() => open("team:" + team.id)}
                        >
                          {team.name}
                        </button>
                      </span>
                    ))
                  : t("None::team")}
              </dd>
            </>
          )}
        </dl>
        <div role="status">{done && <p>{done}</p>}</div>
        <Problem>{problem}</Problem>
        {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
        {asking && offered.includes(asking) ? (
          <Confirm
            label={t("{action} for {name}", {
              action: t(changes[asking].label),
              name,
            })}
            effect={t(changes[asking].effect)}
            action={t(changes[asking].label)}
            busy={busy}
            confirm={() => void save(asking)}
            cancel={() => setAsking(null)}
          />
        ) : (
          (offered.length > 0 || member.canOffboard) && (
            <div className="actions">
              {offered.map((next) => (
                <button
                  key={next}
                  type="button"
                  className="button"
                  onClick={() => {
                    setDone("");
                    setAsking(next);
                  }}
                >
                  {t(changes[next].label)}
                </button>
              ))}
              {member.canOffboard && (
                <button
                  type="button"
                  className="button"
                  data-opens={"handover:" + id}
                  onClick={() => open("handover:" + id)}
                >
                  {t("Hand over and revoke")}
                </button>
              )}
            </div>
          )
        )}
        {!offered.length &&
          !member.canOffboard &&
          !member.canResetCredentials &&
          status !== "revoked" && (
            <p className="quiet">
              {t("You don’t have a delegation to change this person’s access.")}
            </p>
          )}
      </section>
      {member.canResetCredentials && (
        <PasswordReset
          id={id}
          name={name}
          path={`workspaces/${workspace}/admin/members/${id}/credential-reset`}
        />
      )}
    </>
  );
}

const outcomes = {
  accepted: msg("The link is on its way to the person’s verified address."),
  rejected: msg("The sign-in service refused the request."),
  sending: msg("Sending."),
  delivery_unknown: msg(
    "The link may already be on its way, but the outcome isn’t confirmed.",
  ),
};

/** The identity provider sends the link. Nobody here sees a password. */
export function PasswordReset({
  id,
  name,
  path,
}: {
  id: string;
  name: string;
  path: string;
}) {
  const { refresh } = useScreen();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const receipt = useReceipt();
  const [asking, setAsking] = useState(false);
  const [outcome, setOutcome] = useState<keyof typeof outcomes | null>(null);
  async function send() {
    // The same key reads the outcome again and never sends a second link.
    const sent = await run(
      () =>
        request<{ status: keyof typeof outcomes }>(path, {
          method: "POST",
          headers: receipt(id),
        }),
      {
        409: msg(
          "There is already a recent request for this person. Wait before making another one.",
        ),
      },
    );
    if (!sent) return;
    setAsking(false);
    setOutcome(sent.value.status);
  }
  return (
    <section>
      <h3>{t("Password")}</h3>
      <div role="status">{outcome && <p>{t(outcomes[outcome])}</p>}</div>
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
      {asking ? (
        <Confirm
          label={t("New password for {name}", { name })}
          effect={t(
            "They will get a link by email to choose a new password. You won’t see the link or the password.",
          )}
          action={t("Send the link")}
          busy={busy}
          confirm={() => void send()}
          cancel={() => setAsking(false)}
        />
      ) : outcome === null ? (
        <div className="actions">
          <button
            type="button"
            className="button"
            onClick={() => setAsking(true)}
          >
            {t("Send a password link")}
          </button>
        </div>
      ) : (
        (outcome === "sending" || outcome === "delivery_unknown") && (
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void send()}
            >
              {t("Check the outcome")}
            </button>
          </div>
        )
      )}
    </section>
  );
}
