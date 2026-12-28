"use client";

import { useRouter } from "next/navigation";
import { msg, t } from "../../text";
import { sizeLabel } from "../documenti/files";
import {
  acceptTransfer,
  itemNames,
  stopTransfer,
  useTransfers,
  type Transfer,
} from "../documenti/transfers";
import { FileMark } from "../form-parts";
import { useMoment } from "../piattaforma/parts";
import { Face } from "../person";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";

/** What happened to a transfer, seen by the reader. */
function state({ own, status, person: { name } }: Transfer) {
  if (status === "accepted")
    return own ? t("{name} accepted", { name }) : t("You accepted it");
  if (status === "declined")
    return own ? t("{name} declined", { name }) : t("You declined it");
  if (status === "withdrawn") return t("You took it back");
  return own ? t("Waiting for {name}", { name }) : t("Waiting for you");
}

/** Accepts, declines or takes back a transfer, and opens where it arrived. */
export function TransferActions({ transfer }: { transfer: Transfer }) {
  const { id: workspace, refresh } = useWorkspace();
  const router = useRouter();
  const { run, busy, problem } = useAction(refresh);
  const { id, own, status, person, items, folder_id } = transfer;
  const gone = msg("It’s no longer waiting: they took it back.");
  const go = (folder: string) =>
    router.push(
      "/documenti?" +
        new URLSearchParams({
          w: workspace,
          // A single file lies on the desk itself.
          ...(items.length > 1 && { place: "folder:" + folder }),
        }),
    );
  return (
    <>
      <div className="actions">
        {status === "sent" && !own && (
          <>
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() =>
                void run(() => acceptTransfer(workspace, id, person.name), {
                  404: gone,
                  409: gone,
                })
              }
            >
              {t("Accept")}
              <span className="visually-hidden"> {itemNames(transfer)}</span>
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() =>
                void run(() => stopTransfer(workspace, id), { 404: gone })
              }
            >
              {t("Decline")}
              <span className="visually-hidden"> {itemNames(transfer)}</span>
            </button>
          </>
        )}
        {status === "sent" && own && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              void run(() => stopTransfer(workspace, id), {
                409: msg("Too late: they have already answered."),
              })
            }
          >
            {t("Take it back")}
            <span className="visually-hidden"> {itemNames(transfer)}</span>
          </button>
        )}
        {status === "accepted" && folder_id && (
          <button
            type="button"
            className="button"
            onClick={() => go(folder_id)}
          >
            {items.length > 1 ? t("Open the folder") : t("See it on the desk")}
          </button>
        )}
      </div>
      <Problem>{problem}</Problem>
    </>
  );
}

const Contents = ({ items }: Pick<Transfer, "items">) => (
  <ul className="parcel" aria-label={t("Files")}>
    {items.map(({ name, size }) => (
      <li key={name}>
        <FileMark name={name} />
        <div>
          <strong>{name}</strong>
          <span>{sizeLabel(size)}</span>
        </div>
      </li>
    ))}
  </ul>
);

/** One transfer, as the notice about it opens it. */
export function TransferSheet({ id }: { id: string }) {
  const { id: workspace, revision, open } = useWorkspace();
  const moment = useMoment();
  const { data, error, retry } = useTransfers(workspace, revision);
  const transfer = data?.items.find((item) => item.id === id);
  if (!transfer)
    return (
      <Sheet title={t("Files sent")} kind={t("Documents")} object="documents">
        <SheetStatus error={error ?? (data ? 404 : undefined)} retry={retry} />
      </Sheet>
    );
  const { own, person, message, items, sent_at } = transfer;
  return (
    <Sheet
      title={
        own
          ? t("Sent to {name}", { name: person.name })
          : t("{name} sent you files", { name: person.name })
      }
      kind={t("Documents")}
      object="documents"
    >
      <div className="parcel-sheet">
        <p className="parcel-state" role="status" data-status={transfer.status}>
          <strong>{state(transfer)}</strong>
          <span>{moment(sent_at)}</span>
        </p>
        {message && <blockquote className="parcel-words">{message}</blockquote>}
        <Contents items={items} />
        <TransferActions transfer={transfer} />
        <button
          type="button"
          className="link"
          onClick={() => open("transfers:")}
        >
          {t("Everything sent and received")}
        </button>
      </div>
    </Sheet>
  );
}

/** Everything that went out and came in, what waits first. */
export function TransfersSheet() {
  const { id: workspace, revision, open } = useWorkspace();
  const moment = useMoment();
  const { data, error, retry } = useTransfers(workspace, revision);
  const items = data?.items ?? [];
  const groups = [
    [
      t("For you to accept"),
      items.filter(({ own, status }) => !own && status === "sent"),
    ],
    [
      t("Waiting for an answer"),
      items.filter(({ own, status }) => own && status === "sent"),
    ],
    [t("Earlier"), items.filter(({ status }) => status !== "sent")],
  ] as const;
  return (
    <Sheet
      title={t("Sent and received")}
      kind={t("Documents")}
      object="documents"
    >
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : items.length ? (
        groups.map(
          ([title, group]) =>
            group.length > 0 && (
              <section key={title}>
                <h3>{title}</h3>
                <ul className="settings-list">
                  {group.map((transfer) => (
                    <li
                      key={transfer.id}
                      data-waiting={
                        (!transfer.own && transfer.status === "sent") ||
                        undefined
                      }
                    >
                      <Face person={transfer.person} workspace={workspace} />
                      <button
                        type="button"
                        className="settings-open"
                        data-opens={"transfer:" + transfer.id}
                        onClick={() => open("transfer:" + transfer.id)}
                      >
                        <strong>{itemNames(transfer)}</strong>
                        <span>
                          {transfer.status === "sent" && !transfer.own
                            ? transfer.person.name
                            : state(transfer)}{" "}
                          · {moment(transfer.answered_at ?? transfer.sent_at)}
                        </span>
                      </button>
                      {transfer.status === "sent" && !transfer.own && (
                        <TransferActions transfer={transfer} />
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ),
        )
      ) : (
        <p>
          {t(
            "Nothing yet. On the desk, open the menu of a file and choose “Send to…”.",
          )}
        </p>
      )}
    </Sheet>
  );
}
