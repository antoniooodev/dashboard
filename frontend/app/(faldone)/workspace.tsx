"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { forget, read, recall } from "../answers";
import {
  ApiError,
  request,
  type CalendarEvent,
  type Overview,
  type Profile,
  type Project,
} from "../model";
import { signIn } from "../sign-in";
import { type Message, t } from "../text";

/** What every screen provides, inside a workspace or not. */
export interface ScreenContext {
  profile: Profile;
  zone: string;
  today: string;
  /** Changes whenever loaded data must be read again. */
  revision: number;
  refresh: () => void;
  open: (sheet: string) => void;
}
export interface WorkspaceContext extends ScreenContext {
  id: string;
  overview: Overview;
  projects: Map<string, Project>;
  events: CalendarEvent[];
}
const Context = createContext<ScreenContext | WorkspaceContext | null>(null);
export const ScreenProvider = Context.Provider;

export function useScreen(): ScreenContext {
  const value = useContext(Context);
  if (!value) throw new Error("Screen context is missing.");
  return value;
}
export function useWorkspace(): WorkspaceContext {
  const value = useScreen();
  if (!("overview" in value)) throw new Error("Workspace context is missing.");
  return value as WorkspaceContext;
}

interface Resource<T> {
  path: string;
  /** The refresh that brought it. An earlier answer has none. */
  turn?: string;
  data?: T;
  error?: number;
}
/**
 * Reads an API resource again when the revision changes. A failed refresh
 * keeps the last answer, unless access was removed.
 */
export function useResource<T>(
  path: string | null,
  revision: number,
  prefix = "/api/v1/",
  /** Starts from the last answer of this visit, whatever its age. */
  kept = false,
) {
  const [state, setState] = useState<Resource<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const turn = `${revision}/${attempt}`;
  const opened = useRef("");
  const start = useMemo<Resource<T> | null>(() => {
    const data = path && (recall(prefix + path, kept) as T | undefined);
    return path && data !== undefined ? { path, data: data as T } : null;
  }, [path, prefix, kept]);
  useEffect(() => {
    if (!path) return;
    const address = prefix + path;
    const opening = opened.current !== address;
    opened.current = address;
    let active = true;
    read(address, () => request<T>(path, undefined, prefix), !opening).then(
      (data) => {
        if (!active) return;
        // The same answer again must not disturb what is already on screen.
        const same =
          opening && JSON.stringify(start?.data) === JSON.stringify(data);
        setState({ path, turn, data: same ? start?.data : data });
      },
      (reason: unknown) => {
        const error = reason instanceof ApiError ? reason.status : 0;
        const lost = error === 403 || error === 404;
        if (lost) forget(address);
        if (!active) return;
        if (error === 401) return signIn();
        setState((previous) => {
          const last = previous?.path === path ? previous : start;
          return last?.data !== undefined && !lost
            ? { ...last, turn, error }
            : { path, turn, error };
        });
      },
    );
    return () => {
      active = false;
    };
  }, [path, turn, prefix, start]);
  const current = state?.path === path ? state : start;
  return {
    data: current?.data,
    error: current?.error,
    /** The data may be older than the last refresh, which has not answered. */
    waiting: current?.turn !== turn,
    retry: useCallback(() => setAttempt((count) => count + 1), []),
  };
}
/**
 * For what a screen shows. It opens at once with the last answer and updates
 * it. Forms use `useResource`, because they must start from current values.
 */
export const useKept = <T,>(
  path: string | null,
  revision: number,
  prefix?: string,
) => useResource<T>(path, revision, prefix, true);

/** Runs one change at a time and turns failures into a message. */
export function useAction(refresh: () => void) {
  const [state, setState] = useState({
    busy: false,
    problem: "",
    fresh: false,
  });
  const running = useRef(false);
  async function run<T>(
    operation: () => Promise<T>,
    messages: Record<number, Message> = {},
  ): Promise<{ value: T } | null> {
    if (running.current) return null;
    running.current = true;
    setState({ busy: true, problem: "", fresh: false });
    try {
      const value = await operation();
      setState({ busy: false, problem: "", fresh: false });
      refresh();
      return { value };
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 401) signIn();
      const changed = [403, 404, 409].includes(status);
      setState({
        busy: false,
        // A caller that gives 428 a message uses it for another refusal.
        fresh: status === 428 && !messages[428],
        problem:
          status === 401 || (status === 428 && !messages[428])
            ? ""
            : messages[status]
              ? t(messages[status])
              : status === 409
                ? t(
                    "It has changed meanwhile. The data was loaded again: check it and try again.::sheet",
                  )
                : changed
                  ? t("It’s no longer available with your permissions.")
                  : status === 0
                    ? t("Connection failed. Try again.")
                    : t("It didn’t work. Check the details and try again."),
      });
      if (changed) refresh();
      return null;
    } finally {
      running.current = false;
    }
  }
  return {
    ...state,
    run,
    clear: () => setState({ busy: false, problem: "", fresh: false }),
  };
}

/** Returns the same idempotency key while the request body is unchanged. */
export function useReceipt() {
  const receipt = useRef({ body: "", key: "" });
  return (body: string) => {
    if (receipt.current.body !== body)
      receipt.current = { body, key: crypto.randomUUID() };
    return { "Idempotency-Key": receipt.current.key };
  };
}
