"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  request,
  type CalendarEvent,
  type Overview,
  type Profile,
  type Project,
} from "../model";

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

/** Session key read by the sign-in page to come back to a Faldone screen. */
export const returnKey = "faldone-return";

export function signIn() {
  sessionStorage.setItem(returnKey, location.pathname + location.search);
  location.assign("/");
}

/** Address of a screen that still uses the previous interface. */
export function previousScreen(
  workspace: string,
  parameters: Record<string, string>,
) {
  return "/?" + new URLSearchParams({ w: workspace, ...parameters });
}

/**
 * Reads an API resource again when the revision changes. A failed refresh
 * keeps the last answer, unless access was removed.
 */
export function useResource<T>(
  path: string | null,
  revision: number,
  prefix?: string,
) {
  const [state, setState] = useState<{
    path: string;
    data?: T;
    error?: number;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    request<T>(path, { signal: abort.signal }, prefix).then(
      (data) => {
        if (!abort.signal.aborted) setState({ path, data });
      },
      (reason: unknown) => {
        if (abort.signal.aborted) return;
        const error = reason instanceof ApiError ? reason.status : 0;
        if (error === 401) return signIn();
        setState((previous) =>
          previous?.path === path &&
          previous.data !== undefined &&
          error !== 403 &&
          error !== 404
            ? { ...previous, error }
            : { path, error },
        );
      },
    );
    return () => abort.abort();
  }, [path, revision, attempt, prefix]);
  const current = state?.path === path ? state : null;
  return {
    data: current?.data,
    error: current?.error,
    retry: useCallback(() => setAttempt((count) => count + 1), []),
  };
}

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
    messages: Record<number, string> = {},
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
        fresh: status === 428,
        problem:
          status === 428 || status === 401
            ? ""
            : (messages[status] ??
              (status === 409
                ? "Nel frattempo è cambiata. Ho ricaricato i dati: controlla e riprova."
                : changed
                  ? "Non è più disponibile con i tuoi permessi."
                  : status === 0
                    ? "Connessione non riuscita. Riprova."
                    : "Operazione non riuscita. Controlla i dati e riprova.")),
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
