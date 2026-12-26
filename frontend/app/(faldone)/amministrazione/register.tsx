import {
  localEventDay,
  workspaceModuleLabels,
  type MembershipStatus,
  type WorkspaceModule,
} from "../../model";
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
    "Mostra le voci precedenti",
  );
  return (
    <AreaSection object={object} title={title} summary={summary}>
      <div className="filters">
        <select
          className="filter"
          aria-label="Tipo di voce"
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
        <p role="status">Nessuna voce di questo tipo.</p>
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
const accessVerbs = {
  active: "ha riattivato",
  suspended: "ha sospeso",
  revoked: "ha revocato l’accesso di",
};
interface Choice {
  value: string;
  change: (value: string) => void;
}

export function AccessRegister(choice: Choice) {
  const { id } = useWorkspace();
  return (
    <Register<AccessEvent>
      object="key"
      title="Registro degli accessi"
      summary="Sospensioni, riattivazioni e revoche, con chi le ha decise"
      path={`workspaces/${id}/admin/audit`}
      filter="status"
      choices={{
        all: "Tutte le voci",
        suspended: "Sospensioni",
        active: "Riattivazioni",
        revoked: "Revoche",
      }}
      {...choice}
      describe={(event) => ({
        at: event.occurred_at,
        object: "profile",
        text: `${event.actor_name ?? nobody} ${accessVerbs[event.status]} ${event.member_name ?? "una persona non più disponibile"}`,
        detail:
          event.offboarding &&
          "Consegne passate: " +
            (handoverList(event.offboarding).join(", ") || "nessuna"),
      })}
    />
  );
}

type SettingsEvent = {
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
const size = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });
const megabytes = (bytes: string) =>
  size.format(Number(bytes) / 1048576) + " MB";
const settingObjects: Record<SettingsEvent["source"], Emblem> = {
  module: "administration",
  calendar_publisher: "calendar",
  storage_quota: "documents",
  timezone: "globe",
  invitation_security: "envelope",
  team: "rings",
};
const people = (count: number) =>
  count + (count === 1 ? " persona" : " persone");

function describeSetting(event: SettingsEvent): Omit<Entry, "object"> {
  const who = event.actor_name ?? nobody;
  const at = event.occurred_at;
  switch (event.source) {
    case "module":
      return {
        at,
        text: `${who} ha ${event.change.enabled ? "attivato" : "disattivato"} ${workspaceModuleLabels[event.change.module]}`,
      };
    case "calendar_publisher": {
      const whom = event.target_name ?? "una persona non più disponibile";
      return {
        at,
        text: event.change.enabled
          ? `${who} ha permesso a ${whom} di pubblicare eventi per tutti`
          : `${who} ha tolto a ${whom} il permesso di pubblicare eventi per tutti`,
      };
    }
    case "storage_quota":
      return {
        at,
        text: `${who} ha cambiato lo spazio per i file`,
        detail: `Da ${megabytes(event.change.previousQuotaBytes)} a ${megabytes(event.change.quotaBytes)}`,
      };
    case "timezone":
      return {
        at,
        text: `${who} ha cambiato il fuso orario`,
        detail: `Da ${event.change.previousTimezone} a ${event.change.timezone}`,
      };
    case "invitation_security":
      return {
        at,
        text: "Un invito è stato rifiutato",
        detail:
          "Chi l’ha aperto aveva un indirizzo diverso da quello invitato.",
      };
    case "team": {
      const { change } = event;
      const renamed =
        change.previousTeamName && change.previousTeamName !== change.teamName;
      return {
        at,
        text: `${who} ha ${change.created ? "creato" : "cambiato"} il team ${change.teamName}`,
        detail: [
          renamed && `Prima si chiamava ${change.previousTeamName}`,
          change.created && people(change.memberCount),
          !change.created &&
            change.addedMemberCount &&
            `${people(change.addedMemberCount)} in più`,
          !change.created &&
            change.removedMemberCount &&
            `${people(change.removedMemberCount)} in meno`,
          change.departmentChange &&
            `Reparto: da ${change.departmentChange.previousName ?? "nessuno"} a ${change.departmentChange.name ?? "nessuno"}`,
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
      title="Registro delle impostazioni"
      summary="Ogni modifica, con chi l’ha fatta"
      path={`workspaces/${id}/admin/settings-audit`}
      filter="source"
      choices={{
        all: "Tutte le voci",
        module: "Moduli",
        team: "Team",
        calendar_publisher: "Eventi per tutti",
        timezone: "Fuso orario",
        storage_quota: "Spazio per i file",
        invitation_security: "Sicurezza degli inviti",
      }}
      {...choice}
      describe={(event) => ({
        object: settingObjects[event.source],
        ...describeSetting(event),
      })}
    />
  );
}
