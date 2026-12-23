import { useEffect, useRef, useState } from "react";
import { ApiError, request, type Task } from "./model";
import { PopoverButton } from "./menu";
import { FreshLogin } from "./project-team";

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

type TemplatePickerProps<Fields> = {
  workspace: string;
  kind: "task" | "project" | "note";
  expire: () => void;
  draft?: (form: FormData) => { name: string; fields: object };
  apply?: (fields: Fields, draft: FormData) => void;
};

export function DraftTemplates<Fields>(props: TemplatePickerProps<Fields>) {
  return (
    <>
      <TemplatePicker {...props} />
      {props.kind !== "note" && <TemplatePicker {...props} shared />}
    </>
  );
}

function TemplatePicker<Fields>({
  workspace,
  kind,
  expire,
  draft,
  apply,
  shared = false,
}: TemplatePickerProps<Fields> & { shared?: boolean }) {
  type Entry = { id: string; name: string; fields?: Fields };
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const [canPublish, setCanPublish] = useState(false);
  const [fresh, setFresh] = useState(false);
  const receipt = useRef<{ body: string; key: string } | null>(null);
  const active = useRef<AbortController | null>(null);
  const base =
    `workspaces/${workspace}/templates/${kind}` + (shared ? "/shared" : "");
  const label = shared ? "Modelli del workspace" : "Modelli personali";

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    active.current = abort;
    setEntries(null);
    request<Entry[] | { items: Entry[]; can_publish: boolean }>(base, {
      signal: abort.signal,
    }).then(
      (data) => {
        if (abort.signal.aborted) return;
        if (Array.isArray(data)) setEntries(data);
        else {
          setEntries(data.items);
          setCanPublish(data.can_publish);
        }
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
      setFeedback(shared ? "Modello pubblicato." : "Modello salvato.");
      setRevision((value) => value + 1);
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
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
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
      else setError("Impossibile rimuovere il modello.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function applySelected(form: FormData) {
    const signal = active.current?.signal;
    if (!selected || !apply || !signal || busy) return;
    try {
      setBusy(true);
      setError("");
      const current = shared
        ? await request<Entry>(`${base}/${selected.id}`, { signal })
        : selected;
      if (signal.aborted) return;
      if (current.fields === undefined)
        throw new Error("Missing template fields");
      apply(current.fields, form);
      setFeedback("Modello applicato ai campi.");
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else {
        setError("Il modello non è disponibile.");
        if (reason instanceof ApiError && reason.status === 404)
          setRevision((value) => value + 1);
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="draft-templates">
      <PopoverButton
        label={label}
        className="secondary"
        placement="bottom-start"
        panelClassName="draft-templates-panel"
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setBusy(false);
            setError("");
            setFeedback("");
            setFresh(false);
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
              {shared && entries?.length === 0 && (
                <p>Nessun modello pubblicato.</p>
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
                      void applySelected(new FormData(form ?? undefined));
                    }}
                  >
                    Usa modello
                  </button>
                )}
                {selected && (!shared || canPublish) && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || fresh}
                    onClick={() => void remove()}
                  >
                    Rimuovi modello
                  </button>
                )}
                {draft && (!shared || canPublish) && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || fresh || entries === null}
                    onClick={(event) => {
                      void save(event.currentTarget.form);
                    }}
                  >
                    {shared
                      ? "Pubblica modello nel workspace"
                      : "Salva campi come modello"}
                  </button>
                )}
              </div>
              {fresh && (
                <FreshLogin
                  membership
                  newTab
                  confirmed={() => setFresh(false)}
                />
              )}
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
        {label}
      </PopoverButton>
    </div>
  );
}
