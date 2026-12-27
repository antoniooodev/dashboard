import { useEffect, useId, useRef, useState } from "react";
import { t } from "../text";
import { Face, type PersonSummary } from "./person";
import { useResource, useWorkspace } from "./workspace";

export interface MentionedPerson {
  id: string;
  name: string;
}

/** Waits until the reader stops typing. */
export function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 200);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

/** Letters after the last "@" before the caret, or null without an "@". */
const mentionQuery = (beforeCaret: string) =>
  /(?:^|\s)@((?:[\p{L}'’-][\p{L}'’ -]{0,40})?)$/u.exec(beforeCaret)?.[1] ??
  null;

/** Suggests people after an "@" in a text area. A null path turns it off. */
export function useMentions({
  path,
  prefix,
  value,
  change,
  known,
  everyone,
}: {
  path: string | null;
  prefix?: string;
  value: string;
  change: (value: string) => void;
  /** People already named in a text that comes back. */
  known?: MentionedPerson[];
  /** Who can be named, to choose from before the first letter. */
  everyone?: PersonSummary[];
}) {
  const { id: workspace } = useWorkspace();
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useId();
  const [people, setPeople] = useState<MentionedPerson[]>(known ?? []);
  const [mention, setMention] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const name = useSettled(mention ?? "");
  const matches = useResource<{ items: MentionedPerson[] }>(
    path && mention && name
      ? path + "?q=" + encodeURIComponent(name.trim())
      : null,
    0,
    prefix,
  );
  const suggestions =
    mention === null
      ? []
      : ((mention ? matches.data?.items : everyone) ?? []).slice(0, 6);

  function add(person: MentionedPerson) {
    const { selectionStart } = field.current!;
    const before = value
      .slice(0, selectionStart)
      .replace(/@[^@]*$/, "@" + person.name + " ");
    change(before + value.slice(selectionStart));
    setPeople((others) => [
      ...others.filter(({ id }) => id !== person.id),
      person,
    ]);
    setMention(null);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(before.length, before.length);
    });
  }
  /** Starts a mention at the caret, for who does not know the "@". */
  function start() {
    const caret = field.current?.selectionStart ?? value.length;
    const before = value.slice(0, caret);
    const next = before + (/(^|\s)$/.test(before) ? "@" : " @");
    change(next + value.slice(caret));
    setMention("");
    setActive(0);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(next.length, next.length);
    });
  }
  /** Returns true when the key belonged to the list. */
  function keyDown(event: React.KeyboardEvent) {
    const count = suggestions.length;
    if (!count || event.nativeEvent.isComposing) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp")
      setActive((active + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
    else if (event.key === "Escape") setMention(null);
    else if (event.key === "Enter" || event.key === "Tab")
      add(suggestions[active]);
    else return false;
    event.preventDefault();
    return true;
  }
  return {
    /** The text area must have this reference and these properties. */
    field,
    properties: {
      value,
      "aria-autocomplete": "list" as const,
      "aria-controls": suggestions.length ? list : undefined,
      "aria-activedescendant": suggestions.length ? list + active : undefined,
      onChange: ({ target }: React.ChangeEvent<HTMLTextAreaElement>) => {
        change(target.value);
        setMention(mentionQuery(target.value.slice(0, target.selectionStart)));
        setActive(0);
      },
      onBlur: () => setMention(null),
    },
    keyDown,
    start,
    people,
    /** Names are matched in the text, so deleting one removes the mention. */
    mentioned: (text: string) =>
      people
        .filter(({ name }) => text.includes("@" + name))
        .map(({ id }) => id)
        .slice(0, 10),
    clear: () => setPeople([]),
    suggestions: suggestions.length > 0 && (
      <ul id={list} className="linker" role="listbox" aria-label={t("People")}>
        {suggestions.map((person, index) => (
          <li
            key={person.id}
            id={list + index}
            role="option"
            aria-selected={index === active}
            onPointerDown={(event) => {
              event.preventDefault();
              add(person);
            }}
          >
            <Face
              person={everyone?.find(({ id }) => id === person.id) ?? person}
              workspace={workspace}
            />
            {person.name}
          </li>
        ))}
      </ul>
    ),
  };
}
