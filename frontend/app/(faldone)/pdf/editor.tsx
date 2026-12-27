"use client";

import "pdfjs-dist/web/pdf_viewer.css";
import {
  AnnotationEditorParamsType as Param,
  AnnotationEditorType as Mode,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import type { EventBus, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import { useEffect, useRef, useState } from "react";
import { type Message, msg, t } from "../../text";
import { IconButton } from "../form-parts";
import { Icon, type IconName } from "../icons";
import { Problem } from "../sheet";
import { openPdf, Words, writtenPdf } from "./engine";
import { changePages, type PageChange } from "./pages";
import { SignaturePanel, type Signature } from "./signature-panel";

/** The part of the engine's signature element that places one on a page. */
interface SignatureElement {
  getDrawnSignature: (lines: object) => object;
  getFromText: (text: string, font: object) => object;
  getFromImage: (picture: ImageBitmap) => object | null;
  addSignature: (
    lines: object,
    height: number,
    description: string,
    id: null,
  ) => void;
  remove: () => void;
}

const tools: { mode: number; icon: IconName; name: Message }[] = [
  { mode: Mode.NONE, icon: "pointer", name: msg("Read and fill in") },
  { mode: Mode.FREETEXT, icon: "text", name: msg("Text") },
  { mode: Mode.HIGHLIGHT, icon: "highlight", name: msg("Highlight") },
  { mode: Mode.INK, icon: "pen", name: msg("Draw") },
  { mode: Mode.STAMP, icon: "picture", name: msg("Picture") },
  { mode: Mode.SIGNATURE, icon: "sign", name: msg("Sign") },
];
const inks: [string, Message][] = [
  ["#17181b", msg("Black")],
  ["#1d4ed8", msg("Blue")],
  ["#c0261c", msg("Red")],
  ["#157347", msg("Green")],
];
const highlighters: [string, Message][] = [
  ["#ffe66b", msg("Yellow")],
  ["#9df0b8", msg("Green")],
  ["#9bd9ff", msg("Blue")],
  ["#ffb6d5", msg("Pink")],
];
const zooms = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
/** How many earlier states of the pages can come back. */
const keptChanges = 10;

/** One page in the strip, drawn when it comes into view. */
function Thumbnail({
  document,
  page,
}: {
  document: PDFDocumentProxy;
  page: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const area = canvas.current!;
    let cancel = () => {};
    let active = true;
    const observer = new IntersectionObserver(async ([{ isIntersecting }]) => {
      if (!isIntersecting) return;
      observer.disconnect();
      try {
        const source = await document.getPage(page);
        if (!active) return;
        const { width } = source.getViewport({ scale: 1 });
        const viewport = source.getViewport({ scale: 220 / width });
        area.width = viewport.width;
        area.height = viewport.height;
        const task = source.render({ canvas: area, viewport });
        cancel = () => task.cancel();
        await task.promise;
      } catch {
        // The page itself says what is wrong with it.
      }
    });
    observer.observe(area);
    return () => {
      active = false;
      observer.disconnect();
      cancel();
    };
  }, [document, page]);
  return <canvas ref={canvas} aria-hidden="true" />;
}

/**
 * Edits a PDF over the whole screen: pdf.js draws it and writes on it, and
 * everything around the pages is ours. The original stays among the versions.
 */
export default function PdfEditor({
  href,
  filename,
  save,
  close,
}: {
  href: string;
  filename: string;
  /** Keeps the bytes as a new version, and says what went wrong. Without it,
   * the PDF can only be read. */
  save?: (file: File) => Promise<string>;
  close: () => void;
}) {
  const writable = !!save;
  const dialog = useRef<HTMLDialogElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<PDFViewer>(null);
  const bus = useRef<EventBus>(null);
  const waiting = useRef<Signature>(null);
  const picture = useRef<HTMLInputElement>(null);
  const pages = useRef<HTMLInputElement>(null);
  /** Bytes to open: the stored file, or the pages after a change. */
  const [source, setSource] = useState<{ bytes?: Uint8Array; page: number }>({
    page: 1,
  });
  const [past, setPast] = useState<Uint8Array[]>([]);
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [mode, setMode] = useState<number>(Mode.NONE);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [strip, setStrip] = useState(true);
  const [undoing, setUndoing] = useState({ undo: false, redo: false });
  const [written, setWritten] = useState(false);
  const [signing, setSigning] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState("");
  const [colors, setColors] = useState({
    [Mode.FREETEXT]: inks[0][0],
    [Mode.INK]: inks[0][0],
    [Mode.HIGHLIGHT]: highlighters[0][0],
  } as Record<number, string>);
  const [sizes, setSizes] = useState({
    [Mode.FREETEXT]: 12,
    [Mode.INK]: 2,
    [Mode.HIGHLIGHT]: 12,
  } as Record<number, number>);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!written) return;
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [written]);

  useEffect(() => {
    let active = true;
    let loading: PDFDocumentLoadingTask | undefined;
    const words = new Words();
    const abort = new AbortController();
    void (async () => {
      try {
        const web = await import("pdfjs-dist/web/pdf_viewer.mjs");
        loading = await openPdf(
          source.bytes
            ? // The engine takes the bytes over, and "undo" needs them again.
              { data: source.bytes.slice() }
            : { url: href },
        );
        if (!active) return void loading.destroy();
        const pdf = await loading.promise;
        if (!active || !container.current) return;
        const eventBus = new web.EventBus();
        const linkService = new web.PDFLinkService({
          eventBus,
          externalLinkTarget: web.LinkTarget.BLANK,
          externalLinkRel: "noopener noreferrer nofollow",
        });
        const view = new web.PDFViewer({
          container: container.current,
          eventBus,
          linkService,
          l10n: words as never,
          annotationEditorMode: writable ? Mode.NONE : Mode.DISABLE,
          // Fields of a form can be filled in only where they can be saved.
          annotationMode: writable ? 2 : 1,
          annotationEditorHighlightColors: highlighters
            .map(([color], index) => `color${index}=${color}`)
            .join(","),
          // Options that the published types leave out.
          ...({
            abortSignal: abort.signal,
            signatureManager: {
              loadSignatures: async () => {},
              renderEditButton: async () =>
                window.document.createElement("span"),
              getSignature: ({ editor }: { editor: SignatureElement }) =>
                // The engine first has to put the empty element on the page.
                setTimeout(() => place(editor)),
              destroy() {},
            },
          } as object),
        });
        void words.translate(container.current);
        linkService.setViewer(view);
        eventBus.on("pagesinit", () => {
          view.currentScaleValue =
            container.current!.clientWidth < 700 ? "page-width" : "auto";
          if (source.page > 1) view.currentPageNumber = source.page;
        });
        eventBus.on("pagechanging", (event: { pageNumber: number }) =>
          setPage(event.pageNumber),
        );
        eventBus.on("scalechanging", (event: { scale: number }) =>
          setZoom(event.scale),
        );
        eventBus.on("annotationeditormodechanged", (event: { mode: number }) =>
          setMode(event.mode),
        );
        eventBus.on(
          "editingstateschanged",
          ({
            details,
          }: {
            details: {
              hasSomethingToUndo?: boolean;
              hasSomethingToRedo?: boolean;
            };
          }) =>
            setUndoing((now) => ({
              undo: details.hasSomethingToUndo ?? now.undo,
              redo: details.hasSomethingToRedo ?? now.redo,
            })),
        );
        const storage = pdf.annotationStorage as unknown as {
          onSetModified: () => void;
        };
        storage.onSetModified = () => {
          setWritten(true);
          setSaved(false);
        };
        view.setDocument(pdf);
        linkService.setDocument(pdf);
        viewer.current = view;
        bus.current = eventBus;
        setDocument(pdf);
        setBusy("");
      } catch (reason) {
        if (!active) return;
        setBusy("");
        setProblem(
          (reason as Error).name === "PasswordException"
            ? t("This PDF has a password, so it can’t be edited here.")
            : t("This PDF can’t be opened."),
        );
      }
    })();
    return () => {
      active = false;
      abort.abort();
      void words.destroy();
      viewer.current?.setDocument(null as never);
      viewer.current = bus.current = null;
      setDocument(null);
      setMode(Mode.NONE);
      setUndoing({ undo: false, redo: false });
      void loading?.destroy().catch(() => undefined);
    };
  }, [href, source, writable]);

  /** Changes the tool and waits until the pages can take it. */
  const enter = (next: number) =>
    new Promise<void>((resolve) => {
      const { current: view } = viewer;
      const { current: events } = bus;
      if (!view || !events || (view.annotationEditorMode as unknown) === next)
        return resolve();
      const done = (event: { mode: number }) => {
        if (event.mode !== next) return;
        events.off("annotationeditormodechanged", done);
        resolve();
      };
      events.on("annotationeditormodechanged", done);
      view.annotationEditorMode = { mode: next } as never;
    });
  const set = (type: number, value: unknown) =>
    bus.current?.dispatch("switchannotationeditorparams", {
      source: dialog.current,
      type,
      value,
    });
  function place(editor: SignatureElement) {
    const signature = waiting.current;
    waiting.current = null;
    const lines =
      signature?.kind === "drawn"
        ? editor.getDrawnSignature(signature.lines)
        : signature?.kind === "typed"
          ? editor.getFromText(signature.text, {
              fontFamily: signature.font,
              fontStyle: "normal",
              fontWeight: "normal",
            })
          : signature && editor.getFromImage(signature.picture);
    if (!lines) {
      editor.remove();
      if (signature)
        setProblem(t("There is no clear signature in this picture."));
      return;
    }
    editor.addSignature(
      lines,
      signature?.kind === "typed" ? 30 : 48,
      signature?.kind === "typed" ? signature.text : t("Signature"),
      null,
    );
  }
  async function choose(next: number) {
    setProblem("");
    setSigning(next === Mode.SIGNATURE);
    if (next === Mode.STAMP) picture.current?.click();
    if (next === Mode.SIGNATURE) return;
    await enter(next);
    if (next in colors) {
      set(
        next === Mode.FREETEXT
          ? Param.FREETEXT_COLOR
          : next === Mode.INK
            ? Param.INK_COLOR
            : Param.HIGHLIGHT_COLOR,
        colors[next],
      );
      resize(next, sizes[next]);
    }
  }
  function resize(tool: number, size: number) {
    setSizes((now) => ({ ...now, [tool]: size }));
    set(
      tool === Mode.FREETEXT
        ? Param.FREETEXT_SIZE
        : tool === Mode.INK
          ? Param.INK_THICKNESS
          : Param.HIGHLIGHT_THICKNESS,
      size,
    );
  }
  function paint(tool: number, color: string) {
    setColors((now) => ({ ...now, [tool]: color }));
    set(
      tool === Mode.FREETEXT
        ? Param.FREETEXT_COLOR
        : tool === Mode.INK
          ? Param.INK_COLOR
          : Param.HIGHLIGHT_COLOR,
      color,
    );
  }
  async function sign(signature: Signature) {
    setSigning(false);
    waiting.current = signature;
    await enter(Mode.SIGNATURE);
    set(Param.CREATE, null);
  }
  /** Finishes what is being written, so that the bytes hold it. */
  async function bytes() {
    await enter(Mode.NONE);
    return writtenPdf(document!);
  }
  async function change(next: PageChange) {
    setProblem("");
    setBusy(t("Changing the pages…"));
    try {
      const before = await bytes();
      const after = await changePages(before, next);
      setPast((kept) => [...kept, before].slice(-keptChanges));
      setWritten(true);
      setSaved(false);
      const { kind, page: at } = next;
      setSource({
        bytes: after,
        page:
          kind === "move"
            ? at + next.by
            : kind === "blank" || kind === "add"
              ? at + 1
              : kind === "remove"
                ? Math.max(1, at - 1)
                : at,
      });
    } catch {
      setBusy("");
      setProblem(
        next.kind === "add"
          ? t("These pages can’t be added. The file may be protected.")
          : t("The pages of this PDF can’t be changed."),
      );
    }
  }
  function undo() {
    if (undoing.undo)
      return bus.current?.dispatch("editingaction", {
        source: dialog.current,
        name: "undo",
      });
    const before = past.at(-1);
    if (!before) return;
    setPast(past.slice(0, -1));
    setSource({ bytes: before, page });
  }
  async function keep() {
    if (!save) return false;
    setProblem("");
    setBusy(t("Saving…"));
    try {
      const file = new File([(await bytes()) as BlobPart], filename, {
        type: "application/pdf",
      });
      const refused = await save(file);
      setProblem(refused);
      setWritten(!!refused);
      setSaved(!refused);
      return !refused;
    } catch {
      setProblem(t("Couldn’t save the PDF. Try again."));
      return false;
    } finally {
      setBusy("");
    }
  }
  async function download() {
    const url = URL.createObjectURL(
      new Blob([(await bytes()) as BlobPart], { type: "application/pdf" }),
    );
    const link = window.document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
  function leave() {
    if (written) setLeaving(true);
    else close();
  }
  const magnify = (by: 1 | -1) => {
    const next =
      by > 0
        ? zooms.find((entry) => entry > zoom + 0.01)
        : zooms.findLast((entry) => entry < zoom - 0.01);
    if (next && viewer.current) viewer.current.currentScale = next;
  };
  const count = document?.numPages ?? 0;
  const palette = mode === Mode.HIGHLIGHT ? highlighters : inks;
  return (
    <dialog
      ref={dialog}
      className="pdf-editor"
      aria-label={save ? t("Edit {name}", { name: filename }) : filename}
      onCancel={(event) => {
        event.preventDefault();
        if (signing) setSigning(false);
        else if (leaving) setLeaving(false);
        else if (mode !== Mode.NONE) void choose(Mode.NONE);
        else leave();
      }}
    >
      <header>
        <IconButton icon="back" label={t("Close the editor")} onClick={leave} />
        <strong title={filename}>{filename}</strong>
        <p role="status">
          {busy ||
            (saved
              ? t("Saved as a new version")
              : written
                ? t("Not saved yet")
                : "")}
        </p>
        <IconButton
          icon="undo"
          label={t("Undo")}
          disabled={!document || (!undoing.undo && !past.length)}
          onClick={undo}
        />
        <IconButton
          icon="redo"
          label={t("Redo")}
          disabled={!document || !undoing.redo}
          onClick={() =>
            bus.current?.dispatch("editingaction", {
              source: dialog.current,
              name: "redo",
            })
          }
        />
        <span className="pdf-zoom">
          <IconButton
            icon="minus"
            label={t("Smaller")}
            disabled={zoom <= zooms[0]}
            onClick={() => magnify(-1)}
          />
          <output>{Math.round(zoom * 100)}%</output>
          <IconButton
            icon="plus"
            label={t("Larger")}
            disabled={zoom >= zooms.at(-1)!}
            onClick={() => magnify(1)}
          />
        </span>
        <IconButton
          icon="download"
          label={t("Download")}
          disabled={!document || !!busy}
          onClick={() => void download()}
        />
        {save && (
          <button
            type="button"
            className="button primary"
            disabled={!document || !!busy || !written}
            onClick={() => void keep()}
          >
            {t("Save")}
          </button>
        )}
      </header>
      <div className="pdf-tools" role="toolbar" aria-label={t("Tools")}>
        <IconButton
          icon="copy"
          label={t("Pages")}
          aria-pressed={strip}
          onClick={() => setStrip(!strip)}
        />
        {(save ? tools : []).map(({ mode: tool, icon, name }) => (
          <button
            key={tool}
            type="button"
            aria-label={t(name)}
            title={t(name)}
            aria-pressed={signing ? tool === Mode.SIGNATURE : mode === tool}
            disabled={!document || !!busy}
            onClick={() => void choose(tool)}
          >
            <Icon name={icon} />
            <span>{t(name)}</span>
          </button>
        ))}
        {!signing && mode in colors && (
          <span className="pdf-options">
            {palette.map(([color, name]) => (
              <button
                key={color}
                type="button"
                className="pdf-color"
                aria-label={t(name)}
                title={t(name)}
                aria-pressed={colors[mode] === color}
                style={{ background: color }}
                onClick={() => paint(mode, color)}
              />
            ))}
            <label>
              <span className="visually-hidden">{t("Size")}</span>
              <input
                type="range"
                min={mode === Mode.INK ? 1 : 8}
                max={mode === Mode.FREETEXT ? 48 : mode === Mode.INK ? 14 : 24}
                value={sizes[mode]}
                onChange={({ target }) => resize(mode, Number(target.value))}
              />
            </label>
          </span>
        )}
      </div>
      {signing && (
        <SignaturePanel
          use={(signature) => void sign(signature)}
          close={() => setSigning(false)}
        />
      )}
      {(problem || leaving) && (
        <div className="pdf-notice">
          <Problem>{problem}</Problem>
          {leaving && (
            <div role="alertdialog" aria-label={t("The PDF isn’t saved")}>
              <p>{t("What you wrote on the PDF isn’t saved.")}</p>
              <button
                type="button"
                className="button primary"
                disabled={!!busy}
                autoFocus
                onClick={async () => (await keep()) && close()}
              >
                {t("Save and close")}
              </button>
              <button type="button" className="button" onClick={close}>
                {t("Close without saving")}
              </button>
              <button
                type="button"
                className="button"
                onClick={() => setLeaving(false)}
              >
                {t("Keep editing")}
              </button>
            </div>
          )}
        </div>
      )}
      <div className="pdf-body" data-strip={strip || undefined}>
        {strip && (
          <nav className="pdf-strip" aria-label={t("Pages")}>
            <ol>
              {document &&
                Array.from({ length: count }, (_, index) => index + 1).map(
                  (number) => (
                    <li key={number} data-now={number === page || undefined}>
                      <button
                        type="button"
                        aria-current={number === page || undefined}
                        aria-label={t("Page {page}", { page: number })}
                        onClick={() => {
                          if (viewer.current)
                            viewer.current.currentPageNumber = number;
                        }}
                      >
                        <Thumbnail document={document} page={number} />
                        <span aria-hidden="true">{number}</span>
                      </button>
                      {save && number === page && (
                        <span className="pdf-page-actions">
                          <IconButton
                            icon="up"
                            label={t("Move the page up")}
                            disabled={!!busy || number === 1}
                            onClick={() =>
                              void change({
                                kind: "move",
                                page: number,
                                by: -1,
                              })
                            }
                          />
                          <IconButton
                            icon="down"
                            label={t("Move the page down")}
                            disabled={!!busy || number === count}
                            onClick={() =>
                              void change({ kind: "move", page: number, by: 1 })
                            }
                          />
                          <IconButton
                            icon="rotate"
                            label={t("Rotate the page")}
                            disabled={!!busy}
                            onClick={() =>
                              void change({ kind: "rotate", page: number })
                            }
                          />
                          <IconButton
                            icon="remove"
                            label={t("Remove the page")}
                            disabled={!!busy || count === 1}
                            onClick={() =>
                              void change({ kind: "remove", page: number })
                            }
                          />
                        </span>
                      )}
                    </li>
                  ),
                )}
            </ol>
            {save && (
              <>
                <button
                  type="button"
                  className="button"
                  disabled={!document || !!busy}
                  onClick={() => void change({ kind: "blank", page })}
                >
                  {t("Add a blank page")}
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={!document || !!busy}
                  onClick={() => pages.current?.click()}
                >
                  {t("Add pages from a PDF")}
                </button>
              </>
            )}
          </nav>
        )}
        <div className="pdf-area">
          <div ref={container} className="pdf-scroll" tabIndex={-1}>
            <div className="pdfViewer" />
          </div>
          {!document && !problem && (
            <p role="status">{t("Opening the PDF…")}</p>
          )}
          {document && (
            <p className="pdf-count">
              {t("Page {page} of {pages}", { page, pages: count })}
            </p>
          )}
        </div>
      </div>
      <input
        ref={picture}
        type="file"
        hidden
        aria-label={t("Picture to put on the page")}
        accept="image/png,image/jpeg"
        onChange={async ({ target }) => {
          const file = target.files?.[0];
          target.value = "";
          if (!file) return;
          await enter(Mode.STAMP);
          set(Param.CREATE, { bitmapFile: file });
        }}
      />
      <input
        ref={pages}
        type="file"
        hidden
        aria-label={t("PDF with the pages to add")}
        accept="application/pdf"
        onChange={async ({ target }) => {
          const file = target.files?.[0];
          target.value = "";
          if (!file) return;
          await change({
            kind: "add",
            page,
            bytes: new Uint8Array(await file.arrayBuffer()),
          });
        }}
      />
    </dialog>
  );
}
