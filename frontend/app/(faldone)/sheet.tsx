"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { request } from "../model";
import {
  EmblemObject,
  ProjectSolid,
  type Emblem,
  type ProjectLook,
} from "./art";
import { Icon } from "./icons";

export interface SheetFrame {
  /** Collapsed sheets show only their spine. */
  spine: boolean;
  leaving: boolean;
  reopen: () => void;
  close: () => void;
}
const Frame = createContext<SheetFrame | null>(null);
export const SheetFrameProvider = Frame.Provider;

export function useSheetFrame() {
  const frame = useContext(Frame);
  if (!frame) throw new Error("Sheet frame is missing.");
  return frame;
}

/**
 * One sheet on the shelf. It takes focus when it opens, because it replaces
 * what other interfaces would show in a dialog.
 */
export function Sheet({
  title,
  kind,
  project,
  object,
  wide = false,
  field,
  foot,
  children,
}: {
  title: string;
  kind: string;
  /** The project gives the sheet its color and its solid. */
  project?: ProjectLook | null;
  /** Without a project, the sheet shows the object of its area or a solid. */
  object?: Emblem;
  /** Text and files take more room than facts. */
  wide?: boolean;
  /** Edits the title in place. The heading stays for assistive technology. */
  field?: React.ReactNode;
  /** Buttons that stay in view below the text, whatever its length. */
  foot?: React.ReactNode;
  children: React.ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { spine, leaving, reopen, close } = useSheetFrame();
  useEffect(() => {
    if (spine) return;
    // Something new starts from its title. Everything else is read first.
    const first =
      section.current?.querySelector<HTMLElement>("[data-first-field]");
    (first ?? heading.current)?.focus({ preventScroll: true });
  }, [spine]);
  const picture = project ? (
    <ProjectSolid project={project} large={!spine} />
  ) : (
    object && <EmblemObject name={object} large={!spine} />
  );
  return (
    <section
      ref={section}
      className={"panel sheet" + (wide ? " wide" : "")}
      aria-label={title}
      data-color={project?.color ?? "none"}
      data-spine={spine || undefined}
      data-leaving={leaving || undefined}
      inert={leaving}
    >
      {spine ? (
        <button
          type="button"
          className="spine"
          onClick={reopen}
          aria-label={"Torna a " + title}
        >
          {picture}
          <span className="spine-title">{title}</span>
        </button>
      ) : (
        <>
          <div className="sheet-scroll">
            <header className="sheet-head">
              <div>{kind}</div>
              <button
                type="button"
                className="sheet-close"
                onClick={close}
                aria-label={"Chiudi " + title}
              >
                <Icon name="close" />
              </button>
              <h2
                ref={heading}
                tabIndex={-1}
                className={field ? "visually-hidden" : undefined}
              >
                {title}
              </h2>
              {field}
              {picture}
            </header>
            <div className="sheet-body">{children}</div>
          </div>
          {foot && <div className="actions sheet-foot">{foot}</div>}
        </>
      )}
    </section>
  );
}

export function SheetStatus({
  error,
  retry,
}: {
  error: number | undefined;
  retry: () => void;
}) {
  if (error === undefined) return <p role="status">Carico…</p>;
  const unavailable = error === 403 || error === 404;
  return (
    <div>
      <p role="alert" className="problem">
        {unavailable
          ? "Non è disponibile con i tuoi permessi, oppure non esiste più."
          : "Non riesco a caricare questo foglio."}
      </p>
      {!unavailable && (
        <div className="actions">
          <button type="button" className="button" onClick={retry}>
            Riprova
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
  reason = "Per decidere serve un accesso recente con doppia verifica. Conferma, poi ripeti la scelta.",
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
        <p>La conferma non è disponibile. Riprova tra poco.</p>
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
          Conferma accesso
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
            Conferma accesso in una nuova scheda
          </a>
          <button type="button" className="button" onClick={confirmed}>
            Ho confermato
          </button>
        </div>
      )}
    </div>
  );
}
