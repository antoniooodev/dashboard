import type { WorkspaceModule } from "../../model";
import { msg, t } from "../../text";
import type { Emblem } from "../art";
import { FreshSignIn } from "../sheet";
import { useScreen } from "../workspace";

export const freshReason = msg(
  "To administer, you need a recent sign-in with two-step verification. Confirm, then continue.",
);
export const stateLabels = {
  active: msg("Active"),
  suspended: msg("Suspended"),
  revoked: msg("Revoked"),
};
export const moduleObjects: Record<WorkspaceModule, Emblem> = {
  calendar: "calendar",
  chat: "messages",
  finance: "expenses",
  meetings: "meetings",
  notes: "book",
  projects: "projects",
  storage: "documents",
  tasks: "tasks",
  warehouse: "warehouse",
};
export const nobody = msg("Someone no longer available");

/** Company resources that a departing member hands over. */
export interface HandoverCounts {
  projects: number;
  tasks: number;
  events: number;
  folders: number;
}
const resources = {
  projects: [msg("project"), msg("projects")],
  tasks: [msg("shared task"), msg("shared tasks")],
  events: [msg("event"), msg("events")],
  folders: [msg("folder"), msg("folders")],
} as const;
export const handoverList = (counts: HandoverCounts) =>
  (Object.keys(resources) as (keyof HandoverCounts)[])
    .filter((kind) => counts[kind] > 0)
    .map(
      (kind) => `${counts[kind]} ${t(resources[kind][+(counts[kind] !== 1)]!)}`,
    );

/** What a section shows instead of its list. */
export function SectionStatus({
  error,
  retry,
}: {
  error: number | undefined;
  retry: () => void;
}) {
  const { refresh } = useScreen();
  if (error === undefined)
    return (
      <p role="status" className="loading">
        {t("Loading…")}
      </p>
    );
  if (error === 428)
    return <FreshSignIn reason={t(freshReason)} confirmed={refresh} />;
  const denied = error === 403 || error === 404;
  return (
    <p className="problem" role="alert">
      {denied
        ? t("This part is no longer available with your delegations.")
        : t("Couldn’t load the data.")}{" "}
      {!denied && (
        <button type="button" className="link" onClick={retry}>
          {t("Try again")}
        </button>
      )}
    </p>
  );
}

/** Asks again inside the row, next to the effect on other people. */
export function Confirm({
  label,
  effect,
  action,
  cancelLabel = t("Cancel"),
  busy,
  confirm,
  cancel,
}: {
  label: string;
  effect: string;
  action: string;
  cancelLabel?: string;
  busy: boolean;
  confirm: () => void;
  cancel: () => void;
}) {
  return (
    <div role="group" aria-label={label} className="confirm">
      <p>{effect}</p>
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={confirm}
        >
          {action}
        </button>
        <button type="button" className="button" autoFocus onClick={cancel}>
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
