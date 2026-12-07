"use client";
import { useRef, useState } from "react";
import { DraftTemplates, type NoteTemplateFields } from "./draft-templates";

/**
 * The Composer: one creation surface for every kind of item. Its tabs switch
 * the type without closing the panel; the parent keeps the typed title and
 * passes it to the next form.
 */
export type ComposerType =
  "task" | "event" | "meeting" | "note" | "expense" | "project";

export const composerLabels: Record<ComposerType, string> = {
  task: "Attività",
  event: "Evento",
  meeting: "Riunione",
  note: "Nota",
  expense: "Spesa",
  project: "Progetto",
};

export function ComposerTabs({
  types,
  active,
  select,
}: {
  types: ComposerType[];
  active: ComposerType;
  select: (type: ComposerType) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={list}
      role="tablist"
      aria-label="Tipo da creare"
      className="composer-tabs"
      onKeyDown={(event) => {
        const step =
          event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        const index = types.indexOf(active);
        const next = types[(index + step + types.length) % types.length];
        list.current
          ?.querySelector<HTMLButtonElement>(`[data-type="${next}"]`)
          ?.focus();
      }}
    >
      {types.map((type) => (
        <button
          key={type}
          type="button"
          role="tab"
          data-type={type}
          aria-selected={type === active}
          tabIndex={type === active ? 0 : -1}
          onClick={() => type !== active && select(type)}
        >
          {composerLabels[type]}
        </button>
      ))}
    </div>
  );
}

/** Starting points for a new note; the text becomes the page content. */
const noteTemplates = [
  { id: "blank", name: "Pagina vuota", hint: "Solo il titolo", content: "" },
  {
    id: "minutes",
    name: "Verbale di riunione",
    hint: "Presenti, punti, decisioni",
    content:
      "Presenti\n\n\nPunti\n- \n\nDecisioni\n- \n\nProssimi passi\n- [ ] ",
  },
  {
    id: "spec",
    name: "Specifiche",
    hint: "Contesto, requisiti, domande",
    content: "Contesto\n\n\nRequisiti\n- \n\nDomande aperte\n- ",
  },
  {
    id: "checklist",
    name: "Checklist",
    hint: "Passi da spuntare",
    content: "- [ ] \n- [ ] \n- [ ] ",
  },
  {
    id: "journal",
    name: "Diario di progetto",
    hint: "Una sezione per giorno",
    content:
      new Date().toLocaleDateString("it-IT", { dateStyle: "long" }) + "\n- ",
  },
];

export function NoteComposer({
  workspace,
  expire,
  initialTitle,
  busy,
  create,
}: {
  workspace: string;
  expire: () => void;
  initialTitle: string;
  busy: boolean;
  create: (fields: NoteTemplateFields) => void;
}) {
  const [template, setTemplate] = useState("blank");
  const [title, setTitle] = useState(initialTitle);
  const [personal, setPersonal] = useState<NoteTemplateFields | null>(null);
  return (
    <form
      className="composer-form"
      onSubmit={(event) => {
        event.preventDefault();
        const chosen = noteTemplates.find((entry) => entry.id === template);
        create({
          content: chosen?.content ?? "",
          blocks: null,
          tags: [],
          ...personal,
          title: title.trim() || "Senza titolo",
        });
      }}
    >
      <label>
        Titolo della nota
        <input
          name="title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={160}
          placeholder="Titolo della nota"
          data-autofocus
        />
      </label>
      <p className="composer-hint">
        Si salva da sola mentre scrivi. Nella pagina, / inserisce i blocchi.
      </p>
      <fieldset className="composer-templates">
        <legend>Modello</legend>
        {noteTemplates.map((entry) => (
          <label key={entry.id} className="composer-template">
            <input
              type="radio"
              name="template"
              value={entry.id}
              checked={!personal && template === entry.id}
              onChange={() => {
                setPersonal(null);
                setTemplate(entry.id);
              }}
            />
            <span className="composer-template-preview" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <strong>{entry.name}</strong>
            <small>{entry.hint}</small>
          </label>
        ))}
      </fieldset>
      <DraftTemplates<NoteTemplateFields>
        workspace={workspace}
        kind="note"
        expire={expire}
        apply={(fields) => {
          setPersonal(fields);
          setTitle(fields.title);
        }}
      />
      {personal && <p role="status">Modello attivo · {personal.title}</p>}
      <footer>
        <button className="primary" disabled={busy}>
          Apri la pagina
        </button>
      </footer>
    </form>
  );
}
