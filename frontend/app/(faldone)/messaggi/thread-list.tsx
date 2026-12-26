"use client";

import { useEffect, useState } from "react";
import { AreaObject, ProjectSolid, type ProjectLook } from "../art";
import { IconButton } from "../form-parts";
import { Face } from "../person";
import { initials } from "../rail";
import { Problem } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import { chatRequest, type ThreadSummary } from "./chat";

export interface ThreadPage {
  items: ThreadSummary[];
  next: string | null;
}

/** The solid of a project, the face of a person or the initials of a group. */
export function ThreadPicture({
  title,
  person,
  project,
}: {
  title: string;
  person?: React.ComponentProps<typeof Face>["person"] | null;
  project?: ProjectLook;
}) {
  const { id } = useWorkspace();
  if (project) return <ProjectSolid project={project} />;
  if (person) return <Face person={person} workspace={id} />;
  return (
    <span className="thread-mark" aria-hidden="true">
      {initials(title)}
    </span>
  );
}

function preview({ last, is_group, project_id }: ThreadSummary) {
  if (!last) return "Nessun messaggio";
  if (last.removed) return "Messaggio rimosso";
  const author = last.own
    ? "Tu: "
    : is_group || project_id
      ? last.author!.split(" ")[0] + ": "
      : "";
  return author + last.body;
}

export function ThreadList({
  page,
  error,
  retry,
  selected,
  choose,
  start,
}: {
  page: ThreadPage | undefined;
  error: number | undefined;
  retry: () => void;
  selected: string | null;
  choose: (thread: string) => void;
  start: () => void;
}) {
  const { id, projects } = useWorkspace();
  const [older, setOlder] = useState<ThreadPage | null>(null);
  const { run, busy, problem } = useAction(() => {});
  // A new first page can reorder conversations, so older pages start again.
  useEffect(() => setOlder(null), [page]);
  const next = older ? older.next : page?.next;
  const items = [...(page?.items ?? [])];
  for (const item of older?.items ?? [])
    if (!items.some((entry) => entry.id === item.id)) items.push(item);

  async function more() {
    const result = await run(() =>
      chatRequest<ThreadPage>(`workspaces/${id}/threads?before=${next}`),
    );
    if (result)
      setOlder((previous) => ({
        items: [...(previous?.items ?? []), ...result.value.items],
        next: result.value.next,
      }));
  }

  return (
    <div className="thread-scroll">
      <div className="thread-head">
        <span className="phone-only">
          <AreaObject name="messages" />
        </span>
        <h1>Messaggi</h1>
        <IconButton
          icon="plus"
          label="Nuova conversazione"
          bare={false}
          data-opens="start"
          onClick={start}
        />
      </div>
      {error !== undefined && (
        <p className="problem" role="alert">
          {error === 403
            ? "La chat non è attiva in questo workspace. "
            : "Le conversazioni potrebbero non essere aggiornate. "}
          <button type="button" className="link" onClick={retry}>
            Riprova
          </button>
        </p>
      )}
      {!page && error === undefined && <p role="status">Carico…</p>}
      {page && items.length === 0 && (
        <div className="empty">
          <AreaObject name="messages" />
          <p>Non hai ancora conversazioni. Inizia tu.</p>
        </div>
      )}
      <ul>
        {items.map((thread) => (
          <li key={thread.id}>
            <button
              type="button"
              className="thread"
              aria-current={thread.id === selected ? "true" : undefined}
              onClick={() => choose(thread.id)}
            >
              <ThreadPicture
                title={thread.title}
                person={thread.person}
                project={projects.get(thread.project_id ?? "")}
              />
              <span className="thread-text">
                <strong>{thread.title}</strong>
                <span>{preview(thread)}</span>
              </span>
              {thread.unread > 0 && (
                <span className="unread">
                  {thread.unread}
                  <span className="visually-hidden"> da leggere</span>
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      <Problem>{problem}</Problem>
      {next && (
        <button
          type="button"
          className="button thread-more"
          disabled={busy}
          onClick={() => void more()}
        >
          Altre conversazioni
        </button>
      )}
    </div>
  );
}
