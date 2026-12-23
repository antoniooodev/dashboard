"use client";

import { useState } from "react";
import { request, type CalendarEvent } from "../../model";
import { Problem } from "../sheet";
import { eventDays, nearDayLabel, timeLabel } from "../week";
import { useAction, useWorkspace } from "../workspace";
import { formatAmount, type Claim } from "./claim-sheet";

/** Everything that waits for the reader's answer, in one place. */
export function Queue({
  claims,
  unavailable,
  spine,
  asked,
  openSheet: open,
  expand,
}: {
  claims: Claim[];
  unavailable: boolean;
  spine: boolean;
  asked: boolean;
  openSheet: (sheet: string) => void;
  expand: () => void;
}) {
  const { id, overview, events, projects, zone, today, refresh } =
    useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  const [result, setResult] = useState("");
  const { invitations } = overview;
  const count = invitations.length + claims.length;

  async function answer(
    invitation: (typeof invitations)[number],
    response: "accepted" | "declined",
  ) {
    setResult("");
    const path = `workspaces/${id}/calendar/events/${invitation.id}`;
    const saved = await run(async () => {
      // The overview omits the version needed to answer safely.
      const { version } =
        events.find((event) => event.id === invitation.id) ??
        (await request<CalendarEvent>(path));
      await request(path + "/rsvp", {
        method: "PUT",
        body: JSON.stringify({ response, version }),
      });
    });
    if (saved)
      setResult(
        (response === "accepted" ? "Parteciperai a " : "Hai rifiutato ") +
          invitation.title +
          ".",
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
          {unavailable && (
            <Problem>Le spese da approvare non sono disponibili ora.</Problem>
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
          {count === 0 && !unavailable && (
            <p className="queue-empty">
              Niente in attesa. Nessun invito e nessuna spesa aspettano una tua
              risposta.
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
