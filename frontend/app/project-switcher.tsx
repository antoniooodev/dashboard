"use client";
import { useState, type ReactNode } from "react";
import { Check, FolderKanban, LayoutGrid, Plus } from "./icons";
import { SearchField } from "./composer-ui";
import { PopoverButton } from "./menu";
import type { Project } from "./model";

/**
 * Rail project switcher: the trigger shows the open project's icon; the
 * panel lists projects with their open tasks, filters them by name and
 * offers the project overview and project creation.
 */
export function ProjectSwitcher({
  projects,
  selectedId,
  openTasks,
  icon,
  disabled,
  open,
  showAll,
  create,
}: {
  projects: Project[];
  selectedId: string;
  /** Open tasks assigned to the user, by project id. */
  openTasks: Map<string, number>;
  icon: (project: Project) => ReactNode;
  /** True when projects cannot be opened (task module off). */
  disabled: boolean;
  open: (id: string) => void;
  showAll: () => void;
  create?: () => void;
}) {
  const [query, setQuery] = useState("");
  const selected = projects.find(({ id }) => id === selectedId);
  const term = query.trim().toLocaleLowerCase("it");
  const visible = term
    ? projects.filter(({ name, category }) =>
        (name + " " + category).toLocaleLowerCase("it").includes(term),
      )
    : projects;
  return (
    <PopoverButton
      label="Cambia progetto"
      className="rail-project"
      panelClassName="project-switcher"
      placement="right-start"
      onOpenChange={(next) => !next && setQuery("")}
      content={(close) => (
        <div
          className="project-switcher-body"
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            const items = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                "input, button:not(:disabled)",
              ),
            ];
            const index = items.indexOf(document.activeElement as HTMLElement);
            const step = event.key === "ArrowDown" ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus();
            event.preventDefault();
          }}
        >
          <header className="project-switcher-head">
            <span>Progetti</span>
            <small>{projects.length}</small>
          </header>
          {projects.length > 4 && (
            <SearchField
              label="Cerca progetti"
              placeholder="Cerca progetti"
              maxLength={100}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          <ul className="project-switcher-list">
            {visible.map((project) => {
              const count = openTasks.get(project.id) ?? 0;
              const current = project.id === selectedId;
              return (
                <li key={project.id}>
                  <button
                    type="button"
                    aria-current={current ? "true" : undefined}
                    disabled={disabled}
                    onClick={() => {
                      close(false);
                      open(project.id);
                    }}
                  >
                    {icon(project)}
                    <span className="project-switcher-text">
                      <strong>{project.name}</strong>
                      <small>
                        {project.category}
                        {" · "}
                        {count === 0
                          ? "nessuna attività aperta"
                          : count === 1
                            ? "1 attività aperta"
                            : count + " attività aperte"}
                      </small>
                    </span>
                    {current && (
                      <Check
                        size={16}
                        className="project-switcher-check"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {visible.length === 0 && (
            <p className="project-switcher-empty">Nessun progetto trovato.</p>
          )}
          <footer className="project-switcher-foot">
            <button
              type="button"
              onClick={() => {
                close(false);
                showAll();
              }}
            >
              <LayoutGrid size={15} aria-hidden="true" />
              Tutti i progetti
            </button>
            {create && (
              <button
                type="button"
                onClick={() => {
                  close(false);
                  create();
                }}
              >
                <Plus size={15} aria-hidden="true" />
                Nuovo progetto
                <kbd>P</kbd>
              </button>
            )}
          </footer>
        </div>
      )}
    >
      {selected ? (
        <span className="rail-project-mark" aria-hidden="true">
          {icon(selected)}
        </span>
      ) : (
        <span className="rail-project-mark none" aria-hidden="true">
          <FolderKanban size={17} />
        </span>
      )}
      <span className="rail-project-label">
        <small aria-hidden="true">Progetto</small>
        {selected ? (
          <strong>
            <span className="visually-hidden">Cambia progetto, aperto </span>
            {selected.name}
          </strong>
        ) : (
          <strong>
            <span className="visually-hidden">Cambia progetto</span>
            <span aria-hidden="true">Scegli un progetto</span>
          </strong>
        )}
      </span>
    </PopoverButton>
  );
}
