"use client";

import { useState, type ReactNode } from "react";
import { CircleDot, UsersRound } from "lucide-react";
import { PropertyChip, SearchField } from "./composer-ui";
import { projectStatusLabels, type Project } from "./model";

export function ProjectPortfolio({
  projects,
  renderProject,
}: {
  projects: Project[];
  renderProject: (project: Project) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [team, setTeam] = useState("");
  const teams = new Map<string, string>();
  for (const { workspace_team: assigned } of projects)
    if (assigned) teams.set(assigned.id, assigned.name);
  const text = query.trim().toLocaleLowerCase("it");
  const visible = projects.filter(
    (project) =>
      (!status || project.status === status) &&
      (!team || project.workspace_team?.id === team) &&
      (project.name.toLocaleLowerCase("it").includes(text) ||
        project.code.toLocaleLowerCase("it").includes(text)),
  );
  const orderedTeams = [...teams].sort((a, b) =>
    a[1].localeCompare(b[1], "it"),
  );

  return (
    <section className="card list" aria-label="Portafoglio progetti">
      <div className="filter-bar project-portfolio-filters">
        <SearchField
          label="Cerca per nome o codice progetto"
          placeholder="Cerca per nome o codice"
          value={query}
          maxLength={100}
          onChange={(event) => setQuery(event.target.value)}
        />
        <PropertyChip icon={<CircleDot />} label="Stato progetto">
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">Tutti gli stati</option>
            {Object.entries(projectStatusLabels).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </PropertyChip>
        {orderedTeams.length > 0 && (
          <PropertyChip icon={<UsersRound />} label="Team del progetto">
            <select
              value={team}
              onChange={(event) => setTeam(event.target.value)}
            >
              <option value="">Tutti i team</option>
              {orderedTeams.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </PropertyChip>
        )}
      </div>
      {visible.length > 0 ? (
        visible.map(renderProject)
      ) : (
        <p className="empty" role="status">
          {projects.length > 0
            ? "Nessun progetto corrisponde ai filtri."
            : "Nessun progetto presente."}
        </p>
      )}
    </section>
  );
}
