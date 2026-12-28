import { languages } from "../../languages";
import { localEventDay } from "../../model";
import { t } from "../../text";
import { EmblemObject } from "../art";
import { Hub, HubCard, HubFigure, HubLinks } from "../hub";
import {
  noticeKinds,
  noticeTitle,
  sourceLabels,
  sourceObjects,
  type NoticePage,
} from "../notices";
import { Face } from "../person";
import { ScreenHead } from "../screen-head";
import { ScreenLink } from "../screen-link";
import { nearDayLabel, timeLabel } from "../week";
import { useKept, useScreen } from "../workspace";
import type { OwnCard } from "./card";
import type { ProfileSection } from "./page";
import { ThemeChoices } from "./personal";
import type { Delivery } from "./preferences";
import type { Security } from "./security";

/** The account on one page: who you are, what reaches you and who can enter. */
export function Overview({
  workspace,
  choose,
}: {
  workspace?: string;
  choose: (section: ProfileSection) => void;
}) {
  const { profile, zone, today, revision } = useScreen();
  const card = useKept<OwnCard>("me/card", revision).data;
  const bell = useKept<{ unread: number }>(
    workspace ? "me/notifications/bell?workspace=" + workspace : null,
    revision,
  ).data;
  const latest = useKept<NoticePage>(
    workspace
      ? `me/notifications?workspace=${workspace}&status=all`
      : "me/notifications/security?status=all",
    revision,
  ).data;
  const delivery = useKept<Delivery>(
    workspace ? "me/notifications/delivery?workspace=" + workspace : null,
    revision,
  ).data;
  const security = useKept<Security>("me/security", revision).data;
  const place = profile.workspaces.find(({ id }) => id === workspace)?.name;
  const topics = [
    profile.calendar_notices,
    profile.task_assignment_notices,
    profile.task_deadline_notices,
    profile.finance_notices,
    profile.event_reminders,
  ];
  const on = topics.filter(Boolean).length;
  return (
    <>
      <ScreenHead
        object="profile"
        title={t("Your account")}
        summary={t("Who you are, what reaches you and who can enter")}
      />
      <Hub>
        <HubCard title={t("You")} look="ink">
          <div className="hub-person">
            <Face
              person={{
                id: profile.account_id,
                name: profile.name,
                photo: card?.photo ?? undefined,
              }}
              workspace={workspace ?? ""}
            />
            <strong>{profile.name}</strong>
            <span>
              {[card?.title, place].filter(Boolean).join(", ") ||
                t("Guest account")}
            </span>
          </div>
          <HubLinks
            choose={choose}
            links={[
              {
                id: "personal",
                name: t("Personal data"),
                value: `${languages[profile.language]}, ${zone.replaceAll("_", " ")}`,
              },
              workspace !== undefined && {
                id: "card",
                name: t("Your profile"),
                value: card?.photo === null ? t("Without a photo") : undefined,
              },
            ]}
          />
        </HubCard>
        <HubCard title={t("Alerts")} wide>
          <div className="hub-split">
            {bell && (
              <HubFigure
                value={bell.unread}
                look={bell.unread ? "red" : undefined}
              >
                {bell.unread === 1 ? t("alert to read") : t("alerts to read")}
              </HubFigure>
            )}
            <ul className="hub-latest">
              {latest?.items.slice(0, 3).map((notice) => {
                const at = notice.occurred_at;
                const day = at && localEventDay(at, zone);
                return (
                  <li key={notice.source + notice.id}>
                    <EmblemObject name={sourceObjects[notice.source]} />
                    <span>
                      <strong>{noticeTitle(notice)}</strong>
                      <span>
                        {t(
                          noticeKinds[notice.kind] ??
                            sourceLabels[notice.source],
                        )}
                        {day &&
                          `, ${
                            day === today
                              ? timeLabel(at, zone)
                              : nearDayLabel(day, today)
                          }`}
                      </span>
                    </span>
                  </li>
                );
              })}
              {latest?.items.length === 0 && (
                <li className="quiet">{t("No alerts received.")}</li>
              )}
            </ul>
          </div>
          <HubLinks
            choose={choose}
            links={[
              { id: "inbox", name: t("Received") },
              {
                id: "notices",
                name: t("What to receive"),
                value: t("{count} of {total} on", {
                  count: on,
                  total: topics.length,
                }),
              },
              workspace !== undefined && {
                id: "delivery",
                name: t("Email and browser"),
                value:
                  delivery &&
                  (delivery.push_enabled || delivery.email_mode !== "off"
                    ? t("On::delivery")
                    : t("Only here")),
              },
            ]}
          />
        </HubCard>
        <HubCard title={t("Security")} wide>
          {security && (
            <HubFigure value={security.sessions.length}>
              {security.sessions.length === 1
                ? t("device signed in")
                : t("devices signed in")}
            </HubFigure>
          )}
          <HubLinks
            choose={choose}
            links={[
              { id: "access", name: t("Sign-in") },
              { id: "devices", name: t("Devices") },
              { id: "activity", name: t("Account activity") },
            ]}
          />
        </HubCard>
        <HubCard title={t("Look")}>
          <p className="quiet">
            {t("It applies to this browser, right away.")}
          </p>
          <ThemeChoices />
          {profile.has_guest_projects && (
            <ScreenLink className="link" href="/accessi-ospite">
              {t("Open the projects where you’re a guest")}
            </ScreenLink>
          )}
        </HubCard>
      </Hub>
    </>
  );
}
