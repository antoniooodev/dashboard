import { useEffect, useRef, useState } from "react";
import { ApiError, request, type Task } from "./model";
import { PopoverButton } from "./menu";

export type TaskTemplateFields = {
  title: string;
  priority: Task["priority"];
  description: string;
  tags: string[];
  checklist: string[];
  milestone: boolean;
  estimated_minutes: number | null;
};
export type ProjectTemplateFields = {
  name: string;
  category: string;
  color: string;
  description: string;
};
export type NoteTemplateFields = {
  title: string;
  content: string;
  blocks: object | null;
  tags: string[];
};

export function DraftTemplates<Fields>({
  workspace,
  kind,
  expire,
  draft,
  apply,
}: {
  workspace: string;
  kind: "task" | "project" | "note";
  expire: () => void;
  draft?: (form: FormData) => { name: string; fields: object };
  apply?: (fields: Fields, draft: FormData) => void;
}) {
  type Entry = { id: string; name: string; fields: Fields };
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const receipt = useRef<{ body: string; key: string } | null>(null);
  const active = useRef<AbortController | null>(null);
  const base = `workspaces/${workspace}/templates/${kind}`;

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    active.current = abort;
    setEntries(null);
    request<Entry[]>(base, { signal: abort.signal }).then(
      (data) => {
        if (!abort.signal.aborted) setEntries(data);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile caricare i modelli.");
      },
    );
    return () => abort.abort();
  }, [open, base, expire, revision]);

  const selected = entries?.find((entry) => entry.id === id);
  const groups = { task: "attività", project: "progetto", note: "pagina" }[
    kind
  ];

  async function save(form: HTMLFormElement | null) {
    if (!draft) return;
    const { name, fields } = draft(new FormData(form ?? undefined));
    if (!name.trim()) {
      setError("Compila il nome o il titolo prima di salvare il modello.");
      return;
    }
    const body = JSON.stringify({ name, fields });
    if (receipt.current?.body !== body)
      receipt.current = { body, key: crypto.randomUUID() };
    const key = receipt.current.key;
    const signal = active.current?.signal;
    if (!signal || busy) return;
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      await request(`${base}/${key}`, { body, method: "PUT", signal });
      if (signal.aborted) return;
      receipt.current = null;
      setId(key);
      setFeedback("Modello salvato.");
      setRevision((value) => value + 1);
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 400)
        setError("Compila i campi del modello e riprova.");
      else if (reason instanceof ApiError && reason.status === 409)
        setError("Il nome è già in uso o hai raggiunto il limite di modelli.");
      else setError("Impossibile salvare il modello.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function remove() {
    const signal = active.current?.signal;
    if (!selected || !signal || busy) return;
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      await request(`${base}/${selected.id}`, { method: "DELETE", signal });
      if (signal.aborted) return;
      setId("");
      setFeedback("Modello rimosso.");
      setRevision((value) => value + 1);
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError("Impossibile rimuovere il modello.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="draft-templates">
      <PopoverButton
        label="Modelli personali"
        className="secondary"
        placement="bottom-start"
        panelClassName="draft-templates-panel"
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setBusy(false);
            setError("");
            setFeedback("");
          }
        }}
        content={() =>
          open && (
            <>
              {entries === null && !error && (
                <p role="status">Caricamento modelli…</p>
              )}
              {entries && entries.length > 0 && (
                <label>
                  Modello di {groups}
                  <select
                    value={selected?.id ?? ""}
                    disabled={busy}
                    onChange={(event) => setId(event.target.value)}
                  >
                    <option value="">Scegli un modello</option>
                    {entries.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div
                className="toolbar"
                role="group"
                aria-label="Azioni del modello"
              >
                {selected && apply && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={(event) => {
                      const form = event.currentTarget.form;
                      apply(selected.fields, new FormData(form ?? undefined));
                      setFeedback("Modello applicato ai campi.");
                    }}
                  >
                    Usa modello
                  </button>
                )}
                {selected && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void remove()}
                  >
                    Rimuovi modello
                  </button>
                )}
                {draft && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || entries === null}
                    onClick={(event) => {
                      void save(event.currentTarget.form);
                    }}
                  >
                    Salva campi come modello
                  </button>
                )}
              </div>
              {feedback && <p role="status">{feedback}</p>}
              {error && <p role="alert">{error}</p>}
              {entries === null && error && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setError("");
                    setRevision((value) => value + 1);
                  }}
                >
                  Ricarica modelli
                </button>
              )}
            </>
          )
        }
      >
        Modelli personali
      </PopoverButton>
    </div>
  );
}
