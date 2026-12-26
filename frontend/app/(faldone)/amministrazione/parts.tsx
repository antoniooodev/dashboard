import type { WorkspaceModule } from "../../model";
import type { Emblem } from "../art";
import { FreshSignIn } from "../sheet";
import { useScreen } from "../workspace";

export const freshReason =
  "Per amministrare serve un accesso recente con doppia verifica. Conferma, poi continua.";
export const stateLabels = {
  active: "Attivo",
  suspended: "Sospeso",
  revoked: "Revocato",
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
export const nobody = "Una persona non più disponibile";

/** Company resources that a departing member hands over. */
export interface HandoverCounts {
  projects: number;
  tasks: number;
  events: number;
  folders: number;
}
const resources = {
  projects: ["progetto", "progetti"],
  tasks: ["attività condivisa", "attività condivise"],
  events: ["appuntamento", "appuntamenti"],
  folders: ["cartella", "cartelle"],
} as const;
export const handoverList = (counts: HandoverCounts) =>
  (Object.keys(resources) as (keyof HandoverCounts)[])
    .filter((kind) => counts[kind] > 0)
    .map((kind) => `${counts[kind]} ${resources[kind][+(counts[kind] !== 1)]}`);

/** What a section shows instead of its list. */
export function SectionStatus({
  error,
  retry,
}: {
  error: number | undefined;
  retry: () => void;
}) {
  const { refresh } = useScreen();
  if (error === undefined) return <p role="status">Carico…</p>;
  if (error === 428)
    return <FreshSignIn reason={freshReason} confirmed={refresh} />;
  const denied = error === 403 || error === 404;
  return (
    <p className="problem" role="alert">
      {denied
        ? "Questa parte non è più disponibile con le tue deleghe."
        : "Non riesco a caricare i dati."}{" "}
      {!denied && (
        <button type="button" className="link" onClick={retry}>
          Riprova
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
  cancelLabel = "Annulla",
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
