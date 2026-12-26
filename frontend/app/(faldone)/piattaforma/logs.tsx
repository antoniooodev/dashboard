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
  name ?? (id ? `una voce non più disponibile (${id})` : nobody.toLowerCase());

function governanceObject({ kind }: GovernanceEvent): Emblem {
  if (/^(bootstrap|offer|accept|cancel|recover)/.test(kind)) return "crown";
  if (kind.includes("delegation")) return "flag";
  if (kind === "workspace_role_changed") return "profile";
  if (kind === "workspace_defaults_changed") return "gear";
  return kind.startsWith("workspace") ? "platform" : "building";
}
function describeGovernance(event: GovernanceEvent): Entry {
  const who = event.actor_name ?? (event.actor_id ? nobody : "Il sistema");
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
    delegationKinds[event.delegation_kind].name +
      (event.scope_id ? `: ${where}` : "");
  switch (event.kind) {
    case "bootstrap":
      return entry(`${whom} è titolare della piattaforma`);
    case "offer":
      return entry(`${who} ha proposto a ${whom} di diventare titolare`);
    case "accept":
      return entry(`${who} è diventato titolare della piattaforma`);
    case "cancel":
      return entry(`${who} ha ritirato la proposta di successione`);
    case "recovery_requested":
      return entry("È stato chiesto il recupero dell’accesso del titolare");
    case "recovered":
      return entry("L’accesso del titolare è stato recuperato");
    case "delegation_granted":
      return entry(
        `${who} ha assegnato o rinnovato una delega a ${whom}`,
        delegation ?? undefined,
      );
    case "delegation_revoked":
      return entry(
        `${who} ha revocato una delega a ${whom}`,
        delegation ?? undefined,
      );
    case "offboarding_delegation_granted":
    case "offboarding_delegation_revoked":
      return entry(
        `${who} ha ${event.kind.endsWith("granted") ? "affidato" : "tolto"} a ${whom} le consegne di ${called(event.offboarding_member_name, event.offboarding_member_id)}`,
        event.scope_id ? where : undefined,
      );
    case "workspace_role_changed":
      return entry(
        `${who} ha ${event.next_role === "admin" ? "reso Admin" : "tolto da Admin"} ${whom}`,
        where,
      );
    case "workspace_defaults_changed":
      return entry(`${who} ha cambiato i valori iniziali dei workspace`);
    case "workspace_lifecycle":
    case "holding_lifecycle": {
      const kind = event.kind.startsWith("workspace") ? "workspace" : "holding";
      const { previous_state: before, next_state: after } = event;
      return entry(
        !before
          ? `${who} ha creato ${where}`
          : before === after
            ? `${who} ha cambiato il nome di ${where}`
            : `${who} ha cambiato lo stato di ${where}`,
        before && after && before !== after
          ? `Da ${stateLabels[kind][before].toLowerCase()} a ${stateLabels[kind][after].toLowerCase()}`
          : undefined,
      );
    }
    case "holding_attached":
      return entry(`${who} ha collegato ${where} a una holding`);
    case "holding_detached":
      return entry(`${who} ha reso indipendente ${where}`);
    case "holding_changed":
      return entry(`${who} ha spostato ${where} in un’altra holding`);
    default:
      return entry(`${who} ha fatto una modifica`);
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
    "Mostra le voci precedenti",
  );
  return (
    <AreaSection
      object="book"
      title="Registro della piattaforma"
      reading
      summary="Chi ha deciso che cosa, e quando"
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <>
          <RegisterDays entries={items.map(describeGovernance)} />
          {pager}
        </>
      ) : (
        <p role="status">Nessuna voce.</p>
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
  >("platform/audit", (page) => page.items, "after", "Mostra altri registri");
  return (
    <AreaSection
      object="book"
      title="Registri affidati a te"
      summary="Le decisioni sui workspace e sulle holding che segui"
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
                    <span>{kindLabels[kind]}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {pager}
        </>
      ) : (
        <p role="status">Nessun registro è affidato a te.</p>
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
  attached: "Collegato a una holding",
  moved: "Spostato in un’altra holding",
  detached: "Reso indipendente",
};
const describeScoped =
  (kind: Kind) =>
  (event: ScopedEvent): Entry => {
    const lines = [];
    let text: string;
    if (event.kind === "association") text = moves[event.action];
    else {
      const { state, previous_state: before, name, previous_name } = event;
      const labels = stateLabels[kind];
      text = !before
        ? `Creazione di ${name}`
        : before === state
          ? `Nuovo nome: ${name}`
          : `Stato: da ${labels[before].toLowerCase()} a ${labels[state].toLowerCase()}`;
      if (previous_name && previous_name !== name)
        lines.push(`Prima si chiamava ${previous_name}`);
    }
    // This register identifies people only by the code of their account.
    lines.push("Fatto dall’account " + event.actor_id);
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
    "Mostra le voci precedenti",
  );
  const { items, pager } = resource;
  const latest = items.find((event) => event.kind === "lifecycle");
  return (
    <SubjectSheet
      title="Registro"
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
          <p>Nessuna voce.</p>
        )
      }
    </SubjectSheet>
  );
}
