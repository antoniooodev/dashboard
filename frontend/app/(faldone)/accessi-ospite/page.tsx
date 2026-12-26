"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { localEventDay, type Profile } from "../../model";
import { AreaObject } from "../art";
import { AreaSection, PlaceChoice, Places } from "../places";
import { PlainRail } from "../plain-rail";
import { Stale } from "../progetti/stale";
import { ScreenLink } from "../screen-link";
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
  const groups = [
    ["Progetti", items.map((project) => [keyOf(project), project.name])],
  ] as [string, [string, string][]][];
  const choose = (key: string) =>
    history.pushState(null, "", "?" + new URLSearchParams({ project: key }));
  return (
    <div className="shell plain">
      <PlainRail title="Condivisi con te" object="projects">
        {profile.data.workspaces.length > 0 && (
          <ScreenLink className="button" href="/settimana">
            La tua settimana
          </ScreenLink>
        )}
        <ScreenLink className="button" href="/profilo">
          Il tuo profilo
        </ScreenLink>
      </PlainRail>
      <main className="shelf">
        {items.length > 1 && (
          <Places
            label="Progetti"
            groups={groups}
            current={current && keyOf(current)}
            choose={choose}
          />
        )}
        <section
          className="panel"
          aria-label="Progetti condivisi"
          data-color="none"
        >
          {items.length > 1 && (
            <PlaceChoice
              label="Progetto"
              groups={groups}
              current={current && keyOf(current)}
              choose={choose}
            />
          )}
          {projects.error !== undefined && <Stale retry={projects.retry} />}
          {!items.length ? (
            <div className="empty">
              <AreaObject name="projects" />
              <h1>Nessun progetto condiviso</h1>
              <p>
                Quando qualcuno ti invita come ospite, il progetto compare qui.
                Per invitarti serve il codice che trovi nel tuo profilo.
              </p>
            </div>
          ) : current ? (
            <SharedProject
              key={keyOf(current)}
              path={path + "/" + keyOf(current)}
              zone={profile.data.timezone}
              revision={revision}
            />
          ) : (
            <div className="empty">
              <AreaObject name="projects" />
              <p role="alert">Questo progetto non è più condiviso con te.</p>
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
    return (
      <div className="empty">
        <AreaObject name="projects" />
        {error === undefined ? (
          <p role="status">Carico il progetto…</p>
        ) : error === 403 || error === 404 ? (
          <p role="alert">Questo progetto non è più condiviso con te.</p>
        ) : (
          <p role="alert">
            Non riesco a caricare il progetto.{" "}
            <button type="button" className="link" onClick={retry}>
              Riprova
            </button>
          </p>
        )}
      </div>
    );
  const { tasks, calendar, notes } = data;
  const today = localEventDay(new Date().toISOString(), zone);
  const until = localEventDay(data.expires_at, zone);
  return (
    <AreaSection
      object="projects"
      title={data.name}
      summary={`Puoi solo leggere, fino a ${nearDayLabel(until, today).toLowerCase()} alle ${timeLabel(data.expires_at, zone)}`}
    >
      {error !== undefined && <Stale retry={retry} />}
      {!tasks && !calendar && !notes && (
        <p>Per ora nessuna parte del progetto è condivisa.</p>
      )}
      {tasks && (
        <section>
          <div className="list-head">
            <h2>Attività</h2>
          </div>
          {!tasks.length && <p>Nessuna attività condivisa.</p>}
          {tasks.length > 0 && (
            <ul className="settings-list">
              {tasks.map((task) => (
                <li key={task.id}>
                  <AreaObject name="tasks" />
                  <div>
                    <strong>{task.title}</strong>
                    <span>
                      {task.completed
                        ? "Completata"
                        : "Entro " + fullDayLabel(task.due)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {calendar && (
        <section>
          <div className="list-head">
            <h2>Appuntamenti</h2>
          </div>
          {!calendar.length && <p>Nessun appuntamento condiviso.</p>}
          {calendar.length > 0 && (
            <ul className="settings-list">
              {calendar.map((event) => {
                const day = event.starts_at
                  ? localEventDay(event.starts_at, zone)
                  : event.event_day;
                return (
                  <li key={event.id}>
                    <AreaObject name="calendar" />
                    <div>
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
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      {notes && (
        <section>
          <div className="list-head">
            <h2>Note</h2>
          </div>
          {!notes.length && <p>Nessuna nota condivisa.</p>}
          {notes.map((note) => (
            <details key={note.id} className="shared-note">
              <summary>{note.title}</summary>
              <p>{note.content || "La nota è vuota."}</p>
            </details>
          ))}
        </section>
      )}
    </AreaSection>
  );
}
