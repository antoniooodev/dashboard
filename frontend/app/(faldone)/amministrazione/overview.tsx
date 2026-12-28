import {
  localEventDay,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { t } from "../../text";
import { EmblemObject } from "../art";
import { Hub, HubCard, HubFigure, HubLinks } from "../hub";
import { Icon } from "../icons";
import { Face } from "../person";
import { ScreenHead } from "../screen-head";
import { nearDayLabel, sentence, timeLabel } from "../week";
import { useKept, useWorkspace } from "../workspace";
import type { MemberPage } from "./members";
import type { AdministrationSection } from "./page";
import { moduleObjects } from "./parts";
import { describeSetting, type SettingsEvent } from "./register";

const faces = 6;

/**
 * The workspace on one page. Every card needs its own delegation, and an answer
 * that the service refuses leaves its place empty: the section explains it.
 */
export function Overview({
  allowed,
  choose,
}: {
  allowed: ReadonlySet<AdministrationSection>;
  choose: (section: AdministrationSection) => void;
}) {
  const {
    id: workspace,
    profile,
    overview,
    revision,
    zone,
    today,
  } = useWorkspace();
  const read = (section: AdministrationSection, path: string) =>
    allowed.has(section) ? `workspaces/${workspace}/${path}` : null;
  const members = useKept<MemberPage>(
    read("people", "admin/members?status=active"),
    revision,
  ).data;
  const invitations = useKept<{ pending: number }>(
    read("invitations", "admin/invitations?status=all"),
    revision,
  ).data;
  const teams = useKept<{ teams: unknown[] }>(
    read("teams", "teams?includeDepartments=true"),
    revision,
  ).data;
  const modules = useKept<{
    modules: { module: WorkspaceModule; enabled: boolean }[];
  }>(read("modules", "admin/modules"), revision).data?.modules;
  const publishers = useKept<{ members: { enabled: boolean }[] }>(
    read("publishers", "admin/calendar-publishers"),
    revision,
  ).data;
  const timezone = useKept<{ timezone: string }>(
    read("timezone", "admin/timezone"),
    revision,
  ).data;
  const changes = useKept<{ events: SettingsEvent[] }>(
    read("settings-log", "admin/settings-audit?source=all"),
    revision,
  ).data;
  const some = (...sections: AdministrationSection[]) =>
    sections.some((section) => allowed.has(section));
  const link = (
    id: AdministrationSection,
    name: string,
    value?: React.ReactNode,
    look?: "ask",
  ) => allowed.has(id) && { id, name, value, look };
  const on = modules?.filter(({ enabled }) => enabled).length ?? 0;
  const blocked = overview.taskWorkflow?.blocked_transitions.length ?? 0;
  const publishing = publishers?.members.filter(({ enabled }) => enabled);
  return (
    <>
      <ScreenHead
        object="administration"
        title={t("Administration")}
        summary={profile.workspaces.find(({ id }) => id === workspace)?.name}
      >
        {allowed.has("invitations") && (
          <button
            type="button"
            className="button primary"
            onClick={() => choose("invitations")}
          >
            <Icon name="plus" size={18} />
            {t("Invite")}
          </button>
        )}
      </ScreenHead>
      <Hub>
        {some("people", "invitations", "teams") && (
          <HubCard title={t("People")} look="ink">
            {members && (
              <>
                <HubFigure value={members.counts.active}>
                  {t("with active access")}
                </HubFigure>
                <div className="team-faces" aria-hidden="true">
                  {members.members.slice(0, faces).map(({ id, name }) => (
                    <Face key={id} person={{ name }} workspace={workspace} />
                  ))}
                  {members.counts.active > faces && (
                    <span className="face">
                      +{members.counts.active - faces}
                    </span>
                  )}
                </div>
              </>
            )}
            <HubLinks
              choose={choose}
              links={[
                link("people", t("Everyone"), members?.counts.registered),
                link(
                  "invitations",
                  t("Invitations"),
                  invitations &&
                    (invitations.pending
                      ? t("{count} waiting", { count: invitations.pending })
                      : t("none waiting")),
                  invitations?.pending ? "ask" : undefined,
                ),
                link(
                  "teams",
                  t("Teams and departments"),
                  teams && teams.teams.length,
                ),
              ]}
            />
          </HubCard>
        )}
        {allowed.has("modules") && (
          <HubCard
            title={t("Modules")}
            wide
            action={
              <button
                type="button"
                className="button"
                onClick={() => choose("modules")}
              >
                {t("Manage")}
              </button>
            }
          >
            {modules && (
              <>
                <HubFigure value={on}>
                  {t("of {total} on", { total: modules.length })}
                </HubFigure>
                <ul className="hub-modules">
                  {modules.map(({ module, enabled }) => (
                    <li key={module} data-off={!enabled || undefined}>
                      <EmblemObject name={moduleObjects[module]} />
                      <span>
                        {t(workspaceModuleLabels[module])}
                        {!enabled && (
                          <span className="visually-hidden">
                            , {t("Off::module")}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </HubCard>
        )}
        {some("settings-log", "access-log") && (
          <HubCard
            title={allowed.has("settings-log") ? t("Latest changes") : t("Log")}
            wide
          >
            {changes && (
              <ul className="hub-latest">
                {changes.events.slice(0, 3).map((event) => {
                  const { at, text } = describeSetting(event);
                  const day = localEventDay(at, zone);
                  return (
                    <li key={at + text}>
                      <span>
                        <strong>{text}</strong>
                        <span>
                          {day === today
                            ? timeLabel(at, zone)
                            : sentence(nearDayLabel(day, today))}
                        </span>
                      </span>
                    </li>
                  );
                })}
                {!changes.events.length && (
                  <li className="quiet">{t("Nothing has changed yet.")}</li>
                )}
              </ul>
            )}
            <HubLinks
              choose={choose}
              links={[
                link("access-log", t("Access log")),
                link("settings-log", t("Settings log")),
              ]}
            />
          </HubCard>
        )}
        {some("publishers", "timezone", "workflow") && (
          <HubCard title={t("Rules for everyone")}>
            <HubLinks
              choose={choose}
              links={[
                link(
                  "timezone",
                  t("Time zone"),
                  timezone?.timezone.replaceAll("_", " "),
                ),
                link(
                  "publishers",
                  t("Events for everyone"),
                  publishing &&
                    (publishing.length === 1
                      ? t("1 person")
                      : t("{count} people", { count: publishing.length })),
                ),
                link(
                  "workflow",
                  t("Task steps"),
                  blocked
                    ? t("{count} blocked", { count: blocked })
                    : t("all free"),
                ),
              ]}
            />
          </HubCard>
        )}
      </Hub>
    </>
  );
}
