"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { localEventDay, type Profile } from "../../model";
import { Stale } from "../progetti/stale";
import { ScreenLink } from "../screen-link";
import { SignOut } from "../sign-out";
import { fullDayLabel, nearDayLabel, sentence, timeLabel } from "../week";
import { useResource } from "../workspace";

interface GuestProject {
  workspace_id: string;
  project_id: string;
  name: string;
  expires_at: string;
}
/** Null marks a part that is not shared. */
interface GuestContent {
  name: string;
  expires_at: string;
  tasks:
    { id: string; title: string; due: string; completed: boolean }[] | null;
  calendar:
    | {
        id: string;
        title: string;
        event_day: string | null;
        starts_at: string | null;
        ends_at: string | null;
      }[]
    | null;
  notes: { id: string; title: string; content: string }[] | null;
}
const path = "me/guest-projects";
const keyOf = (project: GuestProject) =>
  project.workspace_id + "/" + project.project_id;

/** Projects that other workspaces let this person read for a while. */
export default function GuestProjectsPage() {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((count) => count + 1), []);
  useEffect(() => {
    // Access can end while the page waits in another tab.
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  const wanted = useSearchParams().get("project");
  const profile = useResource<Profile>("me", 0);
  const projects = useResource<{ items: GuestProject[] }>(path, revision);

  if (!profile.data || !projects.data) {
    const failed = profile.error !== undefined ? profile : projects;
    return (
      <main className="notice-page">
        {failed.error === undefined ? (
          <p role="status">Carico i progetti…</p>
        ) : (
          <>
            <p role="alert">Non riesco a caricare i progetti.</p>
            <button type="button" className="button" onClick={failed.retry}>
              Riprova
            </button>
          </>
        )}
      </main>
    );
  }
  const { items } = projects.data;
  const current =
    items.find((project) => keyOf(project) === wanted) ??
    (wanted ? undefined : items[0]);
  const choose = (key: string) =>
    history.pushState(null, "", "?" + new URLSearchParams({ project: key }));
  return (
    <div className="shell">
      <header className="rail plain-rail">
        <span>Condivisi con te</span>
        <nav aria-label="Dove andare" className="plain-links">
          {profile.data.workspaces.length > 0 && (
            <ScreenLink className="link" href="/settimana">
              La tua settimana
            </ScreenLink>
          )}
          <ScreenLink className="link" href="/profilo">
            Il tuo profilo
          </ScreenLink>
          <SignOut className="link" />
        </nav>
      </header>
      <main className="shelf">
        <section
          className="panel library"
          aria-label="Progetti condivisi"
          data-color="none"
        >
          {!items.length ? (
            <div className="library-main">
              <h1>Nessun progetto condiviso</h1>
              <p>
                Quando qualcuno ti invita come ospite, il progetto compare qui.
                Per invitarti serve il codice che trovi nel tuo profilo.
              </p>
            </div>
          ) : (
            <div className="library-body">
              <nav className="places" aria-label="Progetti">
                <ul>
                  {items.map((project) => (
                    <li key={keyOf(project)} data-color="none">
                      <button
                        type="button"
                        aria-current={project === current ? "true" : undefined}
                        onClick={() => choose(keyOf(project))}
                      >
                        {project.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
              <div className="library-main">
                <label className="places-choice">
                  <span className="visually-hidden">Progetto</span>
                  <select
                    className="input"
                    value={current ? keyOf(current) : ""}
                    onChange={({ target }) => choose(target.value)}
                  >
                    {!current && (
                      <option value="" disabled>
                        Scegli un progetto
                      </option>
                    )}
                    {items.map((project) => (
                      <option key={keyOf(project)} value={keyOf(project)}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
                {projects.error !== undefined && (
                  <Stale retry={projects.retry} />
                )}
                {current ? (
                  <SharedProject
                    key={keyOf(current)}
                    path={path + "/" + keyOf(current)}
                    zone={profile.data.timezone}
                    revision={revision}
                  />
                ) : (
                  <p role="alert">
                    Questo progetto non è più condiviso con te.
                  </p>
                )}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function SharedProject({
  path,
  zone,
  revision,
}: {
  path: string;
  zone: string;
  revision: number;
}) {
  const { data, error, retry } = useResource<GuestContent>(path, revision);
  if (!data)
    return error === undefined ? (
      <p role="status">Carico il progetto…</p>
    ) : error === 403 || error === 404 ? (
      <p role="alert">Questo progetto non è più condiviso con te.</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a caricare il progetto.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
        </button>
      </p>
    );
  const { tasks, calendar, notes } = data;
  const today = localEventDay(new Date().toISOString(), zone);
  const until = localEventDay(data.expires_at, zone);
  return (
    <>
      <header>
        <h1>{data.name}</h1>
        <p className="quiet">
          Puoi solo leggere, fino a {nearDayLabel(until, today).toLowerCase()}{" "}
          alle {timeLabel(data.expires_at, zone)}.
        </p>
      </header>
      {error !== undefined && <Stale retry={retry} />}
      {!tasks && !calendar && !notes && (
        <p>Per ora nessuna parte del progetto è condivisa.</p>
      )}
      {tasks && (
        <section>
          <h2>Attività</h2>
          {!tasks.length && <p>Nessuna attività condivisa.</p>}
          {tasks.length > 0 && (
            <ul className="settings-list">
              {tasks.map((task) => (
                <li key={task.id}>
                  <strong>{task.title}</strong>
                  <span>
                    {task.completed
                      ? "Completata"
                      : "Entro " + fullDayLabel(task.due)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {calendar && (
        <section>
          <h2>Appuntamenti</h2>
          {!calendar.length && <p>Nessun appuntamento condiviso.</p>}
          {calendar.length > 0 && (
            <ul className="settings-list">
              {calendar.map((event) => {
                const day = event.starts_at
                  ? localEventDay(event.starts_at, zone)
                  : event.event_day;
                return (
                  <li key={event.id}>
                    <strong>{event.title}</strong>
                    <span>
                      {day && sentence(fullDayLabel(day))}
                      {event.starts_at &&
                        ", " +
                          [event.starts_at, event.ends_at]
                            .filter((time) => time !== null)
                            .map((time) => timeLabel(time, zone))
                            .join("–")}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      {notes && (
        <section>
          <h2>Note</h2>
          {!notes.length && <p>Nessuna nota condivisa.</p>}
          {notes.map((note) => (
            <details key={note.id} className="shared-note">
              <summary>{note.title}</summary>
              <p>{note.content || "La nota è vuota."}</p>
            </details>
          ))}
        </section>
      )}
    </>
  );
}
