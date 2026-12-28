import { useState } from "react";
import { request } from "../model";
import { msg, t } from "../text";
import {
  durationLabel,
  type Attention,
  type Invitation,
  type WorkLog,
} from "./attention";
import { itemNames, acceptTransfer, stopTransfer } from "./documenti/transfers";
import { formatAmount } from "./spese/model";
import {
  dayInSentence,
  eventDays,
  nearDayLabel,
  sentence,
  timeLabel,
} from "./week";
import { useAction, useWorkspace } from "./workspace";

interface Answer {
  label: string;
  /** Says what the answer is about, for assistive technology. */
  name: string;
  act: () => void;
}
export interface Waiting {
  key: string;
  figure?: string;
  title: string;
  detail: string;
  sheet: string;
  /** Claims and counts have none, because their details come first. */
  accept?: Answer;
  refuse?: Answer;
}

/** Everything that waits for an answer of the reader, with its answers. */
export function useWaiting(attention: Attention | undefined) {
  const { id, projects, zone, today, refresh } = useWorkspace();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [result, setResult] = useState("");
  const claims = attention?.claims.items ?? [];
  const logs = attention?.work_logs.items ?? [];
  const invitations = attention?.invitations.items ?? [];
  const counts = attention?.counts.items ?? [];
  const transfers = attention?.transfers.items ?? [];
  const count = attention?.total ?? 0;
  const hidden =
    count -
    claims.length -
    logs.length -
    invitations.length -
    counts.length -
    transfers.length;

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

  async function receive(
    { id: transfer, sender }: Attention["transfers"]["items"][number],
    accepted: boolean,
  ) {
    setResult("");
    const gone = msg("It’s no longer waiting: they took it back.");
    const saved = await run(
      async () => {
        await (accepted
          ? acceptTransfer(id, transfer, sender)
          : stopTransfer(id, transfer));
      },
      { 404: gone, 409: gone },
    );
    if (saved)
      setResult(
        accepted
          ? t("The files of {name} are on your desk.", { name: sender })
          : t("You declined the files of {name}.", { name: sender }),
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
    ...transfers.map((transfer): Waiting => {
      const names = itemNames(transfer);
      return {
        key: transfer.id,
        figure: transfer.sender,
        title: names,
        detail: transfer.message || t("Sent you files"),
        sheet: "transfer:" + transfer.id,
        accept: {
          label: t("Accept"),
          name: t("Accept {title}", { title: names }),
          act: () => void receive(transfer, true),
        },
        refuse: {
          label: t("Decline"),
          name: t("Decline {title}", { title: names }),
          act: () => void receive(transfer, false),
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
  return { waiting, count, hidden, busy, problem, fresh, clear, result };
}
