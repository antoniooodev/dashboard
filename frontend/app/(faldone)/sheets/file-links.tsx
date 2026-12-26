import { useState } from "react";
import { localEventDay, request } from "../../model";
import { ChoiceField } from "../form-parts";
import { LinkBox } from "../link-box";
import { FreshSignIn, Problem } from "../sheet";
import { nearDayLabel, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

interface ExternalLink {
  id: string;
  expires_at: string;
}
const durations = [
  ["15", "15 minuti"],
  ["30", "30 minuti"],
  ["60", "Un’ora"],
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
      { 409: "Questo file ha già 30 link attivi. Revocane uno." },
    );
    if (saved?.value.url)
      setCreated({
        id: saved.value.id,
        url: new URL(saved.value.url, location.origin).href,
      });
  }
  return (
    <section className="sheet-section">
      <h3>Link per persone esterne</h3>
      <p className="quiet">
        Chi ha il link scarica il file senza un account. Il link smette di
        valere anche se sostituisci il file.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <ChoiceField
          label="Vale per"
          value={minutes}
          choices={durations}
          change={setMinutes}
        />
        <div className="actions">
          <button className="button primary" disabled={busy}>
            Crea un link
          </button>
        </div>
      </form>
      {fresh && (
        <FreshSignIn
          reason="Per far uscire un file dal workspace serve un accesso recente con doppia verifica. Conferma, poi ripeti."
          confirmed={clear}
        />
      )}
      <Problem>{problem}</Problem>
      {shown && <LinkBox key={shown.id} url={shown.url} />}
      {data.items.length > 0 && (
        <ul className="settings-list" aria-label="Link attivi">
          {data.items.map(({ id, expires_at }) => {
            const until = `${nearDayLabel(localEventDay(expires_at, zone), today).toLowerCase()} alle ${timeLabel(expires_at, zone)}`;
            return (
              <li key={id}>
                <div>
                  <strong>Scade {until}</strong>
                  {id === shown?.id && <span>Appena creato</span>}
                </div>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  aria-label={"Revoca il link che scade " + until}
                  onClick={() =>
                    void run(() =>
                      request(`${path}/${id}`, { method: "DELETE" }),
                    )
                  }
                >
                  Revoca
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
