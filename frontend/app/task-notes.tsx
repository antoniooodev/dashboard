import { useEffect, useState } from "react";
import { ApiError, request } from "./model";

interface Note {
  text: string;
  version: number;
}

export function TaskNotes({
  path,
  title,
  expire,
}: {
  path: string;
  title: string;
  expire: () => void;
}) {
  const [saved, setSaved] = useState<Note | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    request<Note>(path, { signal: abort.signal }).then(
      (note) => {
        if (abort.signal.aborted) return;
        setSaved(note);
        setDraft(note.text);
        setError("");
      },
      (e) => {
        if (abort.signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) expire();
        else setError("Impossibile aprire le note.");
      },
    );
    return () => abort.abort();
  }, [path, reload, expire]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!saved || busy || conflict) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await request<{ version: number }>(path, {
        method: "PUT",
        body: JSON.stringify({ text: draft, version: saved.version }),
      });
      setSaved({ text: draft, version: result.version });
      setStatus("Note salvate.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        setError(
          "Le note sono cambiate in un’altra sessione. Copia le modifiche che vuoi conservare prima di ricaricare.",
        );
      } else if (
        e instanceof ApiError &&
        (e.status === 403 || e.status === 404)
      ) {
        setSaved(null);
        setDraft("");
        setError("Le note non sono più accessibili.");
      } else setError("Salvataggio non riuscito. Riprova.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={save} className="task-notes">
      <p className="note-task-title">{title}</p>
      {saved && (
        <label>
          Appunti
          <textarea
            value={draft}
            rows={8}
            maxLength={10000}
            disabled={busy}
            onChange={(event) => {
              setDraft(event.target.value);
              setStatus("");
            }}
          />
        </label>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p role="status">{saved || error ? status : "Caricamento note…"}</p>
      <footer>
        {conflict || (!saved && error) ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setConflict(false);
              setSaved(null);
              setError("");
              setReload((value) => value + 1);
            }}
          >
            {conflict ? "Scarta la bozza e ricarica" : "Riprova"}
          </button>
        ) : (
          <button
            className="primary"
            disabled={!saved || busy || saved.text === draft}
          >
            {busy ? "Salvataggio…" : "Salva note"}
          </button>
        )}
      </footer>
    </form>
  );
}
