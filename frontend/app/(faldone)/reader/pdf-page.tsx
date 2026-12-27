"use client";

import {
  PDFViewer,
  type CommandContext,
  type PDFViewerProps,
  type Viewer,
} from "@embedpdf/viewer-react";
import { useEffect, useMemo, useRef } from "react";
import { language, t } from "../../text";
import { useDark } from "../theme-choice";
import { useWorkspace } from "../workspace";
import type { PageProps } from "./engine";
import { nameControls } from "./tools";

type PageRef = ReturnType<Viewer["documents"]["listPages"]>[number]["ref"];

const features: PDFViewerProps["features"] = {
  redaction: true,
  measurement: true,
  "forms.building": true,
  "signatures.statusBar": true,
  // The window of the reader has these.
  "documents.open": false,
  "documents.download": false,
};
const layout: PDFViewerProps["layout"] = (parts) =>
  parts.tabs("never").add("forma:rewrite", { to: "selection" });

/** The size of letters whose line takes this height. */
const letters = 0.855;
/** A page with fewer letters than this is a picture of a page. */
const letterCount = 8;

/**
 * Takes the selected words out of the page and puts a text box with the same
 * words in their place, ready to be written again.
 */
async function rewriteSelection(
  { get }: Pick<CommandContext, "get">,
  viewer: Viewer | null,
) {
  const selection = get("selection");
  const redaction = get("redaction");
  const pages = selection.listSelectedPages();
  if (pages.length !== 1) return;
  const page = pages[0];
  const lines = selection.listRects(page);
  const words = await selection.readText();
  if (!lines.length || !words.trim()) return;
  const left = Math.min(...lines.map(({ x }) => x));
  const top = Math.min(...lines.map(({ y }) => y));
  const right = Math.max(...lines.map(({ x, width }) => x + width));
  const bottom = Math.max(...lines.map(({ y, height }) => y + height));
  // New words may be longer, so the box reaches the opposite margin.
  const sheet = viewer?.documents
    .listPages()
    .find(({ ref }) => ref.objectNumber === page.objectNumber)?.size.width;
  redaction.updateSettings({ overlay: { fill: "#ffffff" } });
  try {
    const { marks } = await redaction.markSelection();
    await redaction.apply(marks.map(({ ref }) => ref));
  } finally {
    redaction.resetSettings();
  }
  const annotation = get("annotation");
  const { annotation: box } = await annotation.create(
    page,
    {
      subtype: "free-text",
      intent: "free-text",
      rect: {
        x: left,
        y: top,
        width: Math.max(80, right - left + 24, (sheet ?? 0) - left * 2),
        height: bottom - top + 8,
      },
      contents: words.replace(/\s*\r?\n\s*/g, lines.length > 1 ? "\n" : " "),
      strokeWidth: 0,
      fontFamily: "helvetica",
      fontSize: Math.max(4, Math.round(lines[0].height * letters * 2) / 2),
    },
    undefined,
    { select: true },
  );
  annotation.text.begin(box.ref);
  // The old words are selected, so that typing takes their place. The box puts
  // its caret first, some frames after it is there.
  for (let frame = 0; frame < 30; frame++) {
    await new Promise(requestAnimationFrame);
    const written = document
      .querySelector("embedpdf-viewer")
      ?.shadowRoot?.querySelector('[contenteditable="true"]');
    if (!written?.matches(":focus") || !written.textContent) continue;
    await new Promise(requestAnimationFrame);
    getSelection()?.selectAllChildren(written);
    return;
  }
}

/** A PDF with its tools: marks, shapes, signatures, forms, pages, redaction. */
export default function PdfPage({
  data,
  filename,
  editable,
  engine,
  changed,
  failed,
  scanned,
}: PageProps) {
  const dark = useDark();
  const { profile } = useWorkspace();
  const viewer = useRef<Viewer | null>(null);
  const latest = useRef({ changed, failed, scanned });
  useEffect(() => {
    latest.current = { changed, failed, scanned };
  });
  const host = useRef<HTMLElementTagNameMap["embedpdf-viewer"]>(null);
  useEffect(() => {
    // On narrow windows the last groups of tools go into a menu, whose button
    // has only an arrow. It takes a name for those who cannot see it.
    const { shadowRoot } = host.current ?? {};
    const stop =
      shadowRoot &&
      nameControls(shadowRoot, '[part="mode-tab"][aria-haspopup]', () =>
        t("More tools"),
      );
    return () => {
      stop?.();
      engine.current = null;
    };
  }, [engine]);
  // The viewer reads these once, and builds itself again when they change.
  const fixed = useMemo(
    () => ({
      src: new File([data], filename, { type: "application/pdf" }),
      commands: [
        {
          id: "forma:rewrite",
          label: t("Change the text"),
          icon: "rewrite",
          categories: ["annotations.text"],
          enabled: ({ get }: CommandContext) =>
            get("selection").listSelectedPages().length === 1,
          run: (context: CommandContext) =>
            rewriteSelection(context, viewer.current),
        },
      ],
      icons: { rewrite: ["M4 20h4L19 9l-4-4L4 16z", "M13 7l4 4", "M14 20h6"] },
      identity: { displayName: profile.name },
    }),
    [data, filename, profile.name],
  );
  function ready(next: Viewer) {
    viewer.current = next;
    next.documents.onOpenFailed(() => latest.current.failed());
    next.documents.onUnsavedChangesChanged(({ hasUnsavedChanges }) => {
      if (hasUnsavedChanges) latest.current.changed();
    });
    /** The first letters of a page, which a scan does not have. */
    const start = (page: PageRef) =>
      next
        .get("selection")
        .readTextInRange({
          start: { page, index: 0 },
          end: { page, index: 40 },
        })
        .then(
          (text) => text.trim(),
          () => "",
        );
    next.documents.onOpened(async () => {
      const [first] = next.documents.listPages();
      if (first && (await start(first.ref)).length < letterCount)
        latest.current.scanned?.();
    });
    engine.current = {
      // What was taken out of a page must not stay in an earlier revision.
      // A signed document keeps its bytes, or its signature would break.
      bytes: async () => {
        // What is being typed belongs to the file as well.
        await next.get("annotation").text.end();
        return next.documents.download(undefined, {
          mode:
            next.tryGet("redaction")?.getLastResult() &&
            !next.tryGet("signature")?.listSignatures().length
              ? "rewrite"
              : "incremental",
        });
      },
      sign: async () => {
        // A text box that is still open would take the click of the signature.
        await next.get("annotation").text.end();
        next.get("annotation").selection.clear();
        void next.commands.execute("panel:signatures");
      },
      print: () => void next.commands.execute("document:print"),
      pictures: async () => {
        const pages = next.documents.listPages();
        const empty: (typeof pages)[number][] = [];
        for (const page of pages)
          if ((await start(page.ref)).length < letterCount) empty.push(page);
        return empty.map((page) => ({
          page: page.index,
          draw: async () => {
            // About 200 points to the inch, which small print needs.
            const { width, height } = page.size;
            const scale = Math.min(2.8, 3200 / Math.max(width, height));
            const picture = await next.get("render").renderPage(page.ref, {
              scale,
              format: "png",
              rotation: page.rotation,
            });
            return picture.blob();
          },
        }));
      },
    };
  }
  return (
    <PDFViewer
      {...fixed}
      elementRef={host}
      className="reader-pdf"
      locale={language()}
      theme={dark ? "dark" : "light"}
      readOnly={!editable}
      features={features}
      layout={layout}
      warnBeforeLeaving={false}
      onReady={ready}
    />
  );
}
