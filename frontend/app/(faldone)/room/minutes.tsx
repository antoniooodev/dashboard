"use client";

import { useRef, useState } from "react";
import { ApiError, request } from "../../model";
import { t } from "../../text";
import { IconButton } from "../form-parts";
import { Problem } from "../sheet";
import { addDays, isDay } from "../week";
import { useAction, useResource } from "../workspace";

interface Action {
  id: string;
  title: string;
  task_id: string | null;
  converted: boolean;
}
interface Minutes {
  revision: number;
  summary: string;
  decisions: string;
  note_id: string | null;
  can_edit: boolean;
  actions: Action[];
}
type Entry = "action" | "decision";
const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** Shows one point per line, without the marks people type. */
export function Agenda({ text }: { text: string }) {
  const points = lines(text);
  return (
    points.length > 0 && (
      <section>
        <h3>{t("Agenda")}</h3>
        <ol className="points numbered">
          {points.map((point, index) => (
            <li key={index}>{point.replace(/^(?:[-*•]|\d+[.)])\s+/, "")}</li>
          ))}
        </ol>
      </section>
    )
  );
}

/**
 * Applies one change to the latest minutes. Entries are independent, so a
 * concurrent save is read again once instead of failing.
 */
async function amend(
  path: string,
  change: (minutes: Minutes) => Partial<Minutes> | null,
) {
  for (let attempt = 0; ; attempt++) {
    const minutes = await request<Minutes>(path);
    const changed = change(minutes);
    if (!changed) return;
    const { revision, summary, decisions, note_id } = {
      ...minutes,
      ...changed,
    };
    try {
      await request(path, {
        method: "PUT",
        body: JSON.stringify({ revision, summary, decisions, note_id }),
      });
      return;
    } catch (error) {
      const conflict = error instanceof ApiError && error.status === 409;
      if (!conflict || attempt > 0) throw error;
    }
  }
}

/** Adds one line to the minutes. The same ID never adds an action twice. */
export async function addToMinutes(
  meeting: string,
  entry: Entry,
  text: string,
  id: string,
) {
  const path = meeting + "/minutes";
  if (entry === "decision")
    return amend(path, ({ decisions }) =>
      lines(decisions).includes(text)
        ? null
        : { decisions: [...lines(decisions), text].join("\n") },
    );
  // The first action needs minutes to belong to.
  await amend(path, ({ revision }) => (revision === 0 ? {} : null));
  await request(`${path}/actions/${id}`, {
    method: "PUT",
    body: JSON.stringify({ title: text }),
  });
}

export function MinutesPanel({
  workspace,
  meeting,
  agenda,
  project,
  tasks,
  today,
  revision,
  open,
}: {
  workspace: string;
  meeting: string;
  agenda: string;
  project: string | null;
  tasks: boolean;
  today: string;
  revision: number;
  /** Shows a task or a note. */
  open: (sheet: string) => void;
}) {
  const base = "workspaces/" + workspace;
  const path = `${base}/meetings/${meeting}`;
  const { data, error, retry } = useResource<Minutes>(
    path + "/minutes",
    revision,
  );
  const { run, busy, problem } = useAction(retry);
  const [entry, setEntry] = useState<Entry>("action");
  const [text, setText] = useState("");
  const [summary, setSummary] = useState<string | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const pending = useRef({ text: "", id: "" });
  const notes = useResource<{ items: { id: string; title: string }[] }>(
    query?.trim()
      ? `${base}/search?` +
          new URLSearchParams({ q: query.trim(), type: "notes" })
      : null,
    0,
  );

  if (!data)
    return (
      <p role="status">
        {error === undefined
          ? t("Loading…")
          : t("The minutes aren’t available with your permissions.")}
      </p>
    );
  const editable = data.can_edit;
  const decisions = lines(data.decisions);

  async function add() {
    const value = text.trim();
    if (pending.current.text !== value)
      pending.current = { text: value, id: crypto.randomUUID() };
    const saved = await run(() =>
      addToMinutes(path, entry, value, pending.current.id),
    );
    if (saved) setText("");
  }
  async function saveSummary() {
    const original = data!.summary;
    const saved = await run(() =>
      amend(path + "/minutes", (current) => {
        if (current.summary !== original) throw new ApiError(409);
        return { summary: summary!.trim() };
      }),
    );
    if (saved) setSummary(null);
  }
  const link = (note_id: string | null) =>
    run(() => amend(path + "/minutes", () => ({ note_id }))).then((saved) => {
      if (saved) setQuery(null);
    });

  return (
    <div className="minutes">
      <div className="minutes-body">
        <Agenda text={agenda} />
        <section>
          <h3>{t("To do")}</h3>
          {data.actions.length === 0 && (
            <p className="quiet">{t("Nothing to do yet.")}</p>
          )}
          <ul className="todo">
            {data.actions.map((action) => (
              <ActionRow
                key={action.id}
                action={action}
                convertible={editable && tasks && project !== null}
                today={today}
                open={open}
                convert={(due) =>
                  run(() =>
                    request<{ id: string }>(base + "/tasks", {
                      method: "POST",
                      // One action becomes at most one task.
                      headers: { "Idempotency-Key": action.id },
                      body: JSON.stringify({
                        title: action.title,
                        project_id: project,
                        due,
                        priority: "Media",
                        meeting_action: {
                          meeting_id: meeting,
                          item_id: action.id,
                        },
                      }),
                    }),
                  )
                }
                busy={busy}
              />
            ))}
          </ul>
        </section>
        <section>
          <h3>{t("Decisions")}</h3>
          {decisions.length === 0 && (
            <p className="quiet">{t("No decisions yet.")}</p>
          )}
          <ul className="points">
            {decisions.map((decision, index) => (
              <li key={index}>
                <span>{decision}</span>
                {editable && (
                  <IconButton
                    icon="close"
                    label={t("Remove the decision {decision}", { decision })}
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        amend(path + "/minutes", (current) => ({
                          decisions: lines(current.decisions)
                            .filter((line) => line !== decision)
                            .join("\n"),
                        })),
                      )
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
        {(editable || data.summary) && (
          <section>
            <h3>{t("Summary")}</h3>
            {editable ? (
              <>
                <textarea
                  className="input"
                  aria-label={t("Summary")}
                  rows={3}
                  maxLength={12000}
                  value={summary ?? data.summary}
                  onChange={(event) => setSummary(event.target.value)}
                />
                {summary !== null && summary !== data.summary && (
                  <div className="actions">
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy}
                      onClick={() => void saveSummary()}
                    >
                      {t("Save summary")}
                    </button>
                    <button
                      type="button"
                      className="button"
                      onClick={() => setSummary(null)}
                    >
                      {t("Cancel")}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p className="prose">{data.summary}</p>
            )}
          </section>
        )}
        {(editable || data.note_id) && (
          <section>
            <h3>{t("Linked note")}</h3>
            <div className="actions">
              {data.note_id && (
                <button
                  type="button"
                  className="button"
                  data-opens={"note:" + data.note_id}
                  onClick={() => open("note:" + data.note_id)}
                >
                  {t("Open the note")}
                </button>
              )}
              {editable && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  aria-expanded={data.note_id ? undefined : query !== null}
                  onClick={() =>
                    data.note_id
                      ? void link(null)
                      : setQuery(query === null ? "" : null)
                  }
                >
                  {data.note_id ? t("Disconnect") : t("Link a note")}
                </button>
              )}
            </div>
            {query !== null && !data.note_id && (
              <>
                <input
                  autoFocus
                  className="input"
                  type="search"
                  aria-label={t("Search for a note")}
                  placeholder={t("Search for a note")}
                  maxLength={160}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <ul className="choice-list">
                  {notes.data?.items.map((note) => (
                    <li key={note.id}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void link(note.id)}
                      >
                        {note.title}
                      </button>
                    </li>
                  ))}
                </ul>
                {notes.data?.items.length === 0 && (
                  <p className="quiet">{t("No notes found.")}</p>
                )}
              </>
            )}
          </section>
        )}
        {!editable && !data.revision && (
          <p className="quiet">{t("The organizer writes the minutes.")}</p>
        )}
        <Problem>{problem}</Problem>
      </div>
      {editable && (
        <form
          className="minutes-add"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <div className="choices track" role="group" aria-label={t("Type")}>
            {(
              [
                ["action", t("To do")],
                ["decision", t("Decision")],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={entry === value}
                onClick={() => setEntry(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="quick-line">
            <input
              aria-label={t("Write in the minutes")}
              placeholder={
                entry === "action"
                  ? t("What needs doing?")
                  : t("What did you decide?")
              }
              maxLength={160}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <IconButton
              icon="plus"
              label={t("Add")}
              type="submit"
              disabled={busy || !text.trim()}
            />
          </div>
        </form>
      )}
    </div>
  );
}

function ActionRow({
  action,
  convertible,
  today,
  busy,
  convert,
  open,
}: {
  action: Action;
  convertible: boolean;
  today: string;
  busy: boolean;
  convert: (due: string) => Promise<unknown>;
  open: (sheet: string) => void;
}) {
  const [due, setDue] = useState<string | null>(null);
  const task = action.task_id;
  return (
    <li data-done={action.converted || undefined}>
      <strong>{action.title}</strong>
      {action.converted ? (
        task ? (
          <button
            type="button"
            className="link"
            data-opens={"task:" + task}
            onClick={() => open("task:" + task)}
          >
            {t("Open the task")}
          </button>
        ) : (
          <span>{t("Task created")}</span>
        )
      ) : (
        convertible &&
        (due === null ? (
          <button
            type="button"
            className="button"
            aria-label={t("Create task: {title}", { title: action.title })}
            onClick={() => setDue(addDays(today, 1))}
          >
            {t("Create task")}
          </button>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void convert(due);
            }}
          >
            <label className="field">
              {t("By::due")}
              <input
                autoFocus
                className="input"
                type="date"
                required
                value={due}
                onChange={(event) => setDue(event.target.value)}
              />
            </label>
            <div className="actions">
              <button className="button primary" disabled={busy || !isDay(due)}>
                {t("Create")}
              </button>
              <button
                type="button"
                className="button"
                onClick={() => setDue(null)}
              >
                {t("Cancel")}
              </button>
            </div>
          </form>
        ))
      )}
    </li>
  );
}
