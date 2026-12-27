"use client";

import { useState } from "react";
import { t } from "../../text";
import { PersonRow } from "../person";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import { ChannelPeople } from "./channel-people";
import { chatRequest, useChat, type MessagePage, type Resources } from "./chat";
import { ResourceList } from "./resources";

/** Who takes part, beside a conversation of several people. */
export function ThreadPeople({
  thread,
  revision,
}: {
  thread: string;
  revision: number;
}) {
  const { id: workspace, open } = useWorkspace();
  const { data } = useChat<MessagePage>(
    `workspaces/${workspace}/threads/${thread}`,
    revision,
  );
  const people = data?.thread.people ?? [];
  if (people.length < 3) return null;
  return (
    <section className="gathered">
      <h3>
        {t("People")} <span>{people.length}</span>
      </h3>
      <ul className="names">
        {people.map((person) => (
          <li key={person.id}>
            <PersonRow {...{ person, workspace, open }} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** People, linked work and settings of one conversation. */
export function AboutSheet({
  thread: id,
  revision,
  refresh,
  left,
}: {
  thread: string;
  revision: number;
  refresh: () => void;
  left: () => void;
}) {
  const { id: workspace, projects, open } = useWorkspace();
  const path = `workspaces/${workspace}/threads/${id}`;
  const { data, error, retry } = useChat<MessagePage>(path, revision);
  const resources = useChat<Resources>(path + "/resources", revision);
  const { run, busy, problem } = useAction(refresh);
  // A refresh would read the conversation that the person has just left.
  const exit = useAction(() => {});
  const [leaving, setLeaving] = useState(false);
  const thread = data?.thread;
  const contact = thread?.contact;
  const project = projects.get(thread?.project_id ?? "");
  const place = thread?.is_channel ? t("channel") : t("group");

  async function leave() {
    if (
      await exit.run(() =>
        chatRequest(path + "/membership", { method: "DELETE" }),
      )
    )
      left();
  }
  return (
    <Sheet
      title={thread?.title ?? t("Conversation")}
      kind={t("Conversation details")}
      project={project}
      object="messages"
      foot={
        thread?.is_group &&
        !thread.can_manage_channel && (
          <>
            <button
              type="button"
              className="button"
              disabled={exit.busy}
              onClick={() => (leaving ? void leave() : setLeaving(true))}
            >
              {leaving
                ? t("Confirm, leave")
                : t("Leave the {place}", { place })}
            </button>
            {leaving && (
              <button
                type="button"
                className="button primary"
                onClick={() => setLeaving(false)}
              >
                {t("Stay")}
              </button>
            )}
          </>
        )
      }
    >
      {!thread ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <>
          <div>
            <section
              className={
                thread.can_manage_channel ? "sheet-section" : "gathered"
              }
            >
              <h3>
                {t("People")} <span>{thread.participants.length}</span>
              </h3>
              {thread.can_manage_channel ? (
                <ChannelPeople
                  thread={id}
                  people={thread.people ?? []}
                  revision={revision}
                  refresh={refresh}
                />
              ) : (
                <ul className="names">
                  {thread.people?.map((person) => (
                    <li key={person.id}>
                      <PersonRow {...{ person, workspace, open }} />
                    </li>
                  )) ??
                    thread.participants.map((name, index) => (
                      <li key={index}>{name}</li>
                    ))}
                </ul>
              )}
            </section>
            {project && (
              <p className="quiet">
                {t(
                  "Everyone in the project takes part. People are managed from the project.",
                )}
              </p>
            )}
            {contact && (
              <div className="actions">
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      chatRequest(path + "/contact-block", {
                        method: "PUT",
                        body: JSON.stringify({
                          blocked: !contact.blocked,
                          revision: contact.revision,
                        }),
                      }),
                    )
                  }
                >
                  {contact.blocked ? t("Unblock contact") : t("Block contact")}
                </button>
              </div>
            )}
            {leaving && (
              <p role="status">
                {t(
                  "If you leave the {place}, you no longer see its messages. To come back, you need a new invitation.",
                  { place },
                )}
              </p>
            )}
            <Problem>{problem || exit.problem}</Problem>
          </div>
          <div>
            <ResourceList resources={resources.data} thread={id} />
          </div>
        </>
      )}
    </Sheet>
  );
}
