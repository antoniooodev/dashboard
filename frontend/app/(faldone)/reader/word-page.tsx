"use client";

import {
  DocxEditorViewer,
  useDocxEditor,
  type ParagraphAlignment,
} from "@extend-ai/react-docx";
import { useEffect, useRef } from "react";
import { t } from "../../text";
import { IconButton } from "../form-parts";
import type { PageProps } from "./engine";
import { Tool, Tools, ToolGroup } from "./tools";

const sizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
const fonts = ["Calibri", "Arial", "Times New Roman", "Courier New"];

/** A Word document, set on its pages and written in place. */
export default function WordPage({
  data,
  filename,
  editable,
  engine,
  changed,
  failed,
}: PageProps) {
  // Pictures that the file only links to stay out: the policy of the page
  // allows no address but ours.
  const editor = useDocxEditor({ useWorker: true });
  const { importDocxFile, importError, viewOnlyReason, isImporting } = editor;
  const load = useRef(importDocxFile);
  const latest = useRef({ changed, failed, editor });
  useEffect(() => {
    load.current = importDocxFile;
    latest.current = { changed, failed, editor };
  });
  useEffect(() => {
    void load.current(new File([data], filename));
  }, [data, filename]);
  useEffect(() => {
    engine.current = {
      bytes: async () =>
        new Uint8Array(await latest.current.editor.getDocxBytes()),
    };
    return () => {
      engine.current = null;
    };
  }, [engine]);
  useEffect(() => {
    if (importError) latest.current.failed();
  }, [importError]);
  const loaded = !isImporting && editor.documentLoadNonce > 0;
  // Every change can be undone, so the first one tells that the file changed.
  const touched = loaded && (editor.canUndo || editor.canRedo);
  useEffect(() => {
    if (touched) latest.current.changed();
  }, [touched, editor.historyRevision]);

  const writes = editable && !viewOnlyReason;
  const style = editor.selectedRunStyle;
  const align = (value: ParagraphAlignment, label: string, lines: string) => (
    <Tool
      label={label}
      pressed={(editor.selectedParagraph?.style?.align ?? "left") === value}
      run={() => editor.setAlignment(value)}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d={lines} />
      </svg>
    </Tool>
  );
  return (
    <div className="reader-office">
      {writes && (
        <Tools label={t("Tools of the document")}>
          <ToolGroup>
            <IconButton
              icon="undo"
              label={t("Undo")}
              disabled={!editor.canUndo}
              onClick={editor.undo}
            />
            <IconButton
              icon="redo"
              label={t("Redo")}
              disabled={!editor.canRedo}
              onClick={editor.redo}
            />
          </ToolGroup>
          <ToolGroup>
            <select
              className="filter"
              aria-label={t("Style of the paragraph")}
              value={editor.selectedParagraphStyleId ?? ""}
              onChange={({ target }) =>
                editor.setParagraphStyle(target.value || undefined)
              }
            >
              <option value="">{t("Body text")}</option>
              {editor.availableParagraphStyles.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name ?? id}
                </option>
              ))}
            </select>
            <select
              className="filter"
              aria-label={t("Typeface")}
              value={style?.fontFamily ?? ""}
              onChange={({ target }) => editor.setFontFamily(target.value)}
            >
              {[...new Set([style?.fontFamily ?? "", ...fonts])].map((font) => (
                <option key={font} value={font}>
                  {font || t("Typeface")}
                </option>
              ))}
            </select>
            <select
              className="filter"
              aria-label={t("Size of the letters")}
              value={style?.fontSizePt ?? ""}
              onChange={({ target }) =>
                editor.setFontSize(Number(target.value))
              }
            >
              {[...new Set([style?.fontSizePt ?? "", ...sizes])].map((size) => (
                <option key={size} value={size}>
                  {size || "–"}
                </option>
              ))}
            </select>
          </ToolGroup>
          <ToolGroup>
            <Tool
              label={t("Bold")}
              pressed={style?.bold}
              run={editor.toggleBold}
            >
              <b>B</b>
            </Tool>
            <Tool
              label={t("Italic")}
              pressed={style?.italic}
              run={editor.toggleItalic}
            >
              <i>I</i>
            </Tool>
            <Tool
              label={t("Underline")}
              pressed={Boolean(style?.underline)}
              run={editor.toggleUnderline}
            >
              <u>U</u>
            </Tool>
            <label className="reader-color" title={t("Color of the text")}>
              <span className="visually-hidden">{t("Color of the text")}</span>
              <input
                type="color"
                value={
                  /^#[\da-f]{6}$/i.exec(style?.color ?? "")?.[0] ?? "#17181b"
                }
                onChange={({ target }) => editor.setTextColor(target.value)}
              />
            </label>
          </ToolGroup>
          <ToolGroup>
            {align("left", t("Align left"), "M4 5h12M4 9h8M4 13h12M4 17h6")}
            {align("center", t("Center"), "M4 5h12M6 9h8M4 13h12M7 17h6")}
            {align("right", t("Align right"), "M4 5h12M8 9h8M4 13h12M10 17h6")}
          </ToolGroup>
          <ToolGroup>
            <Tool
              label={t("List with dots")}
              pressed={editor.hasUnorderedList}
              run={() => editor.toggleList("unordered")}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M4 5.5h.01M4 10h.01M4 14.5h.01M8 5.5h8M8 10h8M8 14.5h8" />
              </svg>
            </Tool>
            <Tool
              label={t("Numbered list")}
              pressed={editor.hasOrderedList}
              run={() => editor.toggleList("ordered")}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M3 4.5l1.2-.8V8M3 12.2h2l-2 3.3h2.2M8.5 5.5H16M8.5 14H16" />
              </svg>
            </Tool>
            <Tool label={t("Insert a table")} run={editor.insertTable}>
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M3.5 4.5h13v11h-13zM3.5 8.5h13M3.5 12h13M8 4.5v11M12.5 4.5v11" />
              </svg>
            </Tool>
            <label
              className="reader-pick square bare"
              title={t("Insert a picture")}
            >
              <span className="visually-hidden">{t("Insert a picture")}</span>
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M3.5 4.5h13v11h-13zM3.5 13l4-4 3.5 3.5 2-2 3.5 3.5M12.5 7.5h.01" />
              </svg>
              <input
                type="file"
                className="visually-hidden"
                accept=".png,.jpg,.jpeg"
                onChange={({ target }) => {
                  const picture = target.files?.[0];
                  target.value = "";
                  if (picture) void editor.insertImageFile(picture);
                }}
              />
            </label>
          </ToolGroup>
        </Tools>
      )}
      <div className="reader-scroll" data-kind="word">
        {!loaded && (
          <p role="status" className="loading">
            {t("Opening the file…")}
          </p>
        )}
        <DocxEditorViewer
          editor={editor}
          mode={writes ? "edit" : "read-only"}
          defaultZoom="automatic"
        />
      </div>
      {editor.totalPages > 0 && (
        <p className="reader-count" role="status">
          {t("Page {page} of {pages}", {
            page: Math.max(1, editor.currentPage),
            pages: editor.totalPages,
          })}
        </p>
      )}
    </div>
  );
}
