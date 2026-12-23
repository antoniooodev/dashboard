import { BadRequestException } from "@nestjs/common";
import { field, uuid } from "./creation.js";

export function civilDay(value: unknown) {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestException("Invalid task date");
  const date = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value)
    throw new BadRequestException("Invalid task date");
  return value;
}

function taskText(value: unknown, limit: number) {
  if (
    typeof value !== "string" ||
    value.length > limit ||
    value.includes("\0") ||
    /\p{Surrogate}/u.test(value)
  )
    throw new BadRequestException("Invalid task text");
  return value;
}

function taskTags(value: unknown) {
  if (!Array.isArray(value) || value.length > 12)
    throw new BadRequestException("Invalid task tags");
  const tags = value.map((tag) => taskText(tag, 32).trim());
  if (
    tags.some((tag) => !tag || tag.includes(",")) ||
    new Set(tags.map((tag) => tag.toLowerCase())).size !== tags.length
  )
    throw new BadRequestException("Invalid task tags");
  return tags;
}

function taskChecklist(value: unknown) {
  if (!Array.isArray(value) || value.length > 24)
    throw new BadRequestException("Invalid task checklist");
  const items = value.map(
    (item: { id?: unknown; text?: unknown; checked?: unknown } | null) => {
      if (
        typeof item?.id !== "string" ||
        !uuid.test(item.id) ||
        typeof item.checked !== "boolean"
      )
        throw new BadRequestException("Invalid checklist item");
      const text = taskText(item.text, 180).trim();
      if (!text) throw new BadRequestException("Empty checklist item");
      return { id: item.id.toLowerCase(), text, checked: item.checked };
    },
  );
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new BadRequestException("Duplicate checklist item");
  return items;
}

export function taskFields(body: unknown) {
  const title = taskText(field(body, "title", 160), 160);
  const project = field(body, "project_id", 36);
  const due = civilDay(field(body, "due", 10));
  const priority = field(body, "priority", 8);
  if (
    !uuid.test(project) ||
    !["Alta", "Media", "Bassa", "Urgente"].includes(priority)
  )
    throw new BadRequestException();
  const input = body as {
    description?: unknown;
    starts_on?: unknown;
    tags?: unknown;
    checklist?: unknown;
    milestone?: unknown;
    estimated_minutes?: unknown;
  };
  if (input.milestone !== undefined && typeof input.milestone !== "boolean")
    throw new BadRequestException("Invalid task milestone");
  const estimate = input.estimated_minutes;
  if (
    estimate != null &&
    (typeof estimate !== "number" ||
      !Number.isInteger(estimate) ||
      estimate < 1 ||
      estimate > 600000)
  )
    throw new BadRequestException("Invalid task time estimate");
  const startsOn =
    input.starts_on == null ? input.starts_on : civilDay(input.starts_on);
  if (startsOn && startsOn > due)
    throw new BadRequestException("Task start date is after the due date");
  return {
    title,
    project,
    due,
    priority,
    startsOn,
    milestone: input.milestone,
    estimatedMinutes: estimate,
    description:
      input.description === undefined
        ? undefined
        : taskText(input.description, 4000),
    tags: input.tags === undefined ? undefined : taskTags(input.tags),
    checklist:
      input.checklist === undefined
        ? undefined
        : taskChecklist(input.checklist),
  };
}
