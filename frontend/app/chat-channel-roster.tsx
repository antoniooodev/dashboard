import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type Person = { id: string; name: string };
type Roster = { revision: number; items: Person[] };
type Change = { id: string; present: boolean; revision: number };

export function ChatChannelRoster({
  base,
  thread,
  prefix,
  expire,
  changed,
}: {
  base: string;
  thread: string;
  prefix: string;
  expire: () => void;
  changed: () => void;
}) {
  const path = base + "/threads/" + thread + "/channel-members";
  const [roster, setRoster] = useState<Roster | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [query, setQuery] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [fresh, setFresh] = useState<Change | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const search = query.trim();

  useEffect(() => {
    const controller = new AbortController();
    request<Roster>(path, { signal: controller.signal }, prefix).then(
      (data) => {
        if (!controller.signal.aborted) setRoster(data);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Non puoi gestire i partecipanti di questo canale.");
      },
    );
    return () => controller.abort();
  }, [path, prefix, expire, refresh]);

  useEffect(() => {
    if (!search) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      request<{ items: Person[] }>(
        base + "/members?q=" + encodeURIComponent(search),
        { signal: controller.signal },
        prefix,
      ).then(
        ({ items }) => {
          if (!controller.signal.aborted) setPeople(items);
        },
        (reason) => {
          if (controller.signal.aborted) return;
          if (reason instanceof ApiError && reason.status === 401) expire();
          else setError("Ricerca delle persone non disponibile.");
        },
      );
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, prefix, expire, search]);

  async function apply(change: Change) {
    setBusy(true);
    setFresh(null);
    setError("");
    setNotice("");
    try {
      const current = await request<Roster>(
        path + "/" + change.id,
        {
          method: "PUT",
          body: JSON.stringify({
            present: change.present,
            revision: change.revision,
          }),
        },
        prefix,
      );
      setRoster(current);
      setNotice(
        change.present
          ? "Persona aggiunta al canale."
          : "Accesso al canale revocato.",
      );
      changed();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(change);
      else if (reason instanceof ApiError && reason.status === 409) {
        setError(
          "L’elenco dei partecipanti è cambiato o il canale è al completo.",
        );
        setRefresh((n) => n + 1);
      } else setError("Impossibile aggiornare il partecipante.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Partecipanti del canale">
      {roster && (
        <fieldset disabled={busy}>
          <legend>Gestisci partecipanti</legend>
          <ul className="list">
            {roster.items.map((person) => (
              <li key={person.id} className="settings-row">
                <span>{person.name}</span>
                <button
                  type="button"
                  className="secondary"
                  aria-label={"Revoca accesso a " + person.name}
                  onClick={() =>
                    void apply({
                      id: person.id,
                      present: false,
                      revision: roster.revision,
                    })
                  }
                >
                  Revoca
                </button>
              </li>
            ))}
          </ul>
          <label>
            Cerca nel workspace{" "}
            <input
              type="search"
              value={query}
              maxLength={100}
              onChange={(event) => {
                setQuery(event.target.value);
                setPeople([]);
              }}
            />
          </label>
          <p>Chi viene aggiunto al canale può consultare la sua cronologia.</p>
          {search && (
            <ul className="list">
              {people
                .filter(
                  (person) => !roster.items.some(({ id }) => id === person.id),
                )
                .map((person) => (
                  <li key={person.id} className="settings-row">
                    <span>{person.name}</span>
                    <button
                      type="button"
                      className="secondary"
                      aria-label={"Aggiungi " + person.name + " al canale"}
                      onClick={() =>
                        void apply({
                          id: person.id,
                          present: true,
                          revision: roster.revision,
                        })
                      }
                    >
                      Aggiungi
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </fieldset>
      )}
      {fresh && (
        <>
          <FreshLogin
            membership
            newTab
            description="Conferma l’accesso per completare la modifica del canale."
            confirmed={() => void apply(fresh)}
          />
          <button
            type="button"
            className="secondary"
            onClick={() => void apply(fresh)}
          >
            Riprova dopo la conferma
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
