import { msg, t } from "../../text";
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
  workspace: [
    msg("Active::workspaces"),
    msg("Draft"),
    msg("Suspended::workspaces"),
    msg("Archived::many"),
  ],
  holding: [
    msg("Active::holdings"),
    msg("Draft"),
    msg("Suspended::holdings"),
    msg("Archived::holdings"),
  ],
};
const states: State[] = ["active", "draft", "suspended", "archived"];
const byState = (kind: Kind, counts: StateCounts) =>
  states.map(
    (state, index) => [t(plurals[kind][index]), counts[state]] as const,
  );
const byOutcome = ({ passed, failed, unreported }: Coverage) =>
  [
    [t("Succeeded"), passed],
    [t("Failed"), failed],
    [t("No news"), unreported],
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
      title={t("Platform health")}
      reading
      summary={
        data &&
        error !== 428 && (
          <span role="status">
            {t("Data from {moment}", { moment: moment(data.as_of) })}
          </span>
        )
      }
      actions={
        data &&
        error !== 428 && (
          <button type="button" className="button" onClick={refresh}>
            {t("Update")}
          </button>
        )
      }
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <>
          <Figures
            title={t("Backup")}
            note={t("Latest outcome of each active workspace.")}
            rows={byOutcome(data.recovery.backup)}
          />
          <Figures
            title={t("Restore checks")}
            note={t("Latest outcome of each active workspace.")}
            rows={byOutcome(data.recovery.restore_preflight)}
          />
          <Figures
            title={t("Workspace")}
            rows={byState("workspace", data.workspaces)}
          />
          <Figures
            title={t("Holding")}
            rows={byState("holding", data.holdings)}
          />
          <Figures
            title={t("Account")}
            rows={[
              [t("Enabled"), data.accounts.enabled],
              [t("Disabled"), data.accounts.disabled],
            ]}
          />
          <Figures
            title={t("Space for files")}
            rows={[
              [t("Used::space"), sizeLabel(data.storage.charged_bytes)],
              [t("Assigned::space"), sizeLabel(data.storage.quota_bytes)],
              [t("Workspaces with space"), data.storage.workspace_count],
            ]}
          />
          <Figures
            title={t("Refused invitations")}
            note={t("Opened from an address different from the invited one.")}
            rows={[
              [
                t("In the last 30 days"),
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
    t("Show more workspaces"),
  );
  return (
    <AreaSection
      object="umbrella"
      title={t("Backups and checks")}
      summary={t(
        "A copy is useful only if it can be restored: that’s why each check reopens it and examines it.",
      )}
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
                        ? backup.outcome === "passed"
                          ? t("Backup succeeded on {moment}", {
                              moment: moment(backup.occurred_at),
                            })
                          : t("Backup failed on {moment}", {
                              moment: moment(backup.occurred_at),
                            })
                        : t("No backup recorded")}
                    </span>
                    {backup?.outcome === "failed" &&
                      item.last_successful_backup_point_at && (
                        <span>
                          {t("Last good copy: {moment}", {
                            moment: moment(
                              item.last_successful_backup_point_at,
                            ),
                          })}
                        </span>
                      )}
                    <span data-bad={check?.outcome === "failed" || undefined}>
                      {check
                        ? (check.outcome === "passed"
                            ? t("Check passed on {moment}", {
                                moment: moment(check.occurred_at),
                              })
                            : t("Check failed on {moment}", {
                                moment: moment(check.occurred_at),
                              })) +
                          ", " +
                          (check.objects_checked
                            ? t("database and files")
                            : t("database only"))
                        : t("No restore check recorded")}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="button"
                    data-opens={"operations:" + item.id}
                    onClick={() => open("operations:" + item.id)}
                  >
                    {t("Requests")}
                    <span className="visually-hidden">
                      {" "}
                      {t("for {name}", { name: item.name })}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {pager}
        </>
      ) : (
        <p role="status">{t("No workspace is entrusted to you.")}</p>
      )}
    </AreaSection>
  );
}
