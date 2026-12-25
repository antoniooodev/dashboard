"use client";

import { useState } from "react";
import { request } from "../../model";
import {
  durationLabel,
  type Attention,
  type Invitation,
  type WorkLog,
} from "../attention";
import { FreshSignIn, Problem } from "../sheet";
import { formatAmount } from "../spese/model";
import { eventDays, nearDayLabel, sentence, timeLabel } from "../week";
import { useAction, useWorkspace } from "../workspace";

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
  const count = attention?.total ?? 0;
  const hidden = count - claims.length - logs.length - invitations.length;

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

  return (
    <aside
      className="panel queue"
      aria-label="Tocca a te"
      data-spine={spine || undefined}
      data-asked={asked || undefined}
    >
      {spine ? (
        <button type="button" className="spine" onClick={expand}>
          <span className="visually-hidden">Apri: </span>
          <span className="queue-count">{count} </span>
          <span className="spine-title">Tocca a te</span>
        </button>
      ) : (
        <div className="queue-scroll">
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
          <ul className="queue-list">
            {claims.map((claim) => (
              <li key={claim.id}>
                <div>
                  <h3>
                    {claim.description},{" "}
                    {formatAmount(claim.amount, claim.currency)}
                  </h3>
                  <p>
                    {claim.owner_name
                      ? claim.owner_name + " chiede il rimborso"
                      : "Richiesta di rimborso"}
                  </p>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="button primary"
                    data-opens={"claim:" + claim.id}
                    onClick={() => open("claim:" + claim.id)}
                  >
                    Guarda e decidi
                  </button>
                </div>
              </li>
            ))}
            {logs.map((log) => {
              const duration = durationLabel(log.minutes);
              const subject = `${duration} su ${log.task_title}`;
              return (
                <li key={log.id}>
                  <div>
                    <h3>
                      {sentence(duration)} su{" "}
                      <button
                        type="button"
                        className="link"
                        data-opens={`task:${log.task_id}/hours`}
                        onClick={() => open(`task:${log.task_id}/hours`)}
                      >
                        {log.task_title}
                      </button>
                    </h3>
                    <p>
                      {[
                        log.author ?? "Ex membro",
                        nearDayLabel(log.worked_on, today).toLowerCase(),
                        projects.get(log.project_id)?.name,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                  </div>
                  <div className="actions">
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy}
                      onClick={() => void review(log, "approved")}
                      aria-label={"Approva " + subject}
                    >
                      Approva
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void review(log, "rejected")}
                      aria-label={"Rifiuta " + subject}
                    >
                      Rifiuta
                    </button>
                  </div>
                </li>
              );
            })}
            {invitations.map((invitation) => {
              const [day] = eventDays(invitation, zone);
              const project = projects.get(invitation.project_id ?? "");
              return (
                <li key={invitation.id}>
                  <div>
                    <h3>
                      <button
                        type="button"
                        className="link"
                        data-opens={"event:" + invitation.id}
                        onClick={() => open("event:" + invitation.id)}
                      >
                        {invitation.title}
                      </button>
                    </h3>
                    <p>
                      {nearDayLabel(day, today)}
                      {invitation.starts_at &&
                        " alle " + timeLabel(invitation.starts_at, zone)}
                      {project && ", " + project.name}
                    </p>
                  </div>
                  <div className="actions">
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy}
                      onClick={() => void answer(invitation, "accepted")}
                      aria-label={"Partecipo a " + invitation.title}
                    >
                      Partecipo
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void answer(invitation, "declined")}
                      aria-label={"Rifiuta " + invitation.title}
                    >
                      Rifiuta
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {attention && count === 0 && !unavailable && (
            <p className="queue-empty">
              Niente in attesa. Nessun invito, nessuna spesa e nessuna ora
              aspettano una tua risposta.
            </p>
          )}
          {hidden > 0 && (
            <p>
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
