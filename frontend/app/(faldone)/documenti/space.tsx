import { useState } from "react";
import { request } from "../../model";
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
  library: "File nelle cartelle",
  notes: "Allegati delle note",
  tasks: "Allegati delle attività",
  finance: "Ricevute delle spese",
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
            <dt>Occupato</dt>
            <dd>{sizeLabel(data.used_bytes)}</dd>
          </div>
          <div>
            <dt>Assegnato</dt>
            <dd>{sizeLabel(data.quota_bytes)}</dd>
          </div>
        </dl>
        {used >= quota ? (
          <p className="problem">
            Lo spazio è finito: non si possono caricare altri file.
          </p>
        ) : (
          used * 5n >= quota * 4n && (
            <p className="problem">È occupato più dell’80% dello spazio.</p>
          )
        )}
      </section>
      <section>
        <h2>Che cosa occupa spazio</h2>
        <ul className="settings-list">
          {data.categories.map((row) => (
            <li key={row.category}>
              <div>
                <strong>{categories[row.category]}</strong>
                <span>
                  {sizeLabel(row.trash_bytes)} nel cestino
                  {row.reserved_bytes !== "0" &&
                    `, ${sizeLabel(row.reserved_bytes)} in caricamento`}
                </span>
              </div>
              <span>{sizeLabel(row.used_bytes)}</span>
            </li>
          ))}
        </ul>
      </section>
      {data.days.length > 0 && (
        <section>
          <h2>Ultimi 30 giorni</h2>
          <p className="quiet">
            Spazio occupato alla fine dei giorni in cui è cambiato.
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
      <h2>Limite del workspace</h2>
      {error === 428 ? (
        <FreshSignIn
          reason="Per vedere e cambiare il limite serve un accesso recente con doppia verifica."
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
        409: "Il limite è cambiato nel frattempo. Controlla e riprova.",
        422: `Il limite deve stare tra lo spazio già occupato e ${sizeLabel(quota.max_quota_bytes)}.`,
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
        Puoi arrivare a {sizeLabel(quota.max_quota_bytes)}. Sono già occupati{" "}
        {sizeLabel(quota.used_bytes)}.
      </p>
      <label className="field">
        Limite in GB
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
          reason="Per cambiare il limite serve un accesso recente con doppia verifica. Conferma, poi salva di nuovo."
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
      {done && !dirty && <p role="status">Limite salvato.</p>}
      <div className="actions">
        <button className="button primary" disabled={busy || !dirty}>
          Salva il limite
        </button>
      </div>
    </form>
  );
}
