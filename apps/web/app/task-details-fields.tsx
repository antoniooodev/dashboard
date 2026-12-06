"use client";

import { useState } from "react";
import {
  CalendarClock,
  FolderKanban,
  Repeat,
  Tag,
  Timer,
  Trash2,
} from "lucide-react";
import { PropertyChip, Switch } from "./composer-ui";
import type { Project, TaskDetails } from "./model";

export function TaskProjectField({
  projects,
  initialProject,
  details,
}: {
  projects: Project[];
  initialProject: string;
  details?: TaskDetails;
}) {
  const [project, setProject] = useState(initialProject);
  const select = (
    <select
      name="project_id"
      disabled={details?.shared}
      value={project}
      onChange={(event) => setProject(event.target.value)}
      required
    >
      {projects.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </select>
  );
  const shareable =
    !details && projects.some(({ id, joined }) => id === project && joined);
  return (
    <>
      <PropertyChip icon={<FolderKanban />} label="Progetto">
        {select}
      </PropertyChip>
      {shareable && (
        <Switch
          key={project}
          compact
          name="share_with_project"
          label="Condividi con i gestori del progetto"
          hint="Chi gestisce il progetto potrà riassegnarla"
        />
      )}
    </>
  );
}

type TaskFieldDefaults = Pick<
  TaskDetails,
  | "description"
  | "tags"
  | "checklist"
  | "starts_on"
  | "estimated_minutes"
  | "milestone"
  | "series_ordinal"
  | "series_size"
>;

export function TaskDetailsFields({
  details,
}: {
  details?: TaskFieldDefaults;
}) {
  const [checklist, setChecklist] = useState(details?.checklist ?? []);
  const series = details?.series_ordinal && (
    <p className="composer-note">
      Attività ricorrente · Occorrenza {details.series_ordinal} di{" "}
      {details.series_size}
    </p>
  );
  const description = (
    <textarea
      name="description"
      rows={2}
      maxLength={4000}
      defaultValue={details?.description ?? ""}
      placeholder="Aggiungi dettagli, link e contesto"
    />
  );
  const startsOn = (
    <input
      type="date"
      name="starts_on"
      defaultValue={details?.starts_on ?? ""}
    />
  );
  const estimate = (
    <input
      type="number"
      min={1}
      max={600000}
      step={1}
      name="estimated_minutes"
      defaultValue={details?.estimated_minutes ?? ""}
    />
  );
  const tags = (
    <input
      name="tags"
      maxLength={406}
      defaultValue={details?.tags.join(", ") ?? ""}
      placeholder="etichette"
    />
  );
  const checklistFields = (
    <fieldset className="composer-checklist">
      <legend className="visually-hidden">Checklist</legend>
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
            placeholder="Voce della checklist"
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
      <input type="hidden" name="checklist" value={JSON.stringify(checklist)} />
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
        + Aggiungi voce
      </button>
    </fieldset>
  );
  return (
    <>
      <label className="composer-body">
        <span className="visually-hidden">Descrizione attività</span>
        {description}
      </label>
      {checklistFields}
      <PropertyChip
        icon={<CalendarClock />}
        label="Data d’inizio"
        placeholder="Inizio"
      >
        {startsOn}
      </PropertyChip>
      <PropertyChip
        icon={<Timer />}
        label="Stima (minuti)"
        placeholder="Stima"
        suffix=" min"
      >
        {estimate}
      </PropertyChip>
      <label className="pchip pchip-text">
        <span className="pchip-icon" aria-hidden="true">
          <Tag />
        </span>
        <span className="visually-hidden">Tag, separati da virgola</span>
        {tags}
      </label>
      <label className="switch-chip" title="Segna come traguardo">
        <span>Traguardo</span>
        <input
          type="checkbox"
          role="switch"
          name="milestone"
          defaultChecked={details?.milestone ?? false}
        />
      </label>
      {series}
    </>
  );
}

export function TaskRecurrenceFields() {
  const [frequency, setFrequency] = useState("");
  const select = (
    <select
      name="repeat_frequency"
      value={frequency}
      onChange={(event) => setFrequency(event.target.value)}
    >
      <option value="">Nessuna</option>
      <option value="daily">Giornaliera</option>
      <option value="weekly">Settimanale</option>
      <option value="monthly">Mensile</option>
      <option value="yearly">Annuale</option>
    </select>
  );
  const interval = (
    <input
      type="number"
      name="repeat_interval"
      min={1}
      max={30}
      defaultValue={1}
      required
    />
  );
  const count = (
    <input
      type="number"
      name="repeat_count"
      min={2}
      max={100}
      defaultValue={4}
      required
    />
  );
  return (
    <>
      <PropertyChip icon={<Repeat />} label="Ripetizione" placeholder="Ripeti">
        {select}
      </PropertyChip>
      {frequency && (
        <>
          <PropertyChip
            label="Intervallo di ripetizione"
            suffix={
              frequency === "daily"
                ? " g"
                : frequency === "weekly"
                  ? " sett."
                  : frequency === "monthly"
                    ? " mesi"
                    : " anni"
            }
          >
            {interval}
          </PropertyChip>
          <PropertyChip label="Numero di occorrenze" suffix=" volte">
            {count}
          </PropertyChip>
        </>
      )}
    </>
  );
}
