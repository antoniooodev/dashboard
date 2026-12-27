"use client";

import { useId, useState } from "react";
import { request } from "../../model";
import { t } from "../../text";
import { expenseScreen, meetingScreen, ScreenLink } from "../screen-link";
import { TitleField } from "../form-parts";
import { Problem, Sheet } from "../sheet";
import { fullDayLabel, instant } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import { NewTaskSheet } from "./task-form";

/** The project and the day come from the cell the reader picked. */
export function CreateSheet({
  project: projectId,
  day,
  parent,
  created,
}: {
  project: string;
  day: string;
  /** The task that the new one belongs to. */
  parent?: string;
  created: (sheet: string) => void;
}) {
  const { id, overview, projects, zone, refresh } = useWorkspace();
  const project = projects.get(projectId);
  const whole = overview.tasks.find((task) => task.id === parent);
  const kinds = [
    ...(project && overview.modules.tasks
      ? ([["task", t("Tasks")]] as const)
      : []),
    ...(!whole && overview.modules.calendar && (!project || project.can_manage)
      ? ([["event", t("Event::outside")]] as const)
      : []),
  ];
  const [choice, setChoice] = useState<"task" | "event">();
  const kind = choice ?? kinds[0]?.[0];
  const form = useId();
  const [title, setTitle] = useState("");
  const [detailed, setDetailed] = useState(false);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("10:00");
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();

  async function submit() {
    const name = title.trim();
    if (!name) return;
    setInvalid("");
    let route = "tasks";
    let fields: object = {
      title: name,
      project_id: projectId,
      due: day,
      priority: "Media",
      ...(whole && { parent_id: whole.id }),
      // A part has the same audience as its whole.
      ...(whole?.shared && { share_with_project: true }),
    };
    if (kind === "event") {
      const [starts, ends] = [start, end].map((time) =>
        instant(day, time, zone),
      );
      if (!starts || !ends)
        return setInvalid(
          t(
            "This time doesn’t exist or repeats because the clocks change. Choose another one.",
          ),
        );
      if (ends <= starts)
        return setInvalid(t("The end must come after the start."));
      route = "calendar/events";
      fields = {
        title: name,
        kind: "timed",
        starts_at: starts,
        ends_at: ends,
        time_zone: zone,
        visibility: project ? "project" : "personal",
        ...(project && { project_id: projectId }),
      };
    }
    const body = JSON.stringify(fields);
    const saved = await run(() =>
      request<{ id: string }>(`workspaces/${id}/${route}`, {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (saved) created(kind + ":" + saved.value.id);
  }

  // The same sheet grows, so that the typed title stays.
  if (detailed)
    return (
      <NewTaskSheet {...{ title, day, created }} project={projectId} detailed />
    );
  const place = project?.name ?? t("No project");
  return (
    <Sheet
      title={t("New entry")}
      kind={place + ", " + fullDayLabel(day)}
      project={project}
      object="week"
      field={
        kind && (
          <TitleField
            form={form}
            placeholder={t("What are you adding?")}
            value={title}
            change={setTitle}
          />
        )
      }
      foot={
        kind && (
          <button
            form={form}
            className="button primary"
            disabled={busy || !title.trim()}
          >
            {t("Add")}
          </button>
        )
      }
    >
      {!kind ? (
        <p>{t("You can’t add entries here with your permissions.")}</p>
      ) : (
        <form
          id={form}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {kinds.length > 1 && (
            <div className="choices track" role="group" aria-label={t("Type")}>
              {kinds.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={kind === value}
                  onClick={() => setChoice(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {kind === "event" && (
            <div className="when-fields">
              <label className="field">
                {t("From::time")}
                <input
                  className="input"
                  type="time"
                  value={start}
                  required
                  onChange={(event) => setStart(event.target.value)}
                />
              </label>
              <label className="field">
                {t("To::time")}
                <input
                  className="input"
                  type="time"
                  value={end}
                  required
                  onChange={(event) => setEnd(event.target.value)}
                />
              </label>
            </div>
          )}
          <p className="quiet">
            {kind === "task"
              ? whole
                ? t("It becomes a part of “{task}”, assigned to you.", {
                    task: whole.title,
                  })
                : t("The task is assigned to you.")
              : project
                ? t("The project group receives an invitation.")
                : t("Only you see this event.")}
          </p>
          <Problem>{invalid || problem}</Problem>
          {kind === "task" && !whole && (
            <p>
              <button
                type="button"
                className="link"
                onClick={() => setDetailed(true)}
              >
                {t("Template, steps, repetition and other details")}
              </button>
            </p>
          )}
          {kind === "event" && (
            <p>
              <ScreenLink
                className="link"
                href={
                  "/agenda?" +
                  new URLSearchParams({
                    w: id,
                    day,
                    sheet: `appointment:${day}//${projectId}`,
                  })
                }
              >
                {t("Repetitions, people invited and other details")}
              </ScreenLink>
            </p>
          )}
          {!whole && overview.modules.finance && (
            <p>
              <ScreenLink
                className="link"
                href={expenseScreen(id, {
                  sheet: `expense-new:${projectId}/${day}`,
                })}
              >
                {t("For an expense, go to Expenses")}
              </ScreenLink>
            </p>
          )}
          {!whole && overview.canScheduleMeeting && (
            <p>
              <ScreenLink
                className="link"
                href={meetingScreen(id, { sheet: `new:${projectId}/${day}` })}
              >
                {t("For a meeting with audio and video, go to Meetings")}
              </ScreenLink>
            </p>
          )}
        </form>
      )}
    </Sheet>
  );
}
