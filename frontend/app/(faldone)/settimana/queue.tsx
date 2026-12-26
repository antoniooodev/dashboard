"use client";

import { useState } from "react";
import { request } from "../../model";
import { t } from "../../text";
import {
  durationLabel,
  type Attention,
  type Invitation,
  type WorkLog,
} from "../attention";
import { Icon } from "../icons";

import { FreshSignIn, Problem } from "../sheet";
import { formatAmount } from "../spese/model";
import {
  dayInSentence,
  eventDays,
  nearDayLabel,
  sentence,
  timeLabel,
} from "../week";
import { useAction, useWorkspace } from "../workspace";

interface Answer {
  label: string;
  /** Says what the answer is about, for assistive technology. */
  name: string;
  act: () => void;
}
interface Waiting {
  key: string;
  figure?: string;
  title: string;
  detail: string;
  sheet: string;
  /** Claims and counts have none, because their details come first. */
  accept?: Answer;
  refuse?: Answer;
}

/** Everything that waits for the reader's answer, in one place. */
export function Queue({
  attention,
  unavailable,
  spine,
  asked,
  openSheet: open,
  expand,
}: {
  attention: Attention | undefined;
  unavailable: boolean;
  spine: boolean;
  asked: boolean;
  openSheet: (sheet: string) => void;
  expand: () => void;
}) {
  const { id, projects, zone, today, refresh } = useWorkspace();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [result, setResult] = useState("");
  const claims = attention?.claims.items ?? [];
  const logs = attention?.work_logs.items ?? [];
  const invitations = attention?.invitations.items ?? [];
  const counts = attention?.counts.items ?? [];
  const count = attention?.total ?? 0;
  const hidden =
    count - claims.length - logs.length - invitations.length - counts.length;

  async function answer(
    { id: event, title, version }: Invitation,
    response: "accepted" | "declined",
  ) {
    setResult("");
    const saved = await run(() =>
      request(`workspaces/${id}/calendar/events/${event}/rsvp`, {
        method: "PUT",
        body: JSON.stringify({ response, version }),
      }),
    );
    if (saved)
      setResult(
        response === "accepted"
          ? t("You’re going to {event}.", { event: title })
          : t("You declined {event}.", { event: title }),
      );
  }

  async function review(log: WorkLog, decision: "approved" | "rejected") {
    setResult("");
    const saved = await run(() =>
      request(
        `workspaces/${id}/tasks/${log.task_id}/work-logs/${log.id}/decision`,
        { method: "PUT", body: JSON.stringify({ decision }) },
      ),
    );
    if (saved)
      setResult(
        decision === "approved"
          ? t("Hours approved: {duration} on {task}.", {
              duration: durationLabel(log.minutes),
              task: log.task_title,
            })
          : t("Hours refused: {duration} on {task}.", {
              duration: durationLabel(log.minutes),
              task: log.task_title,
            }),
      );
  }

  // The first one takes the card. The others wait below it, one row each.
  const waiting: Waiting[] = [
    ...claims.map((claim): Waiting => ({
      key: claim.id,
      figure: formatAmount(claim.amount, claim.currency),
      title: claim.description,
      detail: claim.owner_name
        ? t("{name} asks for reimbursement", { name: claim.owner_name })
        : t("Reimbursement request"),
      sheet: "claim:" + claim.id,
    })),
    ...logs.map((log): Waiting => {
      const duration = durationLabel(log.minutes);
      const work = { duration, task: log.task_title };
      return {
        key: log.id,
        figure: sentence(duration),
        title: log.task_title,
        detail: [
          log.author ?? t("Former member"),
          dayInSentence(log.worked_on, today),
          projects.get(log.project_id)?.name,
        ]
          .filter(Boolean)
          .join(", "),
        sheet: `task:${log.task_id}/hours`,
        accept: {
          label: t("Approve"),
          name: t("Approve {duration} on {task}", work),
          act: () => void review(log, "approved"),
        },
        refuse: {
          label: t("Refuse"),
          name: t("Refuse {duration} on {task}", work),
          act: () => void review(log, "rejected"),
        },
      };
    }),
    ...counts.map(({ id: review, shelf, rack, author, lines }): Waiting => ({
      key: review,
      figure:
        lines === 1
          ? t("1 difference")
          : t("{count} differences", { count: lines }),
      title: rack
        ? t("Count of shelf {shelf}", { shelf })
        : t("Count of {shelf}", { shelf }),
      detail: author
        ? t("Counted by {author}", { author })
        : t("Count finished"),
      sheet: "stock-count:" + review,
    })),
    ...invitations.map((invitation): Waiting => {
      const [day] = eventDays(invitation, zone);
      const project = projects.get(invitation.project_id ?? "");
      return {
        key: invitation.id,
        title: invitation.title,
        detail:
          (invitation.starts_at
            ? t("{day} at {time}", {
                day: nearDayLabel(day, today),
                time: timeLabel(invitation.starts_at, zone),
              })
            : nearDayLabel(day, today)) + (project ? ", " + project.name : ""),
        sheet: "event:" + invitation.id,
        accept: {
          label: t("I’m going"),
          name: t("I’m going to {title}", { title: invitation.title }),
          act: () => void answer(invitation, "accepted"),
        },
        refuse: {
          label: t("Decline"),
          name: t("Decline {title}", { title: invitation.title }),
          act: () => void answer(invitation, "declined"),
        },
      };
    }),
  ];
  const [first, ...others] = waiting;
  const link = ({ sheet, title }: Waiting) => (
    <button
      type="button"
      className="link"
      data-opens={sheet}
      onClick={() => open(sheet)}
    >
      {title}
    </button>
  );

  return (
    <aside
      className="panel queue"
      aria-label={t("Your turn")}
      data-spine={spine || undefined}
      data-asked={asked || undefined}
      data-calm={!count || undefined}
    >
      {spine ? (
        <button type="button" className="spine" onClick={expand}>
          <span className="visually-hidden">{t("Open:")} </span>
          <span className="queue-count">{count} </span>
          <span className="spine-title">{t("Your turn")}</span>
        </button>
      ) : (
        <div className="queue-scroll">
          <div className="queue-stack" data-more={count > 1 || undefined}>
            <div className="queue-card">
              <div className="queue-head">
                <h2>{t("Your turn")}</h2>
                <span className="queue-count">
                  {count}
                  <span className="visually-hidden"> {t("waiting")}</span>
                </span>
              </div>
              <Problem>{problem}</Problem>
              {fresh && <FreshSignIn confirmed={clear} />}
              {unavailable && (
                <Problem>{t("The list may not be up to date.")}</Problem>
              )}
              {first && (
                <>
                  <div className="queue-first">
                    {first.figure && (
                      <p
                        className={
                          "queue-figure" + (first.accept ? " words" : "")
                        }
                      >
                        {first.figure}
                      </p>
                    )}
                    <h3 className={first.figure ? "" : "queue-figure words"}>
                      {first.accept ? link(first) : first.title}
                    </h3>
                    <p>{first.detail}</p>
                  </div>
                  <div className="actions">
                    {first.accept && first.refuse ? (
                      [first.accept, first.refuse].map(
                        ({ label, name, act }, index) => (
                          <button
                            key={label}
                            type="button"
                            className={"button" + (index ? "" : " primary")}
                            disabled={busy}
                            onClick={act}
                            aria-label={name}
                          >
                            {label}
                          </button>
                        ),
                      )
                    ) : (
                      <button
                        type="button"
                        className="button primary"
                        data-opens={first.sheet}
                        onClick={() => open(first.sheet)}
                      >
                        {t("Look and decide")}
                      </button>
                    )}
                  </div>
                </>
              )}
              {attention && count === 0 && !unavailable && (
                <div className="empty">
                  <img src="/art/calm.webp" alt="" width={150} height={150} />
                  <p>
                    {t(
                      "Nothing is waiting. No invitations, expenses or hours need your answer.",
                    )}
                  </p>
                </div>
              )}
            </div>
          </div>
          <ul className="queue-list">
            {others.map((item) => (
              <li key={item.key}>
                <div>
                  <h3>
                    {link(item)}
                    {item.figure && ", " + item.figure}
                  </h3>
                  <p>{item.detail}</p>
                </div>
                <div className="actions">
                  {item.accept && item.refuse ? (
                    [item.accept, item.refuse].map(({ name, act }, index) => (
                      <button
                        key={name}
                        type="button"
                        className="square bare"
                        disabled={busy}
                        onClick={act}
                        aria-label={name}
                        title={name}
                      >
                        <Icon name={index ? "close" : "check"} />
                      </button>
                    ))
                  ) : (
                    <button
                      type="button"
                      className="square bare"
                      onClick={() => open(item.sheet)}
                      aria-label={t("Look and decide: {title}", {
                        title: item.title,
                      })}
                    >
                      <Icon name="forward" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {hidden > 0 && (
            <p className="queue-note">
              {t("{hidden} more will appear here once you’ve answered these.", {
                hidden,
              })}
            </p>
          )}
          <p role="status" className="queue-result">
            {result}
          </p>
        </div>
      )}
    </aside>
  );
}
