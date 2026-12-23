"use client";

import { useState } from "react";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { previousScreen, useAction, useWorkspace } from "../workspace";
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
  const { id: workspace, projects } = useWorkspace();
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
      color={project?.color ?? "none"}
    >
      {!thread ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <>
          <div>
            <section className="gathered">
              <h3>
                Persone <span>{thread.participants.length}</span>
              </h3>
              <ul className="names">
                {thread.participants.map((name, index) => (
                  <li key={name + index}>{name}</li>
                ))}
              </ul>
            </section>
            {project && (
              <p className="quiet">
                Partecipa chi fa parte del progetto. Le persone si gestiscono
                dal progetto.
              </p>
            )}
            {thread.can_manage_channel && (
              <p>
                <a
                  className="link"
                  href={previousScreen(workspace, {
                    area: "messaggi",
                    thread: id,
                  })}
                >
                  Gestisci persone e messaggi del canale
                </a>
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
