"use client";

import { useId, useRef, useState } from "react";
import { request, type TaskDetails } from "../../model";
import { t } from "../../text";
import { ChoiceField, DayField, ProjectField, TitleField } from "../form-parts";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { addDays, isDay, shortDayLabel } from "../week";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";
import {
  chatRequest,
  taskTitle,
  useChat,
  type Message,
  type MessagePage,
  type ThreadDetail,
} from "./chat";

interface Team {
  people: { id: string; name: string; active: boolean; role: string }[];
}

/** Turns a message into a task and links the task back to the message. */
export function FromMessageSheet({
  thread,
  seq,
  created,
}: {
  thread: string;
  seq: number;
  created: (sheet: string) => void;
}) {
  const { id } = useWorkspace();
  const { data, error, retry } = useChat<MessagePage>(
    `workspaces/${id}/threads/${thread}?before=${seq + 1}`,
    0,
  );
  const message = data?.messages.find((item) => item.seq === seq);
  if (!data || !message || message.removed)
    return (
      <Sheet title={t("New task")} kind={t("From a message")} object="messages">
        <SheetStatus error={data ? 404 : error} retry={retry} />
      </Sheet>
    );
  return <TaskForm thread={data.thread} message={message} created={created} />;
}

function TaskForm({
  thread,
  message,
  created,
}: {
  thread: ThreadDetail;
  message: Message;
  created: (sheet: string) => void;
}) {
  const { id, profile, overview, projects, today, refresh } = useWorkspace();
  const base = "workspaces/" + id;
  const choices = overview.projects.filter(
    ({ joined, status }) =>
      joined && !["completed", "cancelled", "archived"].includes(status),
  );
  const [title, setTitle] = useState(() => taskTitle(message.body));
  const [projectId, setProjectId] = useState(
    thread.project_id ?? choices[0]?.id ?? "",
  );
  const [due, setDue] = useState(addDays(today, 1));
  const [assignee, setAssignee] = useState(profile.account_id);
  const project = projects.get(projectId);
  // Only members can share a task with the project, and managers can assign it.
  const share = Boolean(project?.joined && thread.project_id);
  const team = useResource<Team>(
    share && project?.can_manage ? `${base}/projects/${projectId}/team` : null,
    0,
  );
  const people = team.data?.people.filter(
    ({ active, role }) => active && role !== "outside",
  );
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const receipt = useReceipt();
  const assigned = useRef("");
  const form = useId();

  async function submit() {
    const body = JSON.stringify({
      title: title.trim(),
      project_id: projectId,
      due,
      priority: "Media",
      ...(share && { share_with_project: true }),
    });
    // Each step can run again after a failure without creating a second task.
    const saved = await run(async () => {
      const task = await request<{ id: string }>(base + "/tasks", {
        method: "POST",
        headers: receipt(body),
        body,
      });
      if (
        share &&
        assignee !== profile.account_id &&
        assigned.current !== task.id + assignee
      ) {
        const { version } = await request<TaskDetails>(
          `${base}/tasks/${task.id}/details`,
        );
        await request(`${base}/projects/${projectId}/assignments/${task.id}`, {
          method: "PUT",
          body: JSON.stringify({ assignee_id: assignee, version }),
        });
        assigned.current = task.id + assignee;
      }
      await chatRequest(
        `${base}/threads/${thread.id}/messages/${message.seq}/links/task/${task.id}`,
        { method: "PUT" },
      );
      return task;
    });
    if (saved) created("task:" + saved.value.id);
  }

  const days = [0, 1, 2, 7].map((count) => addDays(today, count));
  return (
    <Sheet
      title={title.trim() || t("Untitled")}
      kind={t("Task from a message")}
      project={project}
      object="messages"
      field={
        <TitleField
          form={form}
          placeholder={t("What needs doing?")}
          value={title}
          change={setTitle}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !title.trim() || !project || !isDay(due)}
        >
          {t("Create and link to the message")}
        </button>
      }
    >
      <blockquote className="quote">
        <span>{message.own ? t("Your message") : message.author}</span>
        <p>{message.body}</p>
      </blockquote>
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {!thread.project_id && (
          <ProjectField
            value={projectId}
            choices={choices}
            change={setProjectId}
          />
        )}
        {people && people.length > 1 && (
          <ChoiceField
            label={t("To whom")}
            value={assignee}
            choices={people.map(
              (person) =>
                [
                  person.id,
                  person.id === profile.account_id ? t("To me") : person.name,
                ] as const,
            )}
            change={setAssignee}
          />
        )}
        <DayField
          label={t("By::due")}
          value={due}
          days={days.map(
            (day, index) =>
              [
                day,
                [t("Today"), t("Tomorrow")][index] ?? shortDayLabel(day),
              ] as const,
          )}
          change={setDue}
        />
        <p className="quiet">
          {share
            ? t(
                "In the message, the link appears to the person who does the task and to the project managers.",
              )
            : t(
                "The task is only yours: only you see the link in the message.",
              )}
        </p>
        {fresh && (
          <FreshSignIn
            reason={t(
              "To share or assign the task, you need a recent sign-in with two-step verification. Confirm, then create it again.",
            )}
            confirmed={clear}
          />
        )}
        <Problem>{problem}</Problem>
      </form>
    </Sheet>
  );
}
