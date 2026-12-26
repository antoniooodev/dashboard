"use client";

import { useState } from "react";
import { request } from "../../model";
import {
  durationLabel,
  type Attention,
  type Invitation,
  type WorkLog,
} from "../attention";
import { Icon } from "../icons";
import { ofShelf } from "../magazzino/model";
import { FreshSignIn, Problem } from "../sheet";
import { formatAmount } from "../spese/model";
import { eventDays, nearDayLabel, sentence, timeLabel } from "../week";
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
        (response === "accepted" ? "Parteciperai a " : "Hai rifiutato ") +
          title +
          ".",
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
        `${sentence(durationLabel(log.minutes))} su ${log.task_title}: ` +
          (decision === "approved" ? "approvate." : "rifiutate."),
      );
  }

  // The first one takes the card. The others wait below it, one row each.
  const waiting: Waiting[] = [
    ...claims.map((claim): Waiting => ({
      key: claim.id,
      figure: formatAmount(claim.amount, claim.currency),
      title: claim.description,
      detail: claim.owner_name
        ? claim.owner_name + " chiede il rimborso"
        : "Richiesta di rimborso",
      sheet: "claim:" + claim.id,
    })),
    ...logs.map((log): Waiting => {
      const duration = durationLabel(log.minutes);
      const subject = `${duration} su ${log.task_title}`;
      return {
        key: log.id,
        figure: sentence(duration),
        title: log.task_title,
        detail: [
          log.author ?? "Ex membro",
          nearDayLabel(log.worked_on, today).toLowerCase(),
          projects.get(log.project_id)?.name,
        ]
          .filter(Boolean)
          .join(", "),
        sheet: `task:${log.task_id}/hours`,
        accept: {
          label: "Approva",
          name: "Approva " + subject,
          act: () => void review(log, "approved"),
        },
        refuse: {
          label: "Rifiuta",
          name: "Rifiuta " + subject,
          act: () => void review(log, "rejected"),
        },
      };
    }),
    ...counts.map(({ id: review, shelf, rack, author, lines }): Waiting => ({
      key: review,
      figure: lines === 1 ? "1 differenza" : lines + " differenze",
      title: "Conta " + ofShelf(shelf, rack),
      detail: author ? "Ha contato " + author : "Conta finita",
      sheet: "stock-count:" + review,
    })),
    ...invitations.map((invitation): Waiting => {
      const [day] = eventDays(invitation, zone);
      const project = projects.get(invitation.project_id ?? "");
      return {
        key: invitation.id,
        title: invitation.title,
        detail:
          nearDayLabel(day, today) +
          (invitation.starts_at
            ? " alle " + timeLabel(invitation.starts_at, zone)
            : "") +
          (project ? ", " + project.name : ""),
        sheet: "event:" + invitation.id,
        accept: {
          label: "Partecipo",
          name: "Partecipo a " + invitation.title,
          act: () => void answer(invitation, "accepted"),
        },
        refuse: {
          label: "Rifiuta",
          name: "Rifiuta " + invitation.title,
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
      aria-label="Tocca a te"
      data-spine={spine || undefined}
      data-asked={asked || undefined}
      data-calm={!count || undefined}
    >
      {spine ? (
        <button type="button" className="spine" onClick={expand}>
          <span className="visually-hidden">Apri: </span>
          <span className="queue-count">{count} </span>
          <span className="spine-title">Tocca a te</span>
        </button>
      ) : (
        <div className="queue-scroll">
          <div className="queue-stack" data-more={count > 1 || undefined}>
            <div className="queue-card">
              <div className="queue-head">
                <h2>Tocca a te</h2>
                <span className="queue-count">
                  {count}
                  <span className="visually-hidden"> in attesa</span>
                </span>
              </div>
              <Problem>{problem}</Problem>
              {fresh && <FreshSignIn confirmed={clear} />}
              {unavailable && (
                <Problem>L’elenco potrebbe non essere aggiornato.</Problem>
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
                        Guarda e decidi
                      </button>
                    )}
                  </div>
                </>
              )}
              {attention && count === 0 && !unavailable && (
                <div className="empty">
                  <img src="/art/calm.webp" alt="" width={150} height={150} />
                  <p>
                    Niente in attesa. Nessun invito, nessuna spesa e nessuna ora
                    aspettano una tua risposta.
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
                    {item.figure && ", " + item.figure.toLowerCase()}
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
                      aria-label={"Guarda e decidi: " + item.title}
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
              Altre {hidden} compariranno qui quando avrai risposto a queste.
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
