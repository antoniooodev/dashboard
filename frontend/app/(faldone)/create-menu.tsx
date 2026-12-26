import { localEventDay, type Overview, type Profile } from "../model";
import { AreaObject, type Area } from "./art";
import { Icon } from "./icons";
import { ScreenLink } from "./screen-link";

const menu = "create-menu";

/** Opens the menu below. Phones have the same button in their bar. */
export const CreateButton = ({ phone = false }: { phone?: boolean }) =>
  phone ? (
    <button
      type="button"
      className="phone-create"
      popoverTarget={menu}
      aria-label="Crea"
    >
      <Icon name="plus" size={24} />
    </button>
  ) : (
    <button
      type="button"
      className="button primary rail-create"
      popoverTarget={menu}
    >
      <Icon name="plus" />
      Crea
    </button>
  );

/** Everything that the reader can start, on every screen. */
export function CreateMenu({
  profile,
  workspace,
  overview,
}: {
  profile: Profile;
  workspace: string;
  overview: Overview;
}) {
  const { modules } = overview;
  const today = localEventDay(new Date().toISOString(), profile.timezone);
  const kinds: [string, Area, string, string, boolean | undefined][] = [
    ["Attività", "tasks", "/attivita", "task-new:", modules.tasks],
    [
      "Appuntamento",
      "calendar",
      "/agenda",
      `appointment:${today}//`,
      modules.calendar,
    ],
    ["Nota", "documents", "/documenti", "note-new:", modules.notes],
    ["Spesa", "expenses", "/spese", "expense-new:/", modules.finance],
    [
      "Riunione",
      "meetings",
      "/riunioni",
      "new:/",
      modules.meetings && overview.canScheduleMeeting,
    ],
    [
      "Progetto",
      "projects",
      "/progetti",
      "project-new:",
      modules.projects && overview.canCreateProject,
    ],
    [
      "Articolo",
      "warehouse",
      "/magazzino",
      "article-new:",
      overview.warehouseLevel === "manage",
    ],
    ["File", "documents", "/documenti", "upload:", modules.storage],
    ["Messaggio", "messages", "/messaggi", "start:", modules.chat],
  ];
  return (
    <div id={menu} popover="auto" className="drawer right create-menu">
      <h2>Crea</h2>
      <nav className="create-kinds" aria-label="Che cosa creare">
        {kinds
          .filter(([, , , , available]) => available)
          .map(([label, area, path, sheet]) => (
            <ScreenLink
              key={label}
              href={path + "?" + new URLSearchParams({ w: workspace, sheet })}
              onClick={() => document.getElementById(menu)?.hidePopover()}
            >
              <AreaObject name={area} />
              {label}
            </ScreenLink>
          ))}
      </nav>
    </div>
  );
}
