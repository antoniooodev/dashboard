import { lowered, msg, t } from "../../text";
import { nobody, SectionStatus } from "../amministrazione/parts";
import { RegisterDays, type Entry } from "../amministrazione/register";
import { AreaSection } from "../places";
import { EmblemObject, type Emblem } from "../art";
import { usePages } from "../pages";
import { useScreen } from "../workspace";
import { delegationKinds, type DelegationKind } from "./delegations";
import {
  kindLabels,
  listPaths,
  stateLabels,
  type Kind,
  type State,
} from "./parts";
import { SubjectSheet } from "./subject-sheet";

interface Page<T> {
  items: T[];
  next: string | null;
}
interface GovernanceEvent {
  occurred_at: string;
  kind: string;
  actor_id: string | null;
  account_id: string | null;
  scope_id: string | null;
  actor_name: string | null;
  account_name: string | null;
  scope_name: string | null;
  delegation_kind: DelegationKind | null;
  offboarding_member_id?: string;
  offboarding_member_name?: string | null;
  previous_role: "admin" | "user" | null;
  next_role: "admin" | "user" | null;
  previous_state: State | null;
  next_state: State | null;
}

/** A name may be missing when its account or place is gone. */
const called = (name: string | null | undefined, id?: string | null) =>
  name ??
  (id ? t("an entry no longer available ({id})", { id }) : lowered(t(nobody)));

function governanceObject({ kind }: GovernanceEvent): Emblem {
  if (/^(bootstrap|offer|accept|cancel|recover)/.test(kind)) return "crown";
  if (kind.includes("delegation")) return "flag";
  if (kind === "workspace_role_changed") return "profile";
  if (kind === "workspace_defaults_changed") return "gear";
  return kind.startsWith("workspace") ? "platform" : "building";
}
function describeGovernance(event: GovernanceEvent): Entry {
  const who =
    event.actor_name ?? t(event.actor_id ? nobody : msg("The system"));
  const whom = called(event.account_name, event.account_id);
  const where = called(event.scope_name, event.scope_id);
  const entry = (text: string, detail?: string) => ({
    at: event.occurred_at,
    object: governanceObject(event),
    text,
    detail,
  });
  const delegation =
    event.delegation_kind &&
    t(delegationKinds[event.delegation_kind].name) +
      (event.scope_id ? `: ${where}` : "");
  switch (event.kind) {
    case "bootstrap":
      return entry(t("{whom} owns the platform", { whom }));
    case "offer":
      return entry(
        t("{who} proposed that {whom} become the owner", { who, whom }),
      );
    case "accept":
      return entry(t("{who} became the platform owner", { who }));
    case "cancel":
      return entry(t("{who} withdrew the succession proposal", { who }));
    case "recovery_requested":
      return entry(t("Recovery of the owner’s access was requested"));
    case "recovered":
      return entry(t("The owner’s access was recovered"));
    case "delegation_granted":
      return entry(
        t("{who} assigned or renewed a delegation to {whom}", { who, whom }),
        delegation ?? undefined,
      );
    case "delegation_revoked":
      return entry(
        t("{who} revoked a delegation of {whom}", { who, whom }),
        delegation ?? undefined,
      );
    case "offboarding_delegation_granted":
    case "offboarding_delegation_revoked":
      return entry(
        event.kind.endsWith("granted")
          ? t("{who} entrusted {whom} with the handover of {member}", {
              who,
              whom,
              member: called(
                event.offboarding_member_name,
                event.offboarding_member_id,
              ),
            })
          : t("{who} removed from {whom} the handover of {member}", {
              who,
              whom,
              member: called(
                event.offboarding_member_name,
                event.offboarding_member_id,
              ),
            }),
        event.scope_id ? where : undefined,
      );
    case "workspace_role_changed":
      return entry(
        event.next_role === "admin"
          ? t("{who} made {whom} an Admin", { who, whom })
          : t("{who} removed {whom} as Admin", { who, whom }),
        where,
      );
    case "workspace_defaults_changed":
      return entry(
        t("{who} changed the starting values of workspaces", { who }),
      );
    case "workspace_lifecycle":
    case "holding_lifecycle": {
      const kind = event.kind.startsWith("workspace") ? "workspace" : "holding";
      const { previous_state: before, next_state: after } = event;
      return entry(
        !before
          ? t("{who} created {where}", { who, where })
          : before === after
            ? t("{who} changed the name of {where}", { who, where })
            : t("{who} changed the state of {where}", { who, where }),
        before && after && before !== after
          ? t("From {before} to {after}", {
              before: lowered(t(stateLabels[kind][before])),
              after: lowered(t(stateLabels[kind][after])),
            })
          : undefined,
      );
    }
    case "holding_attached":
      return entry(t("{who} linked {where} to a holding", { who, where }));
    case "holding_detached":
      return entry(t("{who} made {where} independent", { who, where }));
    case "holding_changed":
      return entry(t("{who} moved {where} to another holding", { who, where }));
    default:
      return entry(t("{who} made a change", { who }));
  }
}

export function GovernanceLog() {
  const { data, items, pager, error, retry } = usePages<
    Page<GovernanceEvent>,
    GovernanceEvent
  >(
    "platform/governance/audit",
    (page) => page.items,
    "after",
    t("Show earlier entries"),
  );
  return (
    <AreaSection
      object="book"
      title={t("Platform log")}
      reading
      summary={t("Who decided what, and when")}
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <>
          <RegisterDays entries={items.map(describeGovernance)} />
          {pager}
        </>
      ) : (
        <p role="status">{t("No entries.")}</p>
      )}
    </AreaSection>
  );
}

interface LogScope {
  id: string;
  kind: Kind;
  name: string;
}
/** Readers of one register see only the places entrusted to them. */
export function ScopedLogs() {
  const { open } = useScreen();
  const { data, items, pager, error, retry } = usePages<
    Page<LogScope>,
    LogScope
  >("platform/audit", (page) => page.items, "after", t("Show more logs"));
  return (
    <AreaSection
      object="book"
      title={t("Logs entrusted to you")}
      summary={t("Decisions on the workspaces and holdings you follow")}
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <>
          <ul className="settings-list">
            {items.map(({ id, kind, name }) => {
              const sheet = `log:${kind}:${id}`;
              return (
                <li key={sheet}>
                  <EmblemObject name={kindObjects[kind]} />
                  <button
                    type="button"
                    className="settings-open"
                    data-opens={sheet}
                    onClick={() => open(sheet)}
                  >
                    <strong>{name}</strong>
                    <span>{t(kindLabels[kind])}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {pager}
        </>
      ) : (
        <p role="status">{t("No log is entrusted to you.")}</p>
      )}
    </AreaSection>
  );
}

type ScopedEvent = { actor_id: string; occurred_at: string } & (
  | {
      kind: "lifecycle";
      name: string;
      state: State;
      previous_name: string | null;
      previous_state: State | null;
    }
  | { kind: "association"; action: "attached" | "moved" | "detached" }
);
const kindObjects: Record<Kind, Emblem> = {
  workspace: "platform",
  holding: "building",
};
const moves = {
  attached: msg("Linked to a holding"),
  moved: msg("Moved to another holding"),
  detached: msg("Made independent"),
};
const describeScoped =
  (kind: Kind) =>
  (event: ScopedEvent): Entry => {
    const lines = [];
    let text: string;
    if (event.kind === "association") text = t(moves[event.action]);
    else {
      const { state, previous_state: before, name, previous_name } = event;
      const labels = stateLabels[kind];
      text = !before
        ? t("Creation of {name}", { name })
        : before === state
          ? t("New name: {name}", { name })
          : t("State: from {before} to {after}", {
              before: lowered(t(labels[before])),
              after: lowered(t(labels[state])),
            });
      if (previous_name && previous_name !== name)
        lines.push(t("It was called {name} before", { name: previous_name }));
    }
    // This register identifies people only by the code of their account.
    lines.push(t("Done by the account {id}", { id: event.actor_id }));
    return {
      at: event.occurred_at,
      object: event.kind === "association" ? "rings" : kindObjects[kind],
      text,
      detail: lines.join(". "),
    };
  };

export function LogSheet({ kind, id }: { kind: Kind; id: string }) {
  const resource = usePages<Page<ScopedEvent>, ScopedEvent>(
    `${listPaths[kind]}/${id}/audit`,
    (page) => page.items,
    "after",
    t("Show earlier entries"),
  );
  const { items, pager } = resource;
  const latest = items.find((event) => event.kind === "lifecycle");
  return (
    <SubjectSheet
      title={t("Log")}
      object="book"
      kind={kind}
      workspace={id}
      name={latest?.name}
      resource={resource}
    >
      {() =>
        items.length ? (
          <>
            <RegisterDays entries={items.map(describeScoped(kind))} />
            {pager}
          </>
        ) : (
          <p>{t("No entries.")}</p>
        )
      }
    </SubjectSheet>
  );
}
