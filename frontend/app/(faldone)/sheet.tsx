"use client";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { request } from "../model";
import { t } from "../text";
import {
  EmblemObject,
  ProjectSolid,
  type Emblem,
  type ProjectLook,
} from "./art";
import { Icon } from "./icons";
import { placeNear, type Place, type Spot } from "./window-place";

export interface SheetFrame {
  /** An earlier window waits behind the last one, which offers the way back. */
  behind: boolean;
  leaving: boolean;
  reopen: () => void;
  close: () => void;
  /** A finished form gives its place to what it made, also for the Back button. */
  replace: (sheet: string) => void;
  /** The control that opened the first window. All of them stay beside it. */
  spot: Spot | null;
  /** Where the last window lists the earlier ones. */
  trail: HTMLElement | null;
  setTrail: (trail: HTMLElement | null) => void;
}
const Frame = createContext<SheetFrame | null>(null);
export const SheetFrameProvider = Frame.Provider;

export function useSheetFrame() {
  const frame = useContext(Frame);
  if (!frame) throw new Error("Sheet frame is missing.");
  return frame;
}

/** Lets the reader move a window by its head. */
function useDrag(
  window: React.RefObject<HTMLElement | null>,
  enabled: boolean,
) {
  const [moved, setMoved] = useState({ x: 0, y: 0 });
  const start = useRef<{ x: number; y: number; box: DOMRect } | null>(null);
  return {
    moved,
    drag: {
      onPointerDown(event: React.PointerEvent<HTMLElement>) {
        if (
          !enabled ||
          event.button !== 0 ||
          event.pointerType === "touch" ||
          (event.target as Element).closest(
            "button, a, input, textarea, select",
          )
        )
          return;
        start.current = {
          x: event.clientX - moved.x,
          y: event.clientY - moved.y,
          box: window.current!.getBoundingClientRect(),
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event: React.PointerEvent<HTMLElement>) {
        const from = start.current;
        if (!from) return;
        // The head stays in reach, whatever the reader does.
        const left = from.box.left - moved.x;
        const top = from.box.top - moved.y;
        const { clientWidth, clientHeight } = document.documentElement;
        const within = (value: number, least: number, most: number) =>
          Math.max(least, Math.min(value, most));
        setMoved({
          x: within(
            event.clientX - from.x,
            90 - left - from.box.width,
            clientWidth - 90 - left,
          ),
          y: within(event.clientY - from.y, 6 - top, clientHeight - 60 - top),
        });
      },
      onPointerUp() {
        start.current = null;
      },
    },
  };
}

/** Keeps a window beside its control while its content arrives. */
function usePlace(
  window: React.RefObject<HTMLElement | null>,
  spot: Spot | null,
) {
  useLayoutEffect(() => {
    const node = window.current;
    if (!node || !spot) return;
    const place = () => {
      const { clientWidth, clientHeight } = document.documentElement;
      const { left, top, from } = placeNear(
        spot,
        { width: node.offsetWidth, height: node.offsetHeight },
        { width: clientWidth, height: clientHeight },
      );
      node.style.setProperty("--left", left + "px");
      node.style.setProperty("--top", top + "px");
      node.dataset.from = from;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, [window, spot]);
}

/**
 * One window over the screen. Short ones stand beside the control that opened
 * them, rich ones in the middle. It takes focus when it opens.
 */
export function Sheet({
  title,
  kind,
  project,
  object,
  place = "near",
  saves = false,
  field,
  tools,
  foot,
  children,
}: {
  title: string;
  kind: string;
  /** The project gives the window its color and its solid. */
  project?: ProjectLook | null;
  /** Without a project, the window shows the object of its area or a solid. */
  object?: Emblem;
  place?: Place;
  /** What the reader writes is saved at once, so leaving loses nothing. */
  saves?: boolean;
  /** Edits the title in place. The heading stays for assistive technology. */
  field?: React.ReactNode;
  /**
   * Controls in a thin head. The page below shows the title in its own way, so
   * the head has neither a large title nor an object.
   */
  tools?: React.ReactNode;
  /** Buttons that stay in view below the text, whatever its length. */
  foot?: React.ReactNode;
  children: React.ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { behind, leaving, reopen, close, spot, trail, setTrail } =
    useSheetFrame();
  const near = place === "near" ? spot : null;
  usePlace(section, behind ? null : near);
  const { moved, drag } = useDrag(section, !behind && !leaving);
  const [typed, setTyped] = useState(false);
  useEffect(() => {
    if (behind) return;
    // Something new starts from its title. Everything else is read first.
    const first =
      section.current?.querySelector<HTMLElement>("[data-first-field]");
    (first ?? heading.current)?.focus({ preventScroll: true });
  }, [behind]);
  if (behind)
    return (
      trail &&
      createPortal(
        <button
          type="button"
          onClick={reopen}
          aria-label={t("Back to {title}", { title })}
        >
          <Icon name="back" size={16} />
          <span>{title}</span>
        </button>,
        trail,
      )
    );
  return (
    <section
      ref={section}
      className="sheet"
      role="dialog"
      aria-label={title}
      aria-modal={near ? undefined : true}
      data-color={project?.color ?? "none"}
      data-place={near ? "near" : place === "near" ? "middle" : place}
      data-typed={(typed && !saves) || undefined}
      data-leaving={leaving || undefined}
      data-page={tools ? true : undefined}
      inert={leaving}
      style={
        moved.x || moved.y
          ? ({ translate: `${moved.x}px ${moved.y}px` } as React.CSSProperties)
          : undefined
      }
      onInput={() => setTyped(true)}
      onKeyDown={near ? undefined : keepFocus}
    >
      <header className="sheet-head" {...drag}>
        <nav
          className="sheet-trail"
          aria-label={t("Earlier windows")}
          ref={leaving ? undefined : setTrail}
        />
        <p className="sheet-kind">{kind}</p>
        {tools && <div className="sheet-tools">{tools}</div>}
        <button
          type="button"
          className="sheet-close"
          onClick={close}
          aria-label={t("Close {title}", { title })}
        >
          <Icon name="close" />
        </button>
        <h2
          ref={heading}
          tabIndex={-1}
          className={field || tools ? "visually-hidden" : undefined}
        >
          {title}
        </h2>
        {field}
        {!tools &&
          (project ? (
            <ProjectSolid project={project} large />
          ) : (
            object && <EmblemObject name={object} large />
          ))}
      </header>
      <div className="sheet-scroll">
        <div className="sheet-body">{children}</div>
      </div>
      {foot && <div className="actions sheet-foot">{foot}</div>}
    </section>
  );
}

/** The Tab key stays inside a window that covers the screen. */
function keepFocus(event: React.KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  const controls = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      "a[href], button, input, select, textarea, [contenteditable=true], [tabindex='0']",
    ),
  ].filter(
    (control) =>
      !(control as HTMLButtonElement).disabled &&
      control.tabIndex >= 0 &&
      control.offsetParent !== null,
  );
  const first = controls[0];
  const last = controls.at(-1);
  const active = document.activeElement;
  if (!first || !last) return;
  if (
    event.shiftKey
      ? active === first || active?.tagName === "H2"
      : active === last
  ) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

export function SheetStatus({
  error,
  retry,
}: {
  error: number | undefined;
  retry: () => void;
}) {
  if (error === undefined)
    return (
      <p role="status" className="loading">
        {t("Loading…")}
      </p>
    );
  const unavailable = error === 403 || error === 404;
  return (
    <div>
      <p role="alert" className="problem">
        {unavailable
          ? t(
              "It isn’t available with your permissions, or it no longer exists.",
            )
          : t("Couldn’t load this sheet.")}
      </p>
      {!unavailable && (
        <div className="actions">
          <button type="button" className="button" onClick={retry}>
            {t("Try again")}
          </button>
        </div>
      )}
    </div>
  );
}

export function Problem({ children }: { children: string }) {
  return children ? (
    <p role="alert" className="problem">
      {children}
    </p>
  ) : null;
}

/**
 * Asks for a recent sign-in, multifactor by default. The provider opens in a
 * new tab and refreshes this session, so the open sheet keeps its text.
 */
export function FreshSignIn({
  confirmed,
  reason = t(
    "To decide, you need a recent sign-in with two-step verification. Confirm, then make the choice again.",
  ),
  multifactor = true,
}: {
  confirmed: () => void;
  reason?: string;
  /** Personal settings accept a recent sign-in with any factor. */
  multifactor?: boolean;
}) {
  const [local, setLocal] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    request<{ local: boolean }>("auth/mode", { signal: abort.signal }).then(
      (mode) => setLocal(mode.local),
      () => {
        if (!abort.signal.aborted) setFailed(true);
      },
    );
    return () => abort.abort();
  }, []);
  return (
    <div role="alert">
      <p>{reason}</p>
      {failed ? (
        <p>{t("The confirmation isn’t available. Try again shortly.")}</p>
      ) : local === null ? null : local ? (
        <button
          type="button"
          className="button"
          onClick={() =>
            void request("auth/local/confirm", { method: "POST" }).then(
              confirmed,
              () => setFailed(true),
            )
          }
        >
          {t("Confirm sign-in")}
        </button>
      ) : (
        <div className="actions">
          <a
            className="button"
            href={
              "/api/v1/auth/login?fresh=1&bind=1" +
              (multifactor ? "&membership=1" : "")
            }
            target="_blank"
            rel="noopener"
          >
            {t("Confirm sign-in in a new tab")}
          </a>
          <button type="button" className="button" onClick={confirmed}>
            {t("I’ve confirmed")}
          </button>
        </div>
      )}
    </div>
  );
}
