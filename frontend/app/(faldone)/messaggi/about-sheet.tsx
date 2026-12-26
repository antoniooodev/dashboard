"use client";

import { useState } from "react";
import { PersonRow } from "../person";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import { ChannelPeople } from "./channel-people";
import { chatRequest, useChat, type MessagePage, type Resources } from "./chat";
import { ResourceList } from "./resources";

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
  const place = thread?.is_channel ? "canale" : "gruppo";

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
      title={thread?.title ?? "Conversazione"}
      kind="Dettagli della conversazione"
      project={project}
      object="messages"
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
                Persone <span>{thread.participants.length}</span>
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
                Partecipa chi fa parte del progetto. Le persone si gestiscono
                dal progetto.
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
                  {contact.blocked ? "Sblocca contatto" : "Blocca contatto"}
                </button>
              </div>
            )}
            {thread.is_group && !thread.can_manage_channel && (
              <div>
                {leaving && (
                  <p>
                    Uscendo dal {place} non vedrai più i messaggi. Per rientrare
                    serve un nuovo invito.
                  </p>
                )}
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={exit.busy}
                    onClick={() => (leaving ? void leave() : setLeaving(true))}
                  >
                    {leaving ? "Conferma, esci" : "Esci dal " + place}
                  </button>
                  {leaving && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => setLeaving(false)}
                    >
                      Resta
                    </button>
                  )}
                </div>
              </div>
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
