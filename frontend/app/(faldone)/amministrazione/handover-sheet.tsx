import { useState } from "react";
import { request } from "../../model";
import { type Message, msg, t } from "../../text";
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

const blockers: Record<string, Message> = {
  successor_unavailable: msg(
    "The person who takes over must have active access.",
  ),
  project_membership: msg(
    "The person who takes over must be in all the projects involved.",
  ),
  calendar_participation: msg(
    "The person who takes over must attend the events to hand over.",
  ),
  calendar_project_manager: msg(
    "The person who takes over must be able to manage the events of the projects involved.",
  ),
  calendar_publisher: msg(
    "The person who takes over must be able to publish events for the whole workspace.",
  ),
  modules_unavailable: msg(
    "One of the modules involved is off. Turn it on before you continue.",
  ),
  finance_approvals: msg(
    "This person still has expenses to approve. They need a decision first.",
  ),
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
  const name = member?.name ?? t("this person");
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
        409: msg(
          "Something has changed meanwhile. Check again what is handed over, then confirm.",
        ),
      },
    );
    if (saved) setResult(handoverList(saved.value.counts));
  }

  return (
    <Sheet
      place="center"
      title={t("Handover")}
      kind={member?.name ?? t("Person")}
      object="key"
    >
      {result ? (
        <div role="status">
          <p>{t("{name}’s access is revoked.", { name })}</p>
          {result.length > 0 && successor && (
            <p>
              {t("{name} has received {names}.", {
                name: successor.name,
                names: result.join(", "),
              })}
            </p>
          )}
        </div>
      ) : plan.error === 428 ? (
        <FreshSignIn reason={t(freshReason)} confirmed={refresh} />
      ) : plan.error === 409 ? (
        <p>{t("This person’s access was already revoked.")}</p>
      ) : !counts || (plan.error !== undefined && !plan.data) ? (
        <SheetStatus error={plan.error} retry={plan.retry} />
      ) : (
        <>
          <section>
            <h3>{t("What is handed over")}</h3>
            {list.length ? (
              <ul className="handed">
                {list.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : (
              <p>{t("There is no workspace work to hand over.")}</p>
            )}
            <p className="quiet">
              {t(
                "Private notes and tasks aren’t transferred and don’t become visible to anyone.",
              )}
            </p>
            {plan.data && plan.data.blockers.length > 0 && (
              <div className="problem">
                <p>{t("Before you continue:")}</p>
                <ul>
                  {plan.data.blockers.map((blocker) => (
                    <li key={blocker}>
                      {t(
                        blockers[blocker] ??
                          msg(
                            "Something else needs to be done before the handover.",
                          ),
                      )}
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
            {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
            {!plan.data
              ? successor && (
                  <p role="status">
                    {t("Checking that they can receive everything…")}
                  </p>
                )
              : ready && (
                  <>
                    <p>
                      {successor &&
                        t("Everything goes to {name} (code {code}).", {
                          name: successor.name,
                          code: successor.id.slice(-8),
                        }) + " "}
                      {t(
                        "{name} will no longer be part of the workspace, its projects and its teams. The invitations they sent stop working. This can’t be undone.",
                        { name },
                      )}
                    </p>
                    <div className="actions">
                      <button
                        type="button"
                        className="button primary"
                        disabled={busy}
                        onClick={() => void complete()}
                      >
                        {list.length
                          ? t("Hand everything over and revoke access")
                          : t("Revoke access")}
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
    t("Show more people"),
  );
  return (
    <>
      <label className="field">
        {t("Who takes over")}
        <input
          type="search"
          className="input"
          placeholder={t("Search by name")}
          maxLength={160}
          value={text}
          onChange={({ target }) => setText(target.value)}
        />
      </label>
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : items.length ? (
        <div
          className="choices"
          role="group"
          aria-label={t("Choose who takes over")}
        >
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
        <p role="status">{t("No other active person with this name.")}</p>
      )}
      {data && pager}
    </>
  );
}
