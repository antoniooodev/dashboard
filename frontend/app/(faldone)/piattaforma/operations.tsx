import { useState } from "react";
import { request } from "../../model";
import { type Message, msg, t } from "../../text";
import { Confirm } from "../amministrazione/parts";
import { useReceipt, useResource, useScreen } from "../workspace";
import { useChange, useMoment, usePlace, type State } from "./parts";
import { SubjectSheet } from "./subject-sheet";

export type OperationKind = "export" | "restore" | "decommission";
const kinds: Record<
  OperationKind,
  {
    name: Message;
    ask: Message;
    effect: Message;
    states: State[];
    needs: Message;
  }
> = {
  export: {
    name: msg("Export::operation"),
    ask: msg("Request the export"),
    effect: msg(
      "Prepares a file with the shared content of the workspace. Private content stays out.",
    ),
    states: ["active", "suspended", "archived"],
    needs: msg("Activate the workspace first."),
  },
  restore: {
    name: msg("Restore::operation"),
    ask: msg("Request the restore"),
    effect: msg(
      "Takes the data back to a copy that has already passed the check.",
    ),
    states: ["suspended", "archived"],
    needs: msg("Suspend the workspace first."),
  },
  decommission: {
    name: msg("Retirement"),
    ask: msg("Request the retirement"),
    effect: msg(
      "Archives the workspace: no one can enter any more. The data stays and the workspace can be activated again.",
    ),
    states: ["suspended"],
    needs: msg("Suspend the workspace first."),
  },
};
const outcomes = {
  requested: msg("waiting for a signature"),
  approved: msg("approved, waiting to be carried out"),
  rejected: msg("refused"),
  completed: msg("completed::request"),
  failed: msg("failed"),
};

interface Operation {
  operation_id: string;
  kind: OperationKind;
  state: keyof typeof outcomes;
  occurred_at: string;
}
interface Operations {
  items: Operation[];
  can_request: boolean;
  restore_evidence?: { id: string; occurred_at: string } | null;
}

export function OperationsSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/operations`;
  const resource = useResource<Operations>(path, revision);
  const moment = useMoment();
  return (
    <SubjectSheet
      title={t("Export, restore or retire")}
      object="box"
      workspace={workspace}
      resource={resource}
    >
      {(data) => (
        <>
          {data.can_request && (
            <Request path={path} workspace={workspace} data={data} />
          )}
          <section>
            <h3>{t("Requests")}</h3>
            {data.items.length ? (
              <ul className="settings-list">
                {data.items.map((item) => (
                  <li key={item.operation_id}>
                    <div>
                      <strong>{t(kinds[item.kind].name)}</strong>
                      <span>
                        {moment(item.occurred_at)}: {t(outcomes[item.state])}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t("No requests so far.")}</p>
            )}
          </section>
        </>
      )}
    </SubjectSheet>
  );
}

function Request({
  path,
  workspace,
  data,
}: {
  path: string;
  workspace: string;
  data: Operations;
}) {
  const { place } = usePlace("workspace", workspace);
  const moment = useMoment();
  const receipt = useReceipt();
  const change = useChange({
    409: msg(
      "There is already a request in progress for this workspace. Wait until it closes or 24 hours pass.",
    ),
    422: msg(
      "The state of the workspace has changed, or the restore check is no longer valid.",
    ),
  });
  const [kind, setKind] = useState<OperationKind>("export");
  const { effect, states, needs, ask } = kinds[kind];
  const evidence = data.restore_evidence;
  const pending = data.items.some(
    ({ state, occurred_at }) =>
      state === "requested" && Date.now() - Date.parse(occurred_at) < 86400000,
  );
  const blocked = pending
    ? t(
        "A request is already waiting for a signature. You can make another one when it closes or after 24 hours.",
      )
    : place && !states.includes(place.state)
      ? t(needs)
      : kind === "restore" && !evidence
        ? t("It needs a complete restore check, passed in the last 24 hours.")
        : "";
  async function send() {
    const body = JSON.stringify({
      kind,
      evidence_id: kind === "restore" ? evidence?.id : null,
    });
    // The key names the request, so a repeated answer adds no second one.
    await change.save(
      () =>
        request(`${path}/${receipt(body)["Idempotency-Key"]}`, {
          method: "POST",
          body,
        }),
      t("Request sent. Now another person has to sign it."),
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="choices" role="group" aria-label={t("Operation")}>
        {(Object.keys(kinds) as OperationKind[]).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === kind}
            onClick={() => {
              change.clear();
              setKind(option);
            }}
          >
            {t(kinds[option].name)}
          </button>
        ))}
      </div>
      <p>{t(effect)}</p>
      {kind === "restore" && evidence && (
        <p>
          {t("Check passed on {moment}.", {
            moment: moment(evidence.occurred_at),
          })}
        </p>
      )}
      <p className="quiet">
        {t(
          "Another person approves it within 24 hours. Then the people who run the service carry it out.",
        )}
      </p>
      {blocked && <p>{blocked}</p>}
      {change.feedback}
      <div className="actions">
        <button
          className="button primary"
          disabled={change.busy || !place || Boolean(blocked)}
        >
          {t(ask)}
        </button>
      </div>
    </form>
  );
}

export interface AwaitingOperation {
  workspace_id: string;
  workspace_name: string;
  operation_id: string;
  kind: OperationKind;
  occurred_at: string;
  requested_by_name: string;
}
const verbs = {
  export: msg("Export::question"),
  restore: msg("Restore::question"),
  decommission: msg("Retire"),
};

/** Yellow, because the reader has a decision to make. */
export function Signatures({
  items,
  offer,
}: {
  items: AwaitingOperation[];
  /** Opens the proposal to take over the platform, when there is one. */
  offer?: () => void;
}) {
  const [done, setDone] = useState("");
  const count = items.length + (offer ? 1 : 0);
  if (!count && !done) return null;
  return (
    <aside className="signatures" aria-label={t("Waiting for your signature")}>
      <div className="signature-card">
        <div className="signature-head">
          <h2>
            {count ? t("Your signature is needed") : t("Everything signed")}
          </h2>
          <span className="signature-count" aria-hidden="true">
            {count}
          </span>
        </div>
        <div role="status">{done && <p>{done}</p>}</div>
        <ul>
          {offer && (
            <li>
              <p>
                <strong>{t("Become the platform owner")}</strong>
              </p>
              <p>{t("You’ve been proposed as the new owner.")}</p>
              <div className="actions">
                <button type="button" className="button" onClick={offer}>
                  {t("Look and decide")}
                </button>
              </div>
            </li>
          )}
          {items.map((item) => (
            <Signature key={item.operation_id} item={item} done={setDone} />
          ))}
        </ul>
        {items.length > 0 && (
          <p className="signatures-note">
            {t(
              "Each signature needs a recent sign-in with two-step verification and stays in the log.",
            )}
          </p>
        )}
      </div>
    </aside>
  );
}

function Signature({
  item,
  done,
}: {
  item: AwaitingOperation;
  done: (message: string) => void;
}) {
  const moment = useMoment();
  const change = useChange({
    409: msg(
      "The request can no longer be signed: it has expired, it has already been decided or the workspace has changed.",
    ),
  });
  const [approved, setApproved] = useState<boolean | null>(null);
  const title = `${t(verbs[item.kind])} ${item.workspace_name}`;
  async function decide(value: boolean) {
    done("");
    const saved = await change.save(
      () =>
        request(
          `platform/workspaces/${item.workspace_id}/operations/${item.operation_id}/review`,
          { method: "POST", body: JSON.stringify({ approved: value }) },
        ),
      "",
    );
    if (saved)
      done(`${title}: ${value ? t("you approved") : t("you refused")}.`);
  }
  return (
    <li>
      <p>
        <strong>{title}</strong>
      </p>
      <p>
        {t("Requested by {name}, {moment}.", {
          name: item.requested_by_name,
          moment: moment(item.occurred_at),
        })}
      </p>
      {change.feedback}
      {approved === null ? (
        <div className="actions">
          <button
            type="button"
            className="button primary"
            onClick={() => setApproved(true)}
          >
            {t("Approve")}
            <span className="visually-hidden"> {title}</span>
          </button>
          <button
            type="button"
            className="button"
            onClick={() => setApproved(false)}
          >
            {t("Refuse")}
            <span className="visually-hidden"> {title}</span>
          </button>
        </div>
      ) : (
        <Confirm
          label={`${approved ? t("Approve") : t("Refuse")} ${title}?`}
          effect={
            approved
              ? t(kinds[item.kind].effect)
              : t("The request closes. To try again, a new one is needed.")
          }
          action={approved ? t("Sign and approve") : t("Sign and refuse")}
          busy={change.busy}
          confirm={() => void decide(approved)}
          cancel={() => {
            change.clear();
            setApproved(null);
          }}
        />
      )}
    </li>
  );
}
