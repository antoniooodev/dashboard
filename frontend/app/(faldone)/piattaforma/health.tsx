import { SectionStatus } from "../amministrazione/parts";
import { AreaSection } from "../places";
import { usePages } from "../pages";
import { initials } from "../rail";
import { useResource, useScreen } from "../workspace";
import {
  countLabel,
  sizeLabel,
  useMoment,
  type Kind,
  type State,
} from "./parts";

type StateCounts = Record<State, string>;
interface Coverage {
  passed: string;
  failed: string;
  unreported: string;
}
interface Snapshot {
  as_of: string;
  workspaces: StateCounts;
  holdings: StateCounts;
  accounts: { enabled: string; disabled: string };
  storage: {
    workspace_count: string;
    quota_bytes: string;
    charged_bytes: string;
  };
  security: { invitation_mismatches_30d: string };
  recovery: { backup: Coverage; restore_preflight: Coverage };
}

const plurals = {
  workspace: ["Attivi", "In bozza", "Sospesi", "Archiviati"],
  holding: ["Attive", "In bozza", "Sospese", "Archiviate"],
};
const states: State[] = ["active", "draft", "suspended", "archived"];
const byState = (kind: Kind, counts: StateCounts) =>
  states.map((state, index) => [plurals[kind][index], counts[state]] as const);
const byOutcome = ({ passed, failed, unreported }: Coverage) =>
  [
    ["Riusciti", passed],
    ["Non riusciti", failed],
    ["Senza notizie", unreported],
  ] as const;

function Figures({
  title,
  note,
  rows,
}: {
  title: string;
  note?: string;
  rows: readonly (readonly [string, string])[];
}) {
  return (
    <section>
      <div className="list-head">
        <h2>{title}</h2>
      </div>
      {note && <p className="quiet">{note}</p>}
      <dl className="figures">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{/^\d+$/.test(value) ? countLabel(value) : value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function Health() {
  const { revision, refresh } = useScreen();
  const { data, error, retry } = useResource<Snapshot>(
    "platform/overview",
    revision,
  );
  const moment = useMoment();
  return (
    <AreaSection
      object="heart"
      title="Salute della piattaforma"
      reading
      summary={
        data &&
        error !== 428 && (
          <span role="status">Dati del {moment(data.as_of)}</span>
        )
      }
      actions={
        data &&
        error !== 428 && (
          <button type="button" className="button" onClick={refresh}>
            Aggiorna
          </button>
        )
      }
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <>
          <Figures
            title="Backup"
            note="Ultimo esito di ogni workspace attivo."
            rows={byOutcome(data.recovery.backup)}
          />
          <Figures
            title="Verifiche di ripristino"
            note="Ultimo esito di ogni workspace attivo."
            rows={byOutcome(data.recovery.restore_preflight)}
          />
          <Figures
            title="Workspace"
            rows={byState("workspace", data.workspaces)}
          />
          <Figures title="Holding" rows={byState("holding", data.holdings)} />
          <Figures
            title="Account"
            rows={[
              ["Abilitati", data.accounts.enabled],
              ["Disabilitati", data.accounts.disabled],
            ]}
          />
          <Figures
            title="Spazio per i file"
            rows={[
              ["Occupato", sizeLabel(data.storage.charged_bytes)],
              ["Assegnato", sizeLabel(data.storage.quota_bytes)],
              ["Workspace con uno spazio", data.storage.workspace_count],
            ]}
          />
          <Figures
            title="Inviti rifiutati"
            note="Aperti da un indirizzo diverso da quello invitato."
            rows={[
              [
                "Negli ultimi 30 giorni",
                data.security.invitation_mismatches_30d,
              ],
            ]}
          />
        </>
      )}
    </AreaSection>
  );
}

interface Report {
  outcome: "passed" | "failed";
  occurred_at: string;
  backup_point_at: string | null;
}
interface Recovery {
  id: string;
  name: string;
  backup: Report | null;
  restore_preflight: (Report & { objects_checked: boolean }) | null;
  last_successful_backup_point_at: string | null;
}

export function Backups() {
  const { open } = useScreen();
  const moment = useMoment();
  const { data, items, pager, error, retry } = usePages<
    { items: Recovery[]; next: string | null },
    Recovery
  >(
    "platform/recovery",
    (page) => page.items,
    "after",
    "Mostra altri workspace",
  );
  return (
    <AreaSection
      object="umbrella"
      title="Backup e verifiche"
      summary="Una copia serve solo se si riesce a ripristinarla: per questo ogni verifica la riapre e la controlla."
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <>
          <ul className="settings-list">
            {items.map((item) => {
              const { backup, restore_preflight: check } = item;
              return (
                <li key={item.id}>
                  <span className="monogram" aria-hidden="true">
                    {initials(item.name)}
                  </span>
                  <div>
                    <strong>{item.name}</strong>
                    <span data-bad={backup?.outcome === "failed" || undefined}>
                      {backup
                        ? `Backup ${backup.outcome === "passed" ? "riuscito" : "non riuscito"} il ${moment(backup.occurred_at)}`
                        : "Nessun backup registrato"}
                    </span>
                    {backup?.outcome === "failed" &&
                      item.last_successful_backup_point_at && (
                        <span>
                          Ultima copia buona:{" "}
                          {moment(item.last_successful_backup_point_at)}
                        </span>
                      )}
                    <span data-bad={check?.outcome === "failed" || undefined}>
                      {check
                        ? `Verifica ${check.outcome === "passed" ? "superata" : "non superata"} il ${moment(check.occurred_at)}, ${check.objects_checked ? "database e file" : "solo database"}`
                        : "Nessuna verifica di ripristino registrata"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="button"
                    data-opens={"operations:" + item.id}
                    onClick={() => open("operations:" + item.id)}
                  >
                    Richieste
                    <span className="visually-hidden"> per {item.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {pager}
        </>
      ) : (
        <p role="status">Nessun workspace è affidato a te.</p>
      )}
    </AreaSection>
  );
}
