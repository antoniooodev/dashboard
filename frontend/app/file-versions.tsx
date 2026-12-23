import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { PopoverButton } from "./menu";

type History = {
  items: { id: string; version_number: number; superseded_at: string }[];
  next: number | null;
};

export function FileVersions({
  path,
  name,
  disabled,
  expire,
  restore,
}: {
  path: string;
  name: string;
  disabled: boolean;
  expire: () => void;
  restore: (file: File) => Promise<boolean>;
}) {
  return (
    <PopoverButton
      label={"Versioni di " + name}
      disabled={disabled}
      placement="bottom-end"
      content={(close) => (
        <HistoryList
          path={path}
          name={name}
          expire={expire}
          restore={restore}
          close={close}
        />
      )}
    >
      Versioni<span className="visually-hidden">{` di ${name}`}</span>
    </PopoverButton>
  );
}

function HistoryList({
  path,
  name,
  expire,
  restore,
  close,
}: {
  path: string;
  name: string;
  expire: () => void;
  restore: (file: File) => Promise<boolean>;
  close: () => void;
}) {
  const [page, setPage] = useState<History | null>(null);
  const [cursors, setCursors] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const scope = useRef<AbortController | null>(null);
  const before = cursors.at(-1);
  const base = path + "/versions";
  useEffect(() => {
    const abort = new AbortController();
    scope.current = abort;
    setPage(null);
    setError("");
    request<History>(base + (before ? `?before=${before}` : ""), {
      signal: abort.signal,
    }).then(
      (data) => {
        if (!abort.signal.aborted) setPage(data);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile caricare le versioni.");
      },
    );
    return () => abort.abort();
  }, [base, before, expire, retry]);

  async function restoreVersion(id: string) {
    const signal = scope.current?.signal;
    if (!signal || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/v1/${base}/${id}`, {
        cache: "no-store",
        signal,
      });
      if (!response.ok) throw new ApiError(response.status);
      const bytes = await response.blob();
      if (signal.aborted) return;
      if (await restore(new File([bytes], name, { type: bytes.type }))) close();
      else if (!signal.aborted)
        setError("Impossibile ripristinare questa versione.");
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError("Versione non disponibile.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="file-version-history">
      {error && <p role="alert">{error}</p>}
      {!page &&
        (error ? (
          <button
            className="secondary"
            type="button"
            onClick={() => setRetry((value) => value + 1)}
          >
            Riprova
          </button>
        ) : (
          <p role="status">Caricamento delle versioni…</p>
        ))}
      {page?.items.length === 0 && (
        <p className="empty">Nessuna versione precedente disponibile.</p>
      )}
      {page && page.items.length > 0 && (
        <ul className="list" aria-label="Versioni precedenti">
          {page.items.map(({ id, version_number, superseded_at }) => (
            <li key={id}>
              <strong>Versione {version_number}</strong>
              {" · "}
              <time dateTime={superseded_at}>
                {new Date(superseded_at).toLocaleDateString("it-IT")}
              </time>
              <div className="toolbar">
                <a
                  className="secondary"
                  href={`/api/v1/${base}/${id}`}
                  download={name}
                  aria-label={`Scarica versione ${version_number}`}
                >
                  Scarica
                </a>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void restoreVersion(id)}
                >
                  Ripristina versione {version_number}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {busy && <p role="status">Ripristino in corso…</p>}
      {page && (before || page.next) && (
        <div
          className="toolbar"
          role="group"
          aria-label="Pagine delle versioni"
        >
          <button
            type="button"
            className="secondary"
            disabled={busy || !before}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Più recenti
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy || !page.next}
            onClick={() => {
              if (page.next) setCursors([...cursors, page.next]);
            }}
          >
            Più vecchie
          </button>
        </div>
      )}
    </div>
  );
}
