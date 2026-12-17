import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";

export type MentionRecipient = { id: string; name: string };

export function MentionPicker({
  path,
  apiPrefix,
  selected,
  changed,
  disabled,
  expire,
}: {
  path: string;
  apiPrefix?: string;
  selected: MentionRecipient[];
  changed: (recipients: MentionRecipient[]) => void;
  disabled: boolean;
  expire: () => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<MentionRecipient[] | null>(null);
  const [error, setError] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const disclosure = useRef<HTMLElement>(null);
  const search = query.trim();

  useEffect(() => {
    if (!search) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      request<{ items: MentionRecipient[] }>(
        path + "/mention-options?q=" + encodeURIComponent(search),
        { signal: abort.signal },
        apiPrefix,
      ).then(
        (result) => {
          if (!abort.signal.aborted) setItems(result.items);
        },
        (reason: unknown) => {
          if (abort.signal.aborted) return;
          if (reason instanceof ApiError && reason.status === 401) expire();
          else setError(true);
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [path, apiPrefix, search, expire]);

  const options = items?.filter(
    (person) => !selected.some(({ id }) => id === person.id),
  );

  return (
    <details>
      <summary ref={disclosure}>
        Menziona persone{selected.length > 0 && " (" + selected.length + ")"}
      </summary>
      <fieldset disabled={disabled}>
        <legend>Destinatari delle menzioni</legend>
        {selected.length > 0 && (
          <ul aria-label="Persone selezionate">
            {selected.map((person) => (
              <li key={person.id}>
                {person.name}{" "}
                <button
                  type="button"
                  className="secondary"
                  aria-label={"Rimuovi menzione di " + person.name}
                  onClick={() => {
                    changed(selected.filter(({ id }) => id !== person.id));
                    (searchInput.current ?? disclosure.current)?.focus();
                  }}
                >
                  Rimuovi
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected.length < 10 && (
          <label>
            {apiPrefix
              ? "Cerca tra i partecipanti"
              : "Cerca tra i lettori della pagina"}
            <input
              ref={searchInput}
              type="search"
              value={query}
              maxLength={100}
              onChange={(event) => {
                if (event.target.value.trim() !== search) {
                  setError(false);
                  setItems(null);
                }
                setQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
            />
          </label>
        )}
        {selected.length === 10 && (
          <p role="status">10 destinatari selezionati.</p>
        )}
        {error && <p role="alert">Ricerca delle persone non disponibile.</p>}
        {search && !error && !items && <p role="status">Ricerca in corso…</p>}
        {search && options?.length === 0 && (
          <p role="status">Nessuna persona trovata.</p>
        )}
        {selected.length < 10 && options && options.length > 0 && (
          <ul aria-label="Persone trovate">
            {options.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  className="secondary"
                  aria-label={"Menziona " + person.name}
                  onClick={() => {
                    changed([...selected, person]);
                    (selected.length === 9
                      ? disclosure.current
                      : searchInput.current
                    )?.focus();
                  }}
                >
                  {person.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
    </details>
  );
}
