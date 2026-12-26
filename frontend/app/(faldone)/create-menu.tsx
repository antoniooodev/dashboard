import { localEventDay, type Overview, type Profile } from "../model";
import { t } from "../text";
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
      aria-label={t("Create")}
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
      {t("Create")}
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
    [t("Tasks"), "tasks", "/attivita", "task-new:", modules.tasks],
    [
      t("Event"),
      "calendar",
      "/agenda",
      `appointment:${today}//`,
      modules.calendar,
    ],
    [t("Note"), "documents", "/documenti", "note-new:", modules.notes],
    [t("Expense"), "expenses", "/spese", "expense-new:/", modules.finance],
    [
      t("Meeting"),
      "meetings",
      "/riunioni",
      "new:/",
      modules.meetings && overview.canScheduleMeeting,
    ],
    [
      t("Project"),
      "projects",
      "/progetti",
      "project-new:",
      modules.projects && overview.canCreateProject,
    ],
    [
      t("Item"),
      "warehouse",
      "/magazzino",
      "article-new:",
      overview.warehouseLevel === "manage",
    ],
    [t("Files"), "documents", "/documenti", "upload:", modules.storage],
    [t("Message"), "messages", "/messaggi", "start:", modules.chat],
  ];
  return (
    <div id={menu} popover="auto" className="drawer right create-menu">
      <h2>{t("Create")}</h2>
      <nav className="create-kinds" aria-label={t("What to create")}>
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
