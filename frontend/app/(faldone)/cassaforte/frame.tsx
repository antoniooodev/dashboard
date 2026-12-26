"use client";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { language, t } from "../../text";
import { openFinder } from "../screen-link";
import { useDark } from "../theme-choice";

type State = "loading" | "late" | "ready";
interface Vault {
  state: State;
  /** Loads the vault out of sight. */
  prepare: (origin: string) => void;
  /** Shows the vault over an element of the screen, or puts it away. */
  place: (slot: HTMLElement | null) => void;
  retry: () => void;
}
const Context = createContext<Vault | null>(null);

export function useVault() {
  const value = useContext(Context);
  if (!value) throw new Error("Vault context is missing.");
  return value;
}

const vaultScreen = (origin: string) =>
  `${origin}/en/dashboard/cassaforte?language=${language()}`;
const patience = 20_000;

/**
 * Keeps the vault above the screens. It stays on its own origin, so the master
 * password and the content never reach this application. A frame starts again
 * when it moves in the page, so it follows its place on the screen instead.
 * It hides when another area opens, and closes by itself after a while.
 */
export function VaultProvider({ children }: { children: React.ReactNode }) {
  const [origin, prepare] = useState<string | null>(null);
  const [slot, place] = useState<HTMLElement | null>(null);
  const [state, setState] = useState<State>("loading");
  const [attempt, setAttempt] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const dark = useDark();
  const shown = slot !== null && state === "ready";

  useEffect(() => {
    const page = () => frame.current?.contentWindow;
    if (!origin) return;
    const tell = () =>
      page()?.postMessage({ vaultTheme: dark ? "dark" : "light" }, origin);
    function listen(event: MessageEvent) {
      if (event.origin !== origin || event.source !== page()) return;
      if (event.data?.vault === "ready") {
        tell();
        setState("ready");
      } else if (event.data?.vault === "search") openFinder();
    }
    if (state === "ready") tell();
    addEventListener("message", listen);
    return () => removeEventListener("message", listen);
  }, [origin, dark, state]);

  useEffect(() => {
    if (!slot || state !== "loading") return;
    const timer = setTimeout(() => setState("late"), patience);
    return () => clearTimeout(timer);
  }, [slot, state]);

  useLayoutEffect(() => {
    const element = frame.current;
    const parent = element?.parentElement;
    if (!shown || !element || !parent) return;
    function follow() {
      const from = parent!.getBoundingClientRect();
      const to = slot!.getBoundingClientRect();
      element!.style.translate = `${to.left - from.left}px ${to.top - from.top}px`;
      element!.style.width = to.width + "px";
      element!.style.height = to.height + "px";
    }
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(slot);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [slot, shown]);

  // The keyboard continues inside, unless something else opened meanwhile.
  useEffect(() => {
    if (shown && !document.querySelector("dialog[open], .create:popover-open"))
      frame.current?.focus();
  }, [shown]);

  const vault = useMemo(
    () => ({
      state,
      prepare,
      place,
      retry() {
        setState("loading");
        setAttempt((count) => count + 1);
      },
    }),
    [state],
  );
  return (
    <Context.Provider value={vault}>
      {children}
      {origin && (
        <iframe
          key={attempt}
          ref={frame}
          className="vault-frame"
          title={t("Vault")}
          src={vaultScreen(origin)}
          hidden={!shown}
          allow={[
            "publickey-credentials-get",
            "publickey-credentials-create",
            "clipboard-write",
          ]
            .map((feature) => `${feature} ${origin}`)
            .join("; ")}
        />
      )}
    </Context.Provider>
  );
}

/** The place of the vault on its screen. It speaks only when the vault is late. */
export function VaultSlot({ origin }: { origin: string }) {
  const { state, prepare, place, retry } = useVault();
  useEffect(() => prepare(origin), [prepare, origin]);
  return (
    <div className="vault-slot" ref={place}>
      {state === "loading" && (
        <p role="status" className="loading">
          {t("Opening the vault…")}
        </p>
      )}
      {state === "late" && (
        <>
          <p role="alert">{t("The vault isn’t answering inside this page.")}</p>
          <div className="actions">
            <button type="button" className="button primary" onClick={retry}>
              {t("Try again")}
            </button>
            <a
              className="button"
              href={vaultScreen(origin)}
              target="_blank"
              rel="noreferrer"
            >
              {t("Open it in its own window")}
            </a>
          </div>
        </>
      )}
    </div>
  );
}
