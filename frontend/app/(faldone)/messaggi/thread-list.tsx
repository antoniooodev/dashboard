"use client";

import { useEffect, useState } from "react";
import { t } from "../../text";
import { AreaObject, ProjectSolid, type ProjectLook } from "../art";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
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

/** Says that somebody named the reader in what is still to read. */
const Mentioned = () => (
  <span className="unread mentioned">
    <Icon name="at" size={16} />
    <span className="visually-hidden">{t("You were mentioned")}</span>
  </span>
);

export const UnreadCount = ({ count }: { count: number }) =>
  count > 0 && (
    <span className="unread">
      {count}
      <span className="visually-hidden"> {t("unread")}</span>
    </span>
  );

/** The latest words of a conversation, with who wrote them. */
export function preview({ last, is_group, project_id }: ThreadSummary) {
  if (!last) return t("No messages");
  if (last.removed) return t("Message removed");
  const author = last.own
    ? t("You") + ": "
    : is_group || project_id
      ? last.author!.split(" ")[0] + ": "
      : "";
  return author + last.body;
}

export function ThreadRow({
  thread,
  selected = false,
  choose,
}: {
  thread: ThreadSummary;
  selected?: boolean;
  choose: (thread: string) => void;
}) {
  const { projects } = useWorkspace();
  return (
    <button
      type="button"
      className="thread"
      data-opens={"thread:" + thread.id}
      aria-current={selected ? "true" : undefined}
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
      {thread.mentions && <Mentioned />}
      <UnreadCount count={thread.unread} />
    </button>
  );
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
  const { id } = useWorkspace();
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
        <h1>{t("Messages")}</h1>
        <IconButton
          icon="plus"
          label={t("New conversation")}
          bare={false}
          data-opens="start"
          onClick={start}
        />
      </div>
      {error !== undefined && (
        <p className="problem" role="alert">
          {error === 403
            ? t("Chat isn’t active in this workspace.")
            : t("The conversations may not be up to date.")}{" "}
          <button type="button" className="link" onClick={retry}>
            {t("Try again")}
          </button>
        </p>
      )}
      {!page && error === undefined && (
        <p role="status" className="loading">
          {t("Loading…")}
        </p>
      )}
      {page && items.length === 0 && (
        <div className="empty">
          <AreaObject name="messages" />
          <p>{t("You have no conversations yet. Start one.")}</p>
        </div>
      )}
      <ul>
        {items.map((thread) => (
          <li key={thread.id}>
            <ThreadRow
              thread={thread}
              selected={thread.id === selected}
              choose={choose}
            />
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
          {t("More conversations")}
        </button>
      )}
    </div>
  );
}
