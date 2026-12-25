import { useState } from "react";
import { localEventDay, request } from "../../model";
import { LinkBox } from "../link-box";
import { FreshSignIn, Problem } from "../sheet";
import { nearDayLabel, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

interface ExternalLink {
  id: string;
  expires_at: string;
}
const durations = [
  [15, "15 minuti"],
  [30, "30 minuti"],
  [60, "un’ora"],
] as const;

/**
 * Temporary links that open one file without an account. The service answers
 * 404 where the workspace does not allow them, and nothing is shown.
 */
export function FileLinks({
  path,
  revision,
}: {
  path: string;
  /** Changes with the content, because a new content ends earlier links. */
  revision: number;
}) {
  const { zone, today } = useWorkspace();
  const [changes, setChanges] = useState(0);
  const { data, error, retry } = useResource<{ items: ExternalLink[] }>(
    path,
    revision + changes,
  );
  const [minutes, setMinutes] = useState(60);
  const [created, setCreated] = useState<{ id: string; url: string } | null>(
    null,
  );
  const { run, busy, problem, fresh, clear } = useAction(() =>
    setChanges((count) => count + 1),
  );
  if (!data)
    return error === undefined || error === 403 || error === 404 ? null : (
      <p>
        I link per persone esterne non sono disponibili ora.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
        </button>
      </p>
    );
  const shown = data.items.some(({ id }) => id === created?.id)
    ? created
    : null;

  async function create() {
    const id = crypto.randomUUID();
    const saved = await run(
      () =>
        request<ExternalLink & { url?: string }>(`${path}/${id}`, {
          method: "PUT",
          body: JSON.stringify({ minutes }),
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
        className="with-button"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label className="field">
          Vale per
          <select
            className="input"
            value={minutes}
            onChange={({ target }) => setMinutes(Number(target.value))}
          >
            {durations.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button className="button" disabled={busy}>
          Crea un link
        </button>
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
