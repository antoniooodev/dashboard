"use client";

import { useRef, useState } from "react";
import { request, type TaskDetails } from "../../model";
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
      <Sheet title="Nuova attività" kind="Da un messaggio" object="messages">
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
      title={title.trim() || "Senza titolo"}
      kind={"Nuova attività" + (project ? ", " + project.name : "")}
      project={project}
      object="messages"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          Titolo
          <input
            className="input"
            value={title}
            maxLength={160}
            required
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {!thread.project_id && (
          <label className="field">
            Progetto
            <select
              className="input"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {choices.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {people && people.length > 1 && (
          <fieldset className="field">
            <legend>A chi</legend>
            <div className="choices">
              {people.map((person) => (
                <button
                  key={person.id}
                  type="button"
                  aria-pressed={assignee === person.id}
                  onClick={() => setAssignee(person.id)}
                >
                  {person.id === profile.account_id ? "A me" : person.name}
                </button>
              ))}
            </div>
          </fieldset>
        )}
        <fieldset className="field">
          <legend>Entro</legend>
          <div className="choices">
            {days.map((day, index) => (
              <button
                key={day}
                type="button"
                aria-pressed={due === day}
                onClick={() => setDue(day)}
              >
                {["Oggi", "Domani"][index] ?? shortDayLabel(day)}
              </button>
            ))}
            <input
              className="input"
              type="date"
              aria-label="Altra data"
              value={due}
              required
              onChange={(event) => setDue(event.target.value)}
            />
          </div>
        </fieldset>
        <blockquote className="quote">
          <span>Dal messaggio di {message.own ? "te" : message.author}</span>
          {message.body}
        </blockquote>
        <p className="quiet">
          {share
            ? "Nel messaggio il collegamento appare a chi la svolge e a chi gestisce il progetto."
            : "L’attività è solo tua: nel messaggio il collegamento lo vedi solo tu."}
        </p>
        {fresh && (
          <FreshSignIn
            reason="Per condividere o assegnare l’attività serve un accesso recente con doppia verifica. Conferma, poi creala di nuovo."
            confirmed={clear}
          />
        )}
        <Problem>{problem}</Problem>
        <div className="actions">
          <button
            className="button primary"
            disabled={busy || !title.trim() || !project || !isDay(due)}
          >
            Crea e collega al messaggio
          </button>
        </div>
      </form>
    </Sheet>
  );
}
