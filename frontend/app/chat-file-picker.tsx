import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";

export type ChatFile = { id: string; name: string };
type FileOption = ChatFile & { folder: string };

export function ChatFilePicker({
  path,
  prefix,
  selected,
  changed,
  disabled,
  expire,
}: {
  path: string;
  prefix: string;
  selected: ChatFile[];
  changed: (files: ChatFile[]) => void;
  disabled: boolean;
  expire: () => void;
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<FileOption[] | null>(null);
  const [error, setError] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const term = query.trim();

  useEffect(() => {
    if (!term) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      request<{ items: FileOption[] }>(
        path + "/file-options?q=" + encodeURIComponent(term),
        { signal: abort.signal },
        prefix,
      ).then(
        ({ items }) => {
          if (!abort.signal.aborted) setItems(items);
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
  }, [term, path, prefix, expire]);

  const options = items?.filter(
    (item) => !selected.some(({ id }) => id === item.id),
  );
  return (
    <details>
      <summary ref={trigger}>
        Allega dalla libreria
        {selected.length > 0 && " (" + selected.length + ")"}
      </summary>
      <fieldset disabled={disabled}>
        <legend>Allegati del messaggio</legend>
        {selected.length > 0 && (
          <ul aria-label="File selezionati">
            {selected.map((file) => (
              <li key={file.id}>
                {file.name}{" "}
                <button
                  type="button"
                  className="secondary"
                  aria-label={"Rimuovi " + file.name}
                  onClick={() => {
                    changed(selected.filter(({ id }) => id !== file.id));
                    (search.current ?? trigger.current)?.focus();
                  }}
                >
                  Rimuovi
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected.length < 5 ? (
          <>
            <label>
              Cerca file da allegare{" "}
              <input
                ref={search}
                type="search"
                value={query}
                maxLength={100}
                onChange={(event) => {
                  if (event.target.value.trim() !== term) {
                    setItems(null);
                    setError(false);
                  }
                  setQuery(event.target.value);
                }}
              />
            </label>
            {term && !items && !error && <p role="status">Ricerca in corso…</p>}
            {options?.length === 0 && (
              <p role="status">Nessun file disponibile.</p>
            )}
            {options && options.length > 0 && (
              <ul>
                {options.map((file) => (
                  <li key={file.id}>
                    {file.folder}{" "}
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => {
                        changed([...selected, file]);
                        (selected.length === 4
                          ? trigger.current
                          : search.current
                        )?.focus();
                      }}
                    >
                      Allega {file.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <p role="status">Hai selezionato cinque file.</p>
        )}
        {error && <p role="alert">Impossibile cercare i file.</p>}
      </fieldset>
    </details>
  );
}
