"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "../../model";
import { t } from "../../text";
import { ProjectSolid, type ProjectLook } from "../art";
import { uploadFile } from "../documenti/desk";
import { fileProblem, uploadMessages } from "../documenti/files";
import { saveFile } from "../download";
import { FileMark, IconButton } from "../form-parts";
import { Icon } from "../icons";
import { Problem, SheetFrameProvider, useSheetFrame } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import type { Engine } from "./engine";
import { formatOf, isEditable, isScannable, type Format } from "./formats";
import { forgetSignatures } from "./signatures";
import { WordsPanel } from "./words-panel";

const loading = () => (
  <p role="status" className="loading">
    {t("Opening the file…")}
  </p>
);
/** Each engine is heavy, so it comes with the first file that needs it. */
const pages = {
  pdf: dynamic(() => import("./pdf-page"), { ssr: false, loading }),
  word: dynamic(() => import("./word-page"), { ssr: false, loading }),
  sheet: dynamic(() => import("./sheet-page"), { ssr: false, loading }),
  slides: dynamic(() => import("./slides-page"), { ssr: false, loading }),
  image: dynamic(() => import("./image-page"), { ssr: false, loading }),
  text: dynamic(() => import("./text-page"), { ssr: false, loading }),
  table: dynamic(() => import("./text-page"), { ssr: false, loading }),
} satisfies Record<Format, unknown>;

export interface ReaderFile {
  name: string;
  href: string;
  /** Changes when someone saves the file. */
  version: number;
}

/** The window itself. The screen below waits, and what opened it gets the focus back. */
export function ReaderWindow({
  title,
  place,
  status = "",
  project,
  actions,
  close,
  escape = close,
  save,
  children,
}: {
  title: string;
  place: string;
  status?: string;
  project?: ProjectLook | null;
  actions?: ReactNode;
  close: () => void;
  escape?: () => void;
  save?: () => void;
  children: ReactNode;
}) {
  const { leaving, behind } = useSheetFrame();
  const heading = useRef<HTMLHeadingElement>(null);
  const visible = !leaving && !behind;
  useEffect(() => {
    if (!visible) return;
    const screen = document.querySelector(".shell");
    screen?.setAttribute("inert", "");
    heading.current?.focus({ preventScroll: true });
    return () => screen?.removeAttribute("inert");
  }, [visible]);
  return createPortal(
    <div
      className="reader-ground"
      data-leaving={leaving || undefined}
      hidden={behind}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        className="reader"
        role="dialog"
        aria-label={title}
        // Safari does not focus a pressed button, and the keys must stay here.
        tabIndex={-1}
        data-color={project?.color ?? "none"}
        onKeyDownCapture={(event) => {
          if (!(event.metaKey || event.ctrlKey) || event.key !== "s") return;
          event.preventDefault();
          event.stopPropagation();
          save?.();
        }}
        onKeyDown={(event) => {
          // The search of the screen below stays closed.
          if ((event.metaKey || event.ctrlKey) && event.key === "k")
            event.preventDefault();
          if (event.key !== "Escape") return;
          // On a page that can change, Escape puts down a tool or leaves a cell.
          const target = event.target as Element;
          const reading = target.closest(".reader-page:not([data-editable])");
          if (event.defaultPrevented && !reading) return;
          event.preventDefault();
          if (reading || !target.closest(".reader-page")) escape();
        }}
      >
        <header className="reader-head">
          <IconButton
            icon="close"
            label={t("Close {title}", { title })}
            onClick={close}
          />
          {project ? (
            <ProjectSolid project={project} />
          ) : (
            <FileMark name={title} />
          )}
          <div className="reader-name">
            <h2 ref={heading} tabIndex={-1}>
              {title}
            </h2>
            <p>
              {place}
              <span role="status">{status && ` · ${status}`}</span>
            </p>
          </div>
          <div className="reader-actions">{actions}</div>
        </header>
        {children}
      </section>
    </div>,
    document.body,
  );
}

/** What the window says while there is no document to show. */
export function ReaderNotice({
  title,
  place,
  children,
}: {
  title: string;
  place: string;
  children: ReactNode;
}) {
  const { close } = useSheetFrame();
  return (
    <ReaderWindow title={title} place={place} close={close}>
      <div className="reader-empty">{children}</div>
    </ReaderWindow>
  );
}

/** The frame of a window that no address opened. */
const standing = {
  behind: false,
  leaving: false,
  reopen: () => {},
  replace: () => {},
  spot: null,
  trail: null,
  setTrail: () => {},
};
/**
 * Shows a file that has no sheet of its own: one of this device, or one that
 * came with a message.
 */
export function PassingReader({
  name,
  place,
  load,
  download,
  close,
}: {
  name: string;
  place: string;
  load: () => Promise<ArrayBuffer>;
  /** Where the file can be downloaded. */
  download?: string;
  close: () => void;
}) {
  const [data, setData] = useState<ArrayBuffer>();
  const [failure, setFailure] = useState("");
  const engine = useRef<Engine | null>(null);
  const first = useRef(load);
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    let current = true;
    first.current().then(
      (content) => current && setData(content),
      () => current && setFailure(t("The file can’t be opened now.")),
    );
    return () => {
      current = false;
      // The screen takes the focus again only once the window has gone.
      requestAnimationFrame(
        () => opener instanceof HTMLElement && opener.focus(),
      );
    };
  }, [opener]);
  const format = formatOf(name);
  const Page = format && pages[format];
  return (
    <SheetFrameProvider value={{ ...standing, close }}>
      <ReaderWindow
        title={name}
        place={place}
        close={close}
        actions={
          download && (
            <a
              className="square bare"
              href={download}
              download={name}
              aria-label={t("Download")}
              title={t("Download")}
            >
              <Icon name="download" />
            </a>
          )
        }
      >
        <div className="reader-body">
          <div className="reader-page">
            {!Page || failure ? (
              <p className="reader-empty" role="alert">
                {failure ||
                  t("This kind of file can’t be shown. You can download it.")}
              </p>
            ) : data ? (
              <Page
                data={data}
                filename={name}
                editable={false}
                engine={engine}
                changed={() => {}}
                failed={() =>
                  setFailure(
                    t(
                      "This file can’t be read. It may be damaged or protected.",
                    ),
                  )
                }
              />
            ) : (
              loading()
            )}
          </div>
        </div>
      </ReaderWindow>
    </SheetFrameProvider>
  );
}

/**
 * The window that shows a document of any kind over the screen, with the tools
 * to change it. It stands on the shelf like a sheet, so it has an address, and
 * Back closes it.
 */
export function Reader({
  file,
  place,
  project,
  folder = null,
  save,
  details,
}: {
  file: ReaderFile;
  /** Where the file lies, in words. */
  place: string;
  project?: ProjectLook | null;
  /** Where the copies of this file go. Without a folder, on the desk. */
  folder?: string | null;
  /** Keeps a new version and returns its number, or says why it did not. */
  save?: (content: File) => Promise<number | string>;
  /** What the panel beside the page tells about the file. */
  details: ReactNode;
}) {
  const { name, href, version } = file;
  const { id: workspace, overview, refresh } = useWorkspace();
  const { leaving, close: away, replace } = useSheetFrame();
  const format = formatOf(name);
  const writable = isEditable(format);
  const engine = useRef<Engine | null>(null);
  const [content, setContent] = useState<{ data: ArrayBuffer; at: number }>();
  const [failure, setFailure] = useState("");
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState("");
  const [saved, setSaved] = useState(false);
  const [scanned, setScanned] = useState(false);
  const [panel, setPanel] = useState<"" | "details" | "words">("");
  /** The version on screen. Our own saves do not load the page again. */
  const [known, setKnown] = useState(version);
  const [attempt, setAttempt] = useState(0);
  const { run, busy, problem } = useAction(refresh);
  const newer = version > known;
  const shows = newer && !dirty ? version : known;

  useEffect(() => {
    if (format !== "pdf") return;
    const forget = () =>
      void forgetSignatures().catch((error) => console.warn(error));
    // A browser that closed at once may have left some behind.
    forget();
    return forget;
  }, [format]);
  useEffect(() => {
    const abort = new AbortController();
    setFailure("");
    fetch(href, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new ApiError(response.status);
        setContent({ data: await response.arrayBuffer(), at: Date.now() });
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setFailure(t("The file isn’t available now."));
      });
    return () => abort.abort();
  }, [href, shows, attempt]);
  useEffect(() => {
    if (newer && !dirty) setKnown(version);
  }, [newer, dirty, version]);

  // Back takes the window away at once, so it is brought here again to ask.
  const dropped = useRef(false);
  useEffect(() => {
    if (!leaving || !dirty || dropped.current) return;
    history.forward();
    setAsking(true);
  }, [leaving, dirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function leave() {
    dropped.current = true;
    away();
  }
  /** Puts a file beside this one, or on the desk, and shows it. */
  async function keepCopy(copy: File) {
    const reason = fileProblem(copy);
    if (reason) return setRefused(reason);
    const id = crypto.randomUUID();
    const done = await run(
      () => uploadFile(workspace, save ? folder : null, id, copy),
      uploadMessages,
    );
    if (!done) return;
    dropped.current = true;
    replace(`file:${done.value}/${id}`);
  }
  async function keep() {
    if (!engine.current || saving) return false;
    setSaving(true);
    setRefused("");
    try {
      const next = new File([(await engine.current.bytes()) as BlobPart], name);
      if (!save) {
        await keepCopy(next);
        return false;
      }
      const reason = fileProblem(next);
      const answer = reason || (await save(next));
      if (typeof answer === "string") {
        setRefused(answer);
        return false;
      }
      setKnown(answer);
      setDirty(false);
      setSaved(true);
      return true;
    } catch {
      setRefused(t("Couldn’t save the file. Try again."));
      return false;
    } finally {
      setSaving(false);
    }
  }
  const canCopy = overview.modules.storage === true;
  const canSave = writable && (save !== undefined || canCopy);
  const Page = format && pages[format];
  const status = saving
    ? t("Saving…")
    : dirty
      ? t("Edited")
      : saved
        ? t("Saved")
        : "";

  const close = () => (dirty ? setAsking(true) : leave());
  return (
    <ReaderWindow
      title={name}
      place={place}
      status={status}
      project={project}
      close={close}
      escape={() => {
        if (asking) setAsking(false);
        else if (panel) setPanel("");
        else close();
      }}
      save={() => {
        if (dirty && canSave) void keep();
      }}
      actions={
        <>
          {isScannable(format) && content && (
            <button
              type="button"
              className="button"
              aria-pressed={panel === "words"}
              onClick={() => setPanel(panel === "words" ? "" : "words")}
            >
              <Icon name="scan" size={18} />
              <span>{t("Recognize text")}</span>
            </button>
          )}
          {format === "image" && content && canCopy && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={async () => {
                const { pictureToPdf } = await import("./recognition");
                await pictureToPdf(new Uint8Array(content.data), name).then(
                  (bytes) => keepCopy(pdfFile(bytes, name)),
                  () => setRefused(t("This picture can’t become a PDF.")),
                );
              }}
            >
              <Icon name="sign" size={18} />
              <span>{t("Write and sign")}</span>
            </button>
          )}
          {format === "pdf" && content && canSave && (
            <button
              type="button"
              className="button"
              onClick={() => engine.current?.sign?.()}
            >
              <Icon name="sign" size={18} />
              <span>{t("Sign")}</span>
            </button>
          )}
          {format === "pdf" && content && (
            <IconButton
              icon="print"
              label={t("Print")}
              onClick={() => engine.current?.print?.()}
            />
          )}
          <IconButton
            icon="download"
            label={t("Download")}
            disabled={!content}
            onClick={async () => {
              // What is on the page is what people expect to receive.
              const bytes = dirty ? await engine.current?.bytes() : undefined;
              if (bytes ?? content)
                saveFile(
                  new Blob([(bytes ?? content!.data) as BlobPart]),
                  name,
                );
            }}
          />
          <button
            type="button"
            className="button"
            aria-pressed={panel === "details"}
            onClick={() => setPanel(panel === "details" ? "" : "details")}
          >
            <Icon name="options" size={18} />
            <span>{t("Details")}</span>
          </button>
          {canSave && (
            <button
              type="button"
              className="button primary"
              disabled={!dirty || saving || busy}
              onClick={() => void keep()}
            >
              {save ? t("Save") : t("Save a copy")}
            </button>
          )}
        </>
      }
    >
      {asking && (
        <div className="reader-note" role="alert">
          <p>{t("Do you want to keep the changes to {name}?", { name })}</p>
          <div className="actions">
            {canSave && (
              <button
                type="button"
                className="button primary"
                autoFocus
                disabled={saving || busy}
                onClick={async () => {
                  if (await keep()) leave();
                }}
              >
                {save ? t("Save") : t("Save a copy")}
              </button>
            )}
            <button type="button" className="button" onClick={leave}>
              {t("Don’t save")}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setAsking(false)}
            >
              {t("Go on writing")}
            </button>
          </div>
        </div>
      )}
      {newer && dirty && (
        <div className="reader-note" role="alert">
          <p>
            {t(
              "Someone saved another version meanwhile. Keep yours as a copy, or open theirs.",
            )}
          </p>
          <div className="actions">
            {canCopy && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={async () => {
                  const bytes = await engine.current?.bytes();
                  if (bytes)
                    await keepCopy(new File([bytes as BlobPart], name));
                }}
              >
                {t("Save a copy")}
              </button>
            )}
            <button
              type="button"
              className="button"
              onClick={() => setDirty(false)}
            >
              {t("Open the new version")}
            </button>
          </div>
        </div>
      )}
      {scanned && !panel && !asking && (
        <div className="reader-note" role="status">
          <p>
            {t(
              "This is a scan. Forma can read its text, so that you can select and search it.",
            )}
          </p>
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => setPanel("words")}
            >
              {t("Recognize text")}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setScanned(false)}
            >
              {t("Not now")}
            </button>
          </div>
        </div>
      )}
      {(refused || problem) && (
        <div className="reader-note">
          <Problem>{refused || problem}</Problem>
        </div>
      )}
      <div className="reader-body">
        <div className="reader-page" data-editable={canSave || undefined}>
          {!Page ? (
            <p className="reader-empty">
              {t("This kind of file can’t be shown. You can download it.")}
            </p>
          ) : failure ? (
            <div className="reader-empty">
              <p role="alert">{failure}</p>
              <button
                type="button"
                className="button"
                onClick={() => setAttempt(attempt + 1)}
              >
                {t("Try again")}
              </button>
            </div>
          ) : content ? (
            <Page
              key={content.at}
              data={content.data}
              filename={name}
              editable={canSave}
              engine={engine}
              changed={() => {
                setDirty(true);
                setSaved(false);
              }}
              failed={() =>
                setFailure(
                  t("This file can’t be read. It may be damaged or protected."),
                )
              }
              scanned={() => setScanned(true)}
            />
          ) : (
            loading()
          )}
        </div>
        {panel && (
          <aside
            className="reader-aside"
            aria-label={
              panel === "details" ? t("Details") : t("Recognize text")
            }
          >
            {panel === "details" ? (
              details
            ) : (
              <WordsPanel
                engine={engine}
                picture={format === "image"}
                done={
                  format === "image" && !canCopy
                    ? undefined
                    : async (bytes) => {
                        if (format === "image")
                          return keepCopy(pdfFile(bytes, name));
                        setContent({
                          data: Uint8Array.from(bytes).buffer,
                          at: Date.now(),
                        });
                        setScanned(false);
                        setDirty(true);
                        setSaved(false);
                      }
                }
                filename={name}
              />
            )}
          </aside>
        )}
      </div>
    </ReaderWindow>
  );
}

const pdfFile = (bytes: Uint8Array, name: string) =>
  new File([bytes as BlobPart], name.replace(/\.[^.]+$/, "") + ".pdf");
