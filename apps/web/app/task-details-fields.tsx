"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import type { TaskDetails } from "./model";

export function TaskDetailsFields({ details }: { details?: TaskDetails }) {
  const [checklist, setChecklist] = useState(details?.checklist ?? []);
  return (
    <>
      <label>
        Descrizione attività
        <textarea
          className="task-description"
          name="description"
          rows={3}
          maxLength={4000}
          defaultValue={details?.description ?? ""}
        />
      </label>
      <label>
        Data d’inizio
        <input
          type="date"
          name="starts_on"
          defaultValue={details?.starts_on ?? ""}
        />
      </label>
      <label>
        Tag, separati da virgola
        <input
          name="tags"
          maxLength={406}
          defaultValue={details?.tags.join(", ") ?? ""}
        />
      </label>
      <fieldset className="task-checklist">
        <legend>Checklist</legend>
        {checklist.map((item, index) => (
          <div className="task-checklist-item" key={item.id}>
            <input
              type="checkbox"
              aria-label={"Completa voce " + (index + 1)}
              checked={item.checked}
              onChange={(event) => {
                const checked = event.target.checked;
                setChecklist((items) =>
                  items.map((entry) =>
                    entry.id === item.id ? { ...entry, checked } : entry,
                  ),
                );
              }}
            />
            <input
              aria-label={"Voce " + (index + 1)}
              autoFocus={!item.text}
              value={item.text}
              maxLength={180}
              required
              onChange={(event) => {
                const text = event.target.value;
                setChecklist((items) =>
                  items.map((entry) =>
                    entry.id === item.id ? { ...entry, text } : entry,
                  ),
                );
              }}
            />
            <button
              type="button"
              className="icon-btn"
              aria-label={"Rimuovi voce " + (index + 1)}
              onClick={() =>
                setChecklist((items) =>
                  items.filter((entry) => entry.id !== item.id),
                )
              }
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        <input
          type="hidden"
          name="checklist"
          value={JSON.stringify(checklist)}
        />
        <button
          type="button"
          className="secondary"
          disabled={checklist.length >= 24}
          onClick={() =>
            setChecklist((items) => [
              ...items,
              { id: crypto.randomUUID(), text: "", checked: false },
            ])
          }
        >
          Aggiungi voce
        </button>
      </fieldset>
    </>
  );
}
