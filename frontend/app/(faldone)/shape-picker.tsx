import { useState } from "react";
import { t } from "../text";
import { Solid } from "./art";
import { Icon } from "./icons";
import {
  familyLabels,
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
  const [family, setFamily] = useState<Family | "">("solids");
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
          aria-label={t("Search for a shape")}
          placeholder={t("Search: house, energy, deliveries")}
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
        <div className="choices" role="group" aria-label={t("Family")}>
          {(["", ...Object.keys(familyLabels)] as ("" | Family)[]).map(
            (name) => (
              <button
                key={name}
                type="button"
                aria-pressed={family === name}
                onClick={() => setFamily(name)}
              >
                {name ? t(familyLabels[name]) : t("All::shapes")}
              </button>
            ),
          )}
        </div>
      )}
      <div className="shapes" role="group" aria-label={t("Shape")}>
        {found.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={value === id}
            onClick={() => change(id)}
          >
            <Solid shape={id} color={color} />
            {t(label)}
          </button>
        ))}
      </div>
      <p className="quiet" role="status">
        {!found.length && t("No shape with this name. Try a similar idea.")}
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
    <section className="look" aria-label={t("Shape and color")}>
      <header>
        <h3>{t("Shape and color")}</h3>
        <button
          type="button"
          className="link"
          onClick={() =>
            change({ color: pick(colors), shape: pick(shapes).id })
          }
        >
          {t("Surprise me")}
        </button>
      </header>
      <div className="swatches" role="group" aria-label={t("Color")}>
        {colors.map((color) => (
          <button
            key={color}
            type="button"
            data-color={color}
            aria-label={t(projectColors[color])}
            title={t(projectColors[color])}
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
