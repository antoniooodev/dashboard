import { useState } from "react";
import { Solid } from "./art";
import { Icon } from "./icons";
import {
  familyNames,
  findShapes,
  projectColors,
  projectShape,
  shapes,
  type Family,
  type ProjectColor,
  type Shape,
} from "./shapes";

export interface Look {
  color: string;
  shape: string | null;
}
const pick = <T,>(list: readonly T[]) =>
  list[Math.floor(Math.random() * list.length)];

/** Every solid, by idea or by family. */
export function ShapeField({
  color,
  value,
  change,
}: {
  color?: string;
  value: Shape | null;
  change: (shape: Shape) => void;
}) {
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<Family | "">("Solidi");
  // A search looks everywhere, whatever the family.
  const found = findShapes(
    query,
    query.trim() ? undefined : family || undefined,
  );
  return (
    <>
      <label className="find">
        <Icon name="search" size={18} />
        <input
          type="search"
          aria-label="Cerca una forma"
          placeholder="Cerca: casa, energia, consegne"
          maxLength={40}
          value={query}
          onChange={({ target }) => setQuery(target.value)}
          onKeyDown={(event) => {
            // Enter chooses the first shape instead of sending the form.
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (query.trim() && found.length) change(found[0].id);
          }}
        />
      </label>
      {!query.trim() && (
        <div className="choices" role="group" aria-label="Famiglia">
          {(["", ...familyNames] as const).map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={family === name}
              onClick={() => setFamily(name)}
            >
              {name || "Tutte"}
            </button>
          ))}
        </div>
      )}
      <div className="shapes" role="group" aria-label="Forma">
        {found.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={value === id}
            onClick={() => change(id)}
          >
            <Solid shape={id} color={color} />
            {label}
          </button>
        ))}
      </div>
      <p className="quiet" role="status">
        {!found.length &&
          "Nessuna forma con questo nome. Prova con un’idea vicina."}
      </p>
    </>
  );
}

/** The color and the solid of a project. The head of the sheet shows both. */
export function LookField({
  value,
  change,
}: {
  value: Look;
  change: (look: Look) => void;
}) {
  const colors = Object.keys(projectColors) as ProjectColor[];
  return (
    <section className="look" aria-label="Forma e colore">
      <header>
        <h3>Forma e colore</h3>
        <button
          type="button"
          className="link"
          onClick={() =>
            change({ color: pick(colors), shape: pick(shapes).id })
          }
        >
          Sorprendimi
        </button>
      </header>
      <div className="swatches" role="group" aria-label="Colore">
        {colors.map((color) => (
          <button
            key={color}
            type="button"
            data-color={color}
            aria-label={projectColors[color]}
            title={projectColors[color]}
            aria-pressed={value.color === color}
            onClick={() => change({ ...value, color })}
          />
        ))}
      </div>
      <ShapeField
        color={value.color}
        value={projectShape(value)}
        change={(shape) => change({ ...value, shape })}
      />
    </section>
  );
}
