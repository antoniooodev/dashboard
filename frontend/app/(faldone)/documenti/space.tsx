import { useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { Outdated, useDraft } from "../draft";
import { sizeLabel } from "../piattaforma/parts";
import { FreshSignIn, Problem, SheetStatus } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import type { Directory } from "./files";

interface Usage {
  used_bytes: string;
  quota_bytes: string;
  days: { day: string; used_bytes: string }[];
  categories: {
    category: keyof typeof categories;
    active_bytes: string;
    reserved_bytes: string;
    trash_bytes: string;
    used_bytes: string;
  }[];
}
interface Quota {
  quota_bytes: string;
  used_bytes: string;
  max_quota_bytes: string;
  revision: number;
}
const categories = {
  library: msg("Files in folders"),
  notes: msg("Attachments of notes"),
  tasks: msg("Attachments of tasks"),
  finance: msg("Expense receipts"),
};
const gigabyte = 1024 ** 3;

/** Space that files take, for the people who look after it. */
export function Space({ directory }: { directory: Directory }) {
  return (
    <>
      {directory.canViewUsage && <UsageReport />}
      {directory.canManageQuota && <QuotaLimit />}
    </>
  );
}

function UsageReport() {
  const { id, revision } = useWorkspace();
  const { data, error, retry } = useResource<Usage>(
    `workspaces/${id}/storage/usage`,
    revision,
  );
  if (!data) return <SheetStatus error={error} retry={retry} />;
  const used = BigInt(data.used_bytes);
  const quota = BigInt(data.quota_bytes);
  return (
    <>
      <section>
        <dl className="figures">
          <div>
            <dt>{t("Used::space")}</dt>
            <dd>{sizeLabel(data.used_bytes)}</dd>
          </div>
          <div>
            <dt>{t("Assigned::space")}</dt>
            <dd>{sizeLabel(data.quota_bytes)}</dd>
          </div>
        </dl>
        {used >= quota ? (
          <p className="problem">
            {t("There is no space left: no more files can be uploaded.")}
          </p>
        ) : (
          used * 5n >= quota * 4n && (
            <p className="problem">
              {t("More than 80% of the space is used.")}
            </p>
          )
        )}
      </section>
      <section>
        <h2>{t("What takes up space")}</h2>
        <ul className="settings-list">
          {data.categories.map((row) => (
            <li key={row.category}>
              <div>
                <strong>{t(categories[row.category])}</strong>
                <span>
                  {t("{size} in the trash", {
                    size: sizeLabel(row.trash_bytes),
                  })}
                  {row.reserved_bytes !== "0" &&
                    ", " +
                      t("{size} uploading", {
                        size: sizeLabel(row.reserved_bytes),
                      })}
                </span>
              </div>
              <span>{sizeLabel(row.used_bytes)}</span>
            </li>
          ))}
        </ul>
      </section>
      {data.days.length > 0 && (
        <section>
          <h2>{t("Last 30 days")}</h2>
          <p className="quiet">
            {t("Space used at the end of the days when it changed.")}
          </p>
          <ul className="settings-list">
            {data.days.map(({ day, used_bytes }) => (
              <li key={day}>
                <div>{fullDayLabel(day)}</div>
                <span>{sizeLabel(used_bytes)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function QuotaLimit() {
  const { id, revision, refresh } = useWorkspace();
  const path = `workspaces/${id}/storage/quota`;
  const { data, error, retry } = useResource<Quota>(path, revision);
  return (
    <section>
      <h2>{t("Workspace limit")}</h2>
      {error === 428 ? (
        <FreshSignIn
          reason={t(
            "To see and change the limit, you need a recent sign-in with two-step verification.",
          )}
          confirmed={refresh}
        />
      ) : data ? (
        <QuotaForm path={path} quota={data} />
      ) : (
        <SheetStatus error={error} retry={retry} />
      )}
    </section>
  );
}

function QuotaForm({ path, quota }: { path: string; quota: Quota }) {
  const { refresh } = useWorkspace();
  // The used space changes on its own and must not count as typed text.
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft({
    revision: quota.revision,
    quota_bytes: quota.quota_bytes,
  });
  // Text of the field while it does not match the stored amount.
  const [size, setSize] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const gigabytes =
    size ??
    String(Number((Number(draft.quota_bytes) / gigabyte).toPrecision(6)));
  async function save() {
    setDone(false);
    const saved = await run(
      () =>
        request<Quota>(path, {
          method: "PUT",
          body: JSON.stringify({
            quota_bytes: draft.quota_bytes,
            revision: base.revision,
          }),
        }),
      {
        409: msg("The limit has changed meanwhile. Check it and try again."),
        422: msg(
          "The limit must be between the space already used and the highest one allowed.",
        ),
      },
    );
    if (!saved) return;
    adopt({
      revision: saved.value.revision,
      quota_bytes: saved.value.quota_bytes,
    });
    setSize(null);
    setDone(true);
  }
  return (
    <form
      className="zone-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="quiet">
        {t("You can go up to {size}. {used} are already used.", {
          size: sizeLabel(quota.max_quota_bytes),
          used: sizeLabel(quota.used_bytes),
        })}
      </p>
      <label className="field">
        {t("Limit in GB")}
        <input
          className="input"
          type="number"
          required
          min={0.001}
          max={8_000_000_000}
          step="any"
          value={gigabytes}
          onChange={({ target }) => {
            setDone(false);
            setSize(target.value);
            const bytes = Math.round(Number(target.value) * gigabyte);
            if (bytes > 0)
              setDraft({ ...draft, quota_bytes: String(BigInt(bytes)) });
          }}
        />
      </label>
      {fresh && (
        <FreshSignIn
          reason={t(
            "To change the limit, you need a recent sign-in with two-step verification. Confirm, then save again.",
          )}
          confirmed={clear}
        />
      )}
      <Problem>{problem}</Problem>
      {outdated && (
        <Outdated
          adopt={() => {
            setSize(null);
            adopt();
          }}
        />
      )}
      {done && !dirty && <p role="status">{t("Limit saved.")}</p>}
      <div className="actions">
        <button className="button primary" disabled={busy || !dirty}>
          {t("Save the limit")}
        </button>
      </div>
    </form>
  );
}
