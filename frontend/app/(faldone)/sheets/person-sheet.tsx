"use client";

import { useRouter } from "next/navigation";
import { msg, t } from "../../text";
import { chatRequest } from "../messaggi/chat";
import { Face, type PersonSummary } from "../person";
import { profileScreen, projectScreen, ScreenLink } from "../screen-link";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";

interface PersonCard extends PersonSummary {
  about: string;
  own: boolean;
  /** Only what the reader and the person have in common. */
  projects: { id: string; name: string; color: string }[];
  teams: string[];
}

export function PersonSheet({ id }: { id: string }) {
  const { id: workspace, overview, revision } = useWorkspace();
  const router = useRouter();
  const { data, error, retry } = useResource<PersonCard>(
    `workspaces/${workspace}/people/${id}`,
    revision,
  );
  const { run, busy, problem } = useAction(() => {});
  const receipt = useReceipt();

  async function write() {
    const started = await run(
      () =>
        // An existing direct conversation with the person opens again.
        chatRequest<{ id: string }>(`workspaces/${workspace}/threads`, {
          method: "POST",
          body: JSON.stringify({
            id: receipt(id)["Idempotency-Key"],
            title: null,
            members: [id],
          }),
        }),
      { 403: msg("You can’t write to this person.") },
    );
    if (started)
      router.push(
        "/messaggi?" +
          new URLSearchParams({ w: workspace, thread: started.value.id }),
      );
  }
  return (
    <Sheet
      title={data?.name ?? t("Person")}
      kind={t("Profile")}
      object="profile"
    >
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <>
          <div className="person-card">
            <Face person={data} workspace={workspace} />
            <div>
              {data.title && (
                <p>
                  <strong>{data.title}</strong>
                </p>
              )}
              {data.about && <p className="person-about">{data.about}</p>}
              {!data.title && !data.about && (
                <p className="quiet">
                  {data.own
                    ? t("Tell your colleagues what you do.")
                    : t("Nothing else added yet.")}
                </p>
              )}
            </div>
          </div>
          {data.own ? (
            <div className="actions">
              <ScreenLink
                className="button"
                href={profileScreen(workspace, { section: "card" })}
              >
                {t("Edit")}
              </ScreenLink>
            </div>
          ) : (
            overview.modules.chat && (
              <div className="actions">
                <button
                  type="button"
                  className="button primary"
                  disabled={busy}
                  onClick={() => void write()}
                >
                  {t("Write a message")}
                </button>
              </div>
            )
          )}
          <Problem>{problem}</Problem>
          {data.projects.length > 0 && (
            <section className="gathered">
              <h3>{data.own ? t("Your projects") : t("Projects in common")}</h3>
              <ul>
                {data.projects.map((project) => (
                  <li key={project.id} data-color={project.color}>
                    <ScreenLink href={projectScreen(workspace, project.id)}>
                      <strong>{project.name}</strong>
                    </ScreenLink>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.teams.length > 0 && (
            <section className="gathered">
              <h3>{data.own ? t("Your teams") : t("Teams in common")}</h3>
              <ul className="names">
                {data.teams.map((team) => (
                  <li key={team}>{team}</li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </Sheet>
  );
}
