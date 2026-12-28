import {
  localEventDay,
  workspaceModuleLabels,
  type MembershipStatus,
  type WorkspaceModule,
} from "../../model";
import { numberFormat, t } from "../../text";
import { EmblemObject, type Emblem } from "../art";
import { usePages } from "../pages";
import { AreaSection } from "../places";
import { fullDayLabel, timeLabel } from "../week";
import { useScreen, useWorkspace } from "../workspace";
import {
  handoverList,
  nobody,
  SectionStatus,
  type HandoverCounts,
} from "./parts";

export interface Entry {
  at: string;
  object: Emblem;
  text: string;
  detail?: string;
}
interface EventPage<T> {
  events: T[];
  next: string | null;
}

/** Entries grouped by day, in the order received. */
export function RegisterDays({ entries }: { entries: Entry[] }) {
  const { zone } = useScreen();
  const days = new Map<string, Entry[]>();
  for (const entry of entries) {
    const day = localEventDay(entry.at, zone);
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  return [...days].map(([day, listed]) => (
    <section key={day}>
      <div className="list-head">
        <h2 className="register-day">{fullDayLabel(day)}</h2>
      </div>
      <ol className="register">
        {listed.map(({ at, object, text, detail }, index) => (
          <li key={at + index}>
            <EmblemObject name={object} />
            <div>
              <p>{text}</p>
              {detail && <p className="quiet">{detail}</p>}
            </div>
            <time dateTime={at}>{timeLabel(at, zone)}</time>
          </li>
        ))}
      </ol>
    </section>
  ));
}

/** One log with a choice of entries, newest first. */
function Register<T>({
  object,
  title,
  summary,
  path,
  filter,
  choices,
  value,
  change,
  describe,
}: {
  object: Emblem;
  title: string;
  summary: string;
  path: string;
  filter: string;
  choices: Record<string, string>;
  value: string;
  change: (value: string) => void;
  describe: (event: T) => Entry;
}) {
  const chosen = value in choices ? value : "all";
  const { data, items, pager, error, retry } = usePages<EventPage<T>, T>(
    `${path}?${filter}=${chosen}`,
    ({ events }) => events,
    "before",
    t("Show earlier entries"),
  );
  return (
    <AreaSection object={object} title={title} summary={summary}>
      <div className="filters">
        <select
          className="filter"
          aria-label={t("Kind of entry")}
          value={chosen}
          onChange={({ target }) =>
            change(target.value === "all" ? "" : target.value)
          }
        >
          {Object.entries(choices).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <>
          <RegisterDays entries={items.map(describe)} />
          {pager}
        </>
      ) : (
        <p role="status">{t("No entries of this kind.")}</p>
      )}
    </AreaSection>
  );
}

interface AccessEvent {
  member_name: string | null;
  actor_name: string | null;
  status: MembershipStatus;
  occurred_at: string;
  offboarding?: HandoverCounts;
}
const accessTexts = {
  active: "{who} restored the access of {whom}",
  suspended: "{who} suspended {whom}",
  revoked: "{who} revoked the access of {whom}",
} as const;
interface Choice {
  value: string;
  change: (value: string) => void;
}

export function AccessRegister(choice: Choice) {
  const { id } = useWorkspace();
  return (
    <Register<AccessEvent>
      object="key"
      title={t("Access log")}
      summary={t(
        "Suspensions, restorations and revocations, with who decided them",
      )}
      path={`workspaces/${id}/admin/audit`}
      filter="status"
      choices={{
        all: t("All entries"),
        suspended: t("Suspensions"),
        active: t("Restorations"),
        revoked: t("Revocations"),
      }}
      {...choice}
      describe={(event) => ({
        at: event.occurred_at,
        object: "profile",
        text: t(accessTexts[event.status], {
          who: event.actor_name ?? t(nobody),
          whom: event.member_name ?? t("someone no longer available"),
        }),
        detail:
          event.offboarding &&
          t("Handed over: {names}", {
            names: handoverList(event.offboarding).join(", ") || t("nothing"),
          }),
      })}
    />
  );
}

export type SettingsEvent = {
  actor_name: string | null;
  target_name: string | null;
  occurred_at: string;
} & (
  | { source: "module"; change: { module: WorkspaceModule; enabled: boolean } }
  | { source: "calendar_publisher"; change: { enabled: boolean } }
  | {
      source: "storage_quota";
      change: { previousQuotaBytes: string; quotaBytes: string };
    }
  | {
      source: "timezone";
      change: { previousTimezone: string; timezone: string };
    }
  | { source: "invitation_security"; change: { reason: string } }
  | {
      source: "team";
      change: {
        teamName: string;
        previousTeamName: string | null;
        created: boolean;
        memberCount: number;
        addedMemberCount: number | null;
        removedMemberCount: number | null;
        departmentChange?: { previousName: string | null; name: string | null };
      };
    }
);

const megabytes = (bytes: string) =>
  t("{size} MB", {
    size: numberFormat({ maximumFractionDigits: 1 }).format(
      Number(bytes) / 1048576,
    ),
  });
const settingObjects: Record<SettingsEvent["source"], Emblem> = {
  module: "administration",
  calendar_publisher: "calendar",
  storage_quota: "documents",
  timezone: "globe",
  invitation_security: "envelope",
  team: "rings",
};
const people = (count: number) =>
  count === 1 ? t("1 person") : t("{count} people", { count });

export function describeSetting(event: SettingsEvent): Omit<Entry, "object"> {
  const who = event.actor_name ?? t(nobody);
  const at = event.occurred_at;
  switch (event.source) {
    case "module":
      return {
        at,
        text: event.change.enabled
          ? t("{who} turned on {module}", {
              who,
              module: t(workspaceModuleLabels[event.change.module]),
            })
          : t("{who} turned off {module}", {
              who,
              module: t(workspaceModuleLabels[event.change.module]),
            }),
      };
    case "calendar_publisher": {
      const whom = event.target_name ?? t("someone no longer available");
      return {
        at,
        text: event.change.enabled
          ? t("{who} allowed {whom} to publish events for everyone", {
              who,
              whom,
            })
          : t(
              "{who} removed {whom}’s permission to publish events for everyone",
              { who, whom },
            ),
      };
    }
    case "storage_quota":
      return {
        at,
        text: t("{who} changed the space for files", { who }),
        detail: t("From {before} to {after}::size", {
          before: megabytes(event.change.previousQuotaBytes),
          after: megabytes(event.change.quotaBytes),
        }),
      };
    case "timezone":
      return {
        at,
        text: t("{who} changed the time zone", { who }),
        detail: t("From {before} to {timezone}", {
          before: event.change.previousTimezone,
          timezone: event.change.timezone,
        }),
      };
    case "invitation_security":
      return {
        at,
        text: t("An invitation was refused"),
        detail: t(
          "The person who opened it had a different address from the invited one.",
        ),
      };
    case "team": {
      const { change } = event;
      const renamed =
        change.previousTeamName && change.previousTeamName !== change.teamName;
      return {
        at,
        text: change.created
          ? t("{who} created the team {team}", { who, team: change.teamName })
          : t("{who} changed the team {team}", { who, team: change.teamName }),
        detail: [
          renamed &&
            t("It was called {name} before", {
              name: change.previousTeamName!,
            }),
          change.created && people(change.memberCount),
          !change.created &&
            change.addedMemberCount &&
            t("{people} added", { people: people(change.addedMemberCount) }),
          !change.created &&
            change.removedMemberCount &&
            t("{people} removed", {
              people: people(change.removedMemberCount),
            }),
          change.departmentChange &&
            t("Department: from {previous} to {name}", {
              previous: change.departmentChange.previousName ?? t("none"),
              name: change.departmentChange.name ?? t("none"),
            }),
        ]
          .filter(Boolean)
          .join(". "),
      };
    }
  }
}

export function SettingsRegister(choice: Choice) {
  const { id } = useWorkspace();
  return (
    <Register<SettingsEvent>
      object="administration"
      title={t("Settings log")}
      summary={t("Every change, with who made it")}
      path={`workspaces/${id}/admin/settings-audit`}
      filter="source"
      choices={{
        all: t("All entries"),
        module: t("Modules"),
        team: t("Team"),
        calendar_publisher: t("Events for everyone"),
        timezone: t("Time zone"),
        storage_quota: t("Space for files"),
        invitation_security: t("Invitation security"),
      }}
      {...choice}
      describe={(event) => ({
        object: settingObjects[event.source],
        ...describeSetting(event),
      })}
    />
  );
}
