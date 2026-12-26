import { useState } from "react";
import {
  dateFormat,
  language,
  lowered,
  type Message,
  msg,
  numberFormat,
  t,
} from "../../text";
import { previousId } from "../amministrazione/members";
import { freshReason } from "../amministrazione/parts";
import { usePages } from "../pages";
import { FreshSignIn, Problem } from "../sheet";
import { useTypedQuery } from "../typed-query";
import { useAction, useResource, useScreen } from "../workspace";
import type { WorkspaceModule } from "../../model";

export type Kind = "workspace" | "holding";
export type State = "draft" | "active" | "suspended" | "archived";
export const kindLabels = {
  workspace: msg("Workspace"),
  holding: msg("Holding"),
};
export const stateLabels: Record<Kind, Record<State, Message>> = {
  workspace: {
    draft: msg("Draft::noun"),
    active: msg("Active"),
    suspended: msg("Suspended"),
    archived: msg("Archived::one"),
  },
  holding: {
    draft: msg("Draft::noun"),
    active: msg("Active::holding"),
    suspended: msg("Suspended::feminine"),
    archived: msg("Archived::holding"),
  },
};
export const listPaths = {
  workspace: "platform/workspaces",
  holding: "platform/holdings",
};

export interface Place {
  id: string;
  name: string;
  state: State;
  revision: number;
  /** The name is null when the reader does not manage that holding. */
  holding?: { name: string | null } | null;
  /** Only the owner of the platform receives the next three. */
  members?: number;
  member_limit?: number | null;
  modules?: WorkspaceModule[];
}
export interface PlacePage {
  items: Place[];
  next: string | null;
  can_create: boolean;
  can_clone?: true;
  can_manage_member_limits?: true;
  can_report?: true;
}

export const StateBadge = ({ kind, state }: { kind: Kind; state: State }) => (
  <span className="access" data-state={state}>
    {t(stateLabels[kind][state])}
  </span>
);

/** Lists are sorted by identity, so one of them can start at a known place. */
export function usePlace(kind: Kind, id: string) {
  const { revision } = useScreen();
  const after = previousId(id);
  const page = useResource<PlacePage>(
    after && `${listPaths[kind]}?after=${after}`,
    revision,
  );
  const place = page.data?.items.find((other) => other.id === id);
  return {
    place,
    rights: page.data,
    error: !after || (page.data && !place) ? 404 : page.error,
    retry: page.retry,
  };
}

export interface Scope {
  id: string;
  name: string;
  state: State;
}
export interface ScopePage {
  items: Scope[];
  next: string | null;
}
const scopePath = "platform/governance/scopes/";

/** Every console sheet names its place, from the lists that the reader has. */
export function usePlaceName(id: string, kind: Kind = "workspace") {
  const { profile, revision } = useScreen();
  const delegated = profile.delegated_workspaces?.find(
    (other) => other.id === id,
  )?.name;
  const after = delegated ? null : previousId(id);
  const list =
    profile.platform_ownership_role === "owner"
      ? scopePath + kind
      : kind === "workspace" && profile.can_manage_platform_workspaces
        ? listPaths.workspace
        : kind === "workspace" && profile.can_read_platform_recovery
          ? "platform/recovery"
          : null;
  const page = useResource<{ items: { id: string; name: string }[] }>(
    after && list && `${list}?after=${after}`,
    revision,
  );
  return (
    delegated ??
    page.data?.items.find((other) => other.id === id)?.name ??
    t(kindLabels[kind])
  );
}

/** A change with its result, its problem and the request to sign in again. */
export function useChange(messages: Record<number, Message> = {}) {
  const { refresh } = useScreen();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [done, setDone] = useState("");
  return {
    busy,
    async save<T>(operation: () => Promise<T>, message: string) {
      setDone("");
      const saved = await run(operation, messages);
      if (saved) setDone(message);
      return saved;
    },
    clear() {
      clear();
      setDone("");
    },
    feedback: (
      <>
        <div role="status">{done && <p>{done}</p>}</div>
        <Problem>{problem}</Problem>
        {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
      </>
    ),
  };
}

/** One field that follows the server until the reader types in it. */
export function useField(current: string) {
  const [edit, setEdit] = useState<{ from: string; text: string } | null>(null);
  return {
    value: edit?.text ?? current,
    change: (text: string) => setEdit({ from: edit?.from ?? current, text }),
    reset: () => setEdit(null),
    news: edit !== null && edit.from !== current && edit.text !== current,
  };
}
export const News = ({
  value,
  adopt,
}: {
  value: string;
  adopt: () => void;
}) => (
  <p role="status">
    {t("It has become “{value}” meanwhile.", { value })}{" "}
    <button type="button" className="link" onClick={adopt}>
      {t("Use this value")}
    </button>
  </p>
);

export function useMoment() {
  const { zone } = useScreen();
  const format = dateFormat({
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: zone,
  });
  return (instant: string) => format.format(new Date(instant));
}

/** Picks one workspace or holding among all the ones on the platform. */
export function ScopeField({
  kind,
  label = t(kindLabels[kind]),
  value,
  change,
}: {
  kind: Kind;
  label?: string;
  value: Scope | null;
  change: (value: Scope | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [text, setText] = useTypedQuery(query, setQuery);
  const { data, items, pager, error } = usePages<ScopePage, Scope>(
    `${scopePath}${kind}?${new URLSearchParams({ q: query })}`,
    (page) => page.items,
    "after",
  );
  const options =
    value && !items.some(({ id }) => id === value.id)
      ? [value, ...items]
      : items;
  return (
    <div className="scope-field">
      <label className="field">
        {label}
        <select
          className="input"
          required
          value={value?.id ?? ""}
          onChange={({ target }) =>
            change(options.find(({ id }) => id === target.value) ?? null)
          }
        >
          <option value="">{t("Choose")}</option>
          {options.map(({ id, name, state }) => (
            <option key={id} value={id}>
              {name}
              {state !== "active" &&
                ` (${lowered(t(stateLabels[kind][state]))})`}
            </option>
          ))}
        </select>
      </label>
      {/* A short list needs no search. */}
      {(data?.next || text || query) && (
        <label className="field">
          {t("{label}: search by name", { label })}
          <input
            className="input"
            type="search"
            maxLength={160}
            value={text}
            onChange={({ target }) => setText(target.value)}
          />
        </label>
      )}
      {error !== undefined && error !== 428 && (
        <p className="problem" role="alert">
          {t("Couldn’t load the list.")}
        </p>
      )}
      {pager}
    </div>
  );
}

export interface Person {
  id: string;
  name: string;
}
interface ScopedMembers {
  members: Person[];
}
export const accountPattern =
  "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";

/**
 * Picks a person through a workspace, because the platform has no list of all
 * accounts. An account code reaches anybody else.
 */
export function PersonField({
  label,
  workspace,
  value,
  change,
}: {
  label: string;
  /** The only workspace to choose from. */
  workspace?: string;
  value: Person | null;
  change: (value: Person | null) => void;
}) {
  const { revision } = useScreen();
  const [scope, setScope] = useState<Scope | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const source = workspace ?? scope?.id;
  const { data, error } = useResource<ScopedMembers>(
    code === null && source
      ? `platform/workspaces/${source}/scoped-roles`
      : null,
    revision,
  );
  return (
    <fieldset className="person-field">
      <legend className="visually-hidden">{label}</legend>
      {code !== null ? (
        <label className="field">
          {t("{label}: account code", { label })}
          <input
            className="input"
            required
            pattern={accountPattern}
            maxLength={36}
            autoComplete="off"
            value={code}
            onChange={({ target }) => {
              const typed = target.value.trim().toLowerCase();
              setCode(target.value);
              change(
                new RegExp(`^${accountPattern}$`).test(typed)
                  ? { id: typed, name: t("the given account") }
                  : null,
              );
            }}
          />
        </label>
      ) : (
        <>
          {!workspace && (
            <ScopeField
              kind="workspace"
              label={t("Workspace they work in")}
              value={scope}
              change={(next) => {
                setScope(next);
                change(null);
              }}
            />
          )}
          <label className="field">
            {label}
            <select
              className="input"
              required
              disabled={!data}
              value={value?.id ?? ""}
              onChange={({ target }) =>
                change(
                  data?.members.find(({ id }) => id === target.value) ?? null,
                )
              }
            >
              <option value="">
                {source && !data && error === undefined
                  ? t("Loading…")
                  : t("Choose")}
              </option>
              {data?.members.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {error !== undefined && error !== 428 && (
            <p className="quiet">
              {error === 404
                ? t("People can be chosen only from an active workspace.")
                : t("Couldn’t load the people.")}
            </p>
          )}
        </>
      )}
      <button
        type="button"
        className="link"
        onClick={() => {
          setCode(code === null ? "" : null);
          change(null);
        }}
      >
        {code === null ? t("Use the account code") : t("Choose by name")}
      </button>
    </fieldset>
  );
}

const durations = {
  1: msg("24 hours"),
  7: msg("7 days"),
  30: msg("30 days"),
  60: msg("60 days"),
};
export type Days = keyof typeof durations;
export const expiryIn = (days: Days) =>
  new Date(Date.now() + days * 86400000).toISOString();

export function DurationField({
  days,
  change,
}: {
  days: Days;
  change: (days: Days) => void;
}) {
  return (
    <label className="field">
      {t("Duration")}
      <select
        className="input"
        value={days}
        onChange={({ target }) => change(Number(target.value) as Days)}
      >
        {Object.entries(durations).map(([value, label]) => (
          <option key={value} value={value}>
            {t(label)}
          </option>
        ))}
      </select>
    </label>
  );
}

const prefixes = ["", "K", "M", "G", "T", "P", "E"];

export function sizeLabel(bytes: string) {
  let value = Number(bytes);
  let unit = 0;
  while (value >= 1024 && unit < prefixes.length - 1) {
    value /= 1024;
    unit++;
  }
  // French counts in "octets".
  const byte = language() === "fr" ? "o" : "B";
  return `${numberFormat({ maximumFractionDigits: 1 }).format(value)} ${prefixes[unit]}${byte}`;
}
export const countLabel = (value: string | number) =>
  numberFormat().format(BigInt(value));
