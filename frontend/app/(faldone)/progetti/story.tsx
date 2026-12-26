import { useEffect, useState } from "react";
import {
  localEventDay,
  request,
  statusLabels,
  type TaskStatus,
} from "../../model";
import { AreaObject, type Area } from "../art";
import { fileSheet } from "../documenti/files";
import { meetingScreen, ScreenLink } from "../screen-link";
import { formatAmount } from "../spese/model";
import { addDays, fullDayLabel, sentence, timeLabel } from "../week";
import { useResource, useWorkspace } from "../workspace";

interface Detail {
  from?: TaskStatus;
  to?: TaskStatus;
  assignee?: string | null;
  excerpt?: string;
  day?: string;
  version?: number;
  status?: string;
  amount?: string;
  currency?: string;
  decided?: boolean;
  actions?: number;
}
interface Entry {
  id: string;
  kind: string;
  at: string;
  actor: string | null;
  resource: {
    kind: "task" | "note" | "event" | "file" | "message" | "claim" | "meeting";
    id: string;
    title?: string;
    seq?: number;
    downloadPath?: string;
  };
  detail: Detail;
}
interface Page {
  items: Entry[];
  next: string | null;
}

const areas: Record<Entry["resource"]["kind"], [string, Area]> = {
  task: ["Attività", "tasks"],
  note: ["Note", "documents"],
  event: ["Agenda", "calendar"],
  file: ["File", "documents"],
  message: ["Messaggi", "messages"],
  claim: ["Spese", "expenses"],
  meeting: ["Riunioni", "meetings"],
};

function claimSentence(who: string, { status, amount, currency }: Detail) {
  const money = formatAmount(amount!, currency!);
  if (status === "submitted") return `${who} ha chiesto ${money}`;
  if (status === "advanced")
    return `${who} ha approvato ${money}. Ora decide un’altra persona`;
  if (status === "approved") return `${who} ha approvato ${money}`;
  if (status === "rejected") return `${who} ha rifiutato ${money}`;
  if (status === "cancelled") return `${who} ha annullato la richiesta`;
  return `${who} ha registrato il rimborso di ${money}`;
}

function describe({ kind, actor, detail }: Entry) {
  const who = actor ?? "Qualcuno";
  switch (kind) {
    case "task_created":
      return `${who} ha aggiunto l’attività`;
    case "task_status":
      return detail.to === "done"
        ? `${who} ha completato l’attività`
        : `${who} ha cambiato lo stato in “${statusLabels[detail.to!]}”`;
    case "task_assignment":
      if (!detail.assignee) return `${who} ha tolto l’assegnazione`;
      return detail.assignee === actor
        ? `${who} ha preso l’attività`
        : `${who} ha affidato l’attività a ${detail.assignee}`;
    case "task_comment":
      return `${who}: “${detail.excerpt}”`;
    case "note_updated":
      return "Ultima modifica alla nota";
    case "event_created":
      return `${who} ha aggiunto l’appuntamento`;
    case "event_updated":
      return `${who} ha modificato l’appuntamento. Ora è ${fullDayLabel(detail.day!)}`;
    case "event_cancelled":
      return `${who} ha annullato l’appuntamento`;
    case "file_added":
      return `${who} ha caricato il file`;
    case "file_version":
      return `${who} ha caricato la versione ${detail.version}`;
    case "claim":
      return claimSentence(who, detail);
    case "meeting_minutes": {
      const actions =
        detail.actions === 1
          ? "una cosa da fare"
          : detail.actions
            ? `${detail.actions} cose da fare`
            : "";
      return (
        "Verbale salvato" +
        (detail.decided || actions
          ? " con " +
            [detail.decided && "decisioni", actions].filter(Boolean).join(" e ")
          : "")
      );
    }
    default:
      return "Modifica";
  }
}

/** Messages in a row become one line, so that a chat cannot hide the rest. */
function groupEntries(items: Entry[], zone: string) {
  const days: { day: string; rows: Entry[][] }[] = [];
  for (const entry of items) {
    const day = localEventDay(entry.at, zone);
    let group = days.at(-1);
    if (group?.day !== day) days.push((group = { day, rows: [] }));
    const previous = group.rows.at(-1);
    if (entry.kind === "message" && previous?.[0].kind === "message")
      previous.push(entry);
    else group.rows.push([entry]);
  }
  return days;
}

/** A partial row may continue on the next page, so its count is a minimum. */
function Row({ entries, partial }: { entries: Entry[]; partial: boolean }) {
  const { id: workspace, zone, open } = useWorkspace();
  const [entry] = entries;
  const { resource } = entry;
  const people = [...new Set(entries.map(({ actor }) => actor))].join(", ");
  const text = (
    <>
      <AreaObject name={areas[resource.kind][1]} />
      <span className="visually-hidden">{areas[resource.kind][0]}: </span>
      <span className="story-text">
        <strong>
          {entry.kind !== "message"
            ? resource.title
            : entries.length > 1
              ? `${entries.length}${partial ? " o più" : ""} messaggi di ${people}`
              : people}
        </strong>
        <span>
          {entry.kind === "message" ? entry.detail.excerpt : describe(entry)}
        </span>
      </span>{" "}
      <time dateTime={entry.at}>{timeLabel(entry.at, zone)}</time>
    </>
  );
  const file = fileSheet(resource.downloadPath);
  if (resource.kind === "file" && !file)
    return (
      <a
        className="story-row"
        href={resource.downloadPath}
        download={resource.title}
      >
        {text}
      </a>
    );
  if (resource.kind === "message" || resource.kind === "meeting")
    return (
      <ScreenLink
        className="story-row"
        href={
          resource.kind === "meeting"
            ? meetingScreen(workspace, { meeting: resource.id })
            : // A group opens at its first message.
              "/messaggi?" +
              new URLSearchParams({
                w: workspace,
                thread: resource.id,
                message: String(entries.at(-1)!.resource.seq),
              })
        }
      >
        {text}
      </ScreenLink>
    );
  const sheet =
    file ||
    `${resource.kind}:${resource.id}` +
      (entry.kind === "task_comment" ? "/comments" : "");
  return (
    <button
      type="button"
      className="story-row"
      data-opens={sheet}
      onClick={() => open(sheet)}
    >
      {text}
    </button>
  );
}

/** Everything that happened in the project, newest first. */
export function Story({ base }: { base: string }) {
  const { revision, zone, today } = useWorkspace();
  const first = useResource<Page>(base + "/timeline", revision);
  const [{ items, next }, setList] = useState<Page>({ items: [], next: null });
  const [state, setState] = useState<"" | "busy" | "failed">("");

  useEffect(() => {
    const page = first.data;
    if (!page) return;
    setList((known) => {
      // Earlier pages stay only when the new first page still reaches them.
      const last = page.items.at(-1);
      const at = known.items.findIndex(({ id }) => id === last?.id);
      return at < 0
        ? page
        : {
            items: [...page.items, ...known.items.slice(at + 1)],
            next: known.next,
          };
    });
  }, [first.data]);

  async function more() {
    if (!next || state === "busy") return;
    setState("busy");
    try {
      const page = await request<Page>(
        `${base}/timeline?before=${encodeURIComponent(next)}`,
      );
      setList((known) => {
        // A refresh meanwhile may have started the list again.
        if (known.next !== next) return known;
        const ids = new Set(known.items.map(({ id }) => id));
        return {
          items: [
            ...known.items,
            ...page.items.filter(({ id }) => !ids.has(id)),
          ],
          next: page.next,
        };
      });
      setState("");
    } catch {
      setState("failed");
    }
  }

  if (!first.data)
    return first.error === undefined ? (
      <p role="status">Carico la storia del progetto…</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a caricare la storia del progetto.{" "}
        <button type="button" className="link" onClick={first.retry}>
          Riprova
        </button>
      </p>
    );
  if (!first.data.items.length)
    return <p className="quiet">Qui non è ancora successo niente.</p>;
  return (
    <div className="story">
      {groupEntries(items, zone).map(({ day, rows }) => (
        <section key={day}>
          <header className="list-head">
            <h2>
              {day === today
                ? "Oggi"
                : day === addDays(today, -1)
                  ? "Ieri"
                  : sentence(fullDayLabel(day)) +
                    (day.slice(0, 4) === today.slice(0, 4)
                      ? ""
                      : " " + day.slice(0, 4))}
            </h2>
          </header>
          <ul>
            {rows.map((entries) => (
              <li key={entries[0].id}>
                <Row
                  entries={entries}
                  partial={next !== null && entries.at(-1) === items.at(-1)}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {next && (
        <button
          type="button"
          className="button"
          disabled={state === "busy"}
          onClick={() => void more()}
        >
          {state === "busy" ? "Carico…" : "Mostra prima"}
        </button>
      )}
      {state === "failed" && (
        <p className="problem" role="alert">
          Non riesco a caricare il resto. Riprova.
        </p>
      )}
    </div>
  );
}
