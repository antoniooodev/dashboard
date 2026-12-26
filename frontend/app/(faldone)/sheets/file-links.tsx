import { useState } from "react";
import { localEventDay, request } from "../../model";
import { msg, t } from "../../text";
import { ChoiceField } from "../form-parts";
import { LinkBox } from "../link-box";
import { FreshSignIn, Problem } from "../sheet";
import { dayInSentence, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

interface ExternalLink {
  id: string;
  expires_at: string;
}
const durations = [
  ["15", msg("15 minutes")],
  ["30", msg("30 minutes")],
  ["60", msg("One hour")],
] as const;

/**
 * Links that open one file without an account. The service answers 404 where
 * the workspace does not allow them, and then nothing mentions them.
 */
export function useFileLinks(
  path: string | null,
  /** Changes with the content, because a new content ends earlier links. */
  revision: number,
) {
  const [changes, setChanges] = useState(0);
  const { data } = useResource<{ items: ExternalLink[] }>(
    path,
    revision + changes,
  );
  return { data, changed: () => setChanges((count) => count + 1) };
}

export function FileLinks({
  path,
  links: { data, changed },
}: {
  path: string;
  links: ReturnType<typeof useFileLinks>;
}) {
  const { zone, today } = useWorkspace();
  const [minutes, setMinutes] = useState<(typeof durations)[number][0]>("60");
  const [created, setCreated] = useState<{ id: string; url: string } | null>(
    null,
  );
  const { run, busy, problem, fresh, clear } = useAction(changed);
  if (!data) return null;
  const shown = data.items.some(({ id }) => id === created?.id)
    ? created
    : null;

  async function create() {
    const id = crypto.randomUUID();
    const saved = await run(
      () =>
        request<ExternalLink & { url?: string }>(`${path}/${id}`, {
          method: "PUT",
          body: JSON.stringify({ minutes: Number(minutes) }),
        }),
      { 409: msg("This file already has 30 active links. Revoke one.") },
    );
    if (saved?.value.url)
      setCreated({
        id: saved.value.id,
        url: new URL(saved.value.url, location.origin).href,
      });
  }
  return (
    <section className="sheet-section">
      <h3>{t("Link for external people")}</h3>
      <p className="quiet">
        {t(
          "Anyone with the link downloads the file without an account. The link also stops working if you replace the file.",
        )}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <ChoiceField
          label={t("Valid for")}
          value={minutes}
          choices={durations.map(([id, name]) => [id, t(name)] as const)}
          change={setMinutes}
        />
        <div className="actions">
          <button className="button primary" disabled={busy}>
            {t("Create a link")}
          </button>
        </div>
      </form>
      {fresh && (
        <FreshSignIn
          reason={t(
            "To let a file out of the workspace, you need a recent sign-in with two-step verification. Confirm, then try again.",
          )}
          confirmed={clear}
        />
      )}
      <Problem>{problem}</Problem>
      {shown && <LinkBox key={shown.id} url={shown.url} />}
      {data.items.length > 0 && (
        <ul className="settings-list" aria-label={t("Active links")}>
          {data.items.map(({ id, expires_at }) => {
            const until = t("{day} at {time}", {
              day: dayInSentence(localEventDay(expires_at, zone), today),
              time: timeLabel(expires_at, zone),
            });
            return (
              <li key={id}>
                <div>
                  <strong>{t("Expires {until}", { until })}</strong>
                  {id === shown?.id && <span>{t("Just created")}</span>}
                </div>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  aria-label={t("Revoke the link that expires {until}", {
                    until,
                  })}
                  onClick={() =>
                    void run(() =>
                      request(`${path}/${id}`, { method: "DELETE" }),
                    )
                  }
                >
                  {t("Revoke")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
