"use client";

import {
  useXlsxViewerController,
  XlsxViewer,
  type XlsxCellStyleInput,
} from "@extend-ai/react-xlsx";
import { useEffect, useId, useRef, useState } from "react";
import { language, t } from "../../text";
import { IconButton } from "../form-parts";
import { useDark } from "../theme-choice";
import type { PageProps } from "./engine";
import { Tool, Tools, ToolGroup } from "./tools";

/** The cell or the formula that is selected, written in a line of its own. */
function FormulaLine({
  address,
  value,
  editable,
  write,
}: {
  address: string;
  value: string;
  editable: boolean;
  write: (value: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  return (
    <form
      className="reader-formula"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft !== value) write(draft);
      }}
    >
      <label htmlFor={id}>{address || "–"}</label>
      <input
        id={id}
        className="input"
        value={draft}
        readOnly={!editable || !address}
        spellCheck={false}
        placeholder={t("Value or formula")}
        aria-label={t("Content of the cell {cell}", { cell: address || "–" })}
        onChange={({ target }) => setDraft(target.value)}
        onBlur={() => {
          if (draft !== value) write(draft);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          setDraft(value);
        }}
      />
    </form>
  );
}

/** A workbook with its sheets, formulas and charts. */
export default function SheetPage({
  data,
  filename,
  editable,
  engine,
  changed,
  failed,
}: PageProps) {
  const dark = useDark();
  const book = useXlsxViewerController({
    file: data,
    fileName: filename,
    locale: language(),
    readOnly: !editable,
  });
  const latest = useRef({ book, changed, failed });
  useEffect(() => {
    latest.current = { book, changed, failed };
  });
  useEffect(() => {
    engine.current = {
      bytes: async () => {
        const bytes = await latest.current.book.getXlsxBytes();
        if (!bytes) throw new Error("The workbook is not ready.");
        return bytes;
      },
    };
    return () => {
      engine.current = null;
    };
  }, [engine]);
  const { error, canUndo, canRedo, revision } = book;
  useEffect(() => {
    if (error) latest.current.failed();
  }, [error]);
  const touched = canUndo || canRedo;
  useEffect(() => {
    if (touched) latest.current.changed();
  }, [touched, revision]);
  const address = book.selectedRangeAddress ?? book.activeCellAddress ?? "";
  const written = book.selectedFormula || book.selectedValue;
  const paint = (style: XlsxCellStyleInput) => () =>
    book.setSelectedCellStyle(style);
  return (
    <div className="reader-office">
      <Tools label={t("Tools of the sheet")}>
        {editable && (
          <>
            <ToolGroup>
              <IconButton
                icon="undo"
                label={t("Undo")}
                disabled={!canUndo}
                onClick={book.undo}
              />
              <IconButton
                icon="redo"
                label={t("Redo")}
                disabled={!canRedo}
                onClick={book.redo}
              />
            </ToolGroup>
            <ToolGroup>
              <Tool
                label={t("Bold")}
                disabled={!address}
                run={paint({ font: { bold: true } })}
              >
                <b>B</b>
              </Tool>
              <Tool
                label={t("Italic")}
                disabled={!address}
                run={paint({ font: { italic: true } })}
              >
                <i>I</i>
              </Tool>
              <Tool
                label={t("As an amount")}
                disabled={!address}
                run={paint({
                  numberFormat: {
                    formatType: "custom",
                    formatString: "#,##0.00",
                  },
                })}
              >
                €
              </Tool>
              <Tool
                label={t("As a percentage")}
                disabled={!address}
                run={paint({
                  numberFormat: { formatType: "custom", formatString: "0%" },
                })}
              >
                %
              </Tool>
              <label className="reader-color" title={t("Color of the cell")}>
                <span className="visually-hidden">
                  {t("Color of the cell")}
                </span>
                <input
                  type="color"
                  defaultValue="#ffcc14"
                  onChange={({ target }) =>
                    book.setSelectedCellStyle({
                      fill: {
                        fillType: "solid",
                        color: { colorType: "rgb", hex: target.value.slice(1) },
                      },
                    })
                  }
                />
              </label>
            </ToolGroup>
            <ToolGroup>
              <Tool
                label={t("Merge the cells")}
                disabled={!address.includes(":")}
                run={() => book.mergeSelection()}
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M3.5 5h13v10h-13zM6 10h8M8 8l-2 2 2 2M12 8l2 2-2 2" />
                </svg>
              </Tool>
              <Tool label={t("Add a sheet")} run={() => book.addSheet()}>
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M4 3.5h12v13H4zM10 7v6M7 10h6" />
                </svg>
              </Tool>
            </ToolGroup>
          </>
        )}
        <FormulaLine
          key={address + "\n" + written}
          address={address}
          value={written}
          editable={editable}
          write={(value) => {
            if (value.startsWith("=")) book.setSelectedFormula(value);
            else book.setSelectedCellValue(value);
          }}
        />
        <ToolGroup>
          <IconButton
            icon="minus"
            label={t("Smaller")}
            disabled={!book.canZoomOut}
            onClick={book.zoomOut}
          />
          <span className="reader-zoom">{Math.round(book.zoomScale)}%</span>
          <IconButton
            icon="plus"
            label={t("Larger")}
            disabled={!book.canZoomIn}
            onClick={book.zoomIn}
          />
        </ToolGroup>
      </Tools>
      <XlsxViewer
        className="reader-sheet"
        controller={book}
        height="100%"
        isDark={dark}
        readOnly={!editable}
        rounded={false}
        showDefaultToolbar={false}
        selectionColor={dark ? "#f2f2ef" : "#17181b"}
        selectionFillColor={
          dark ? "rgb(242 242 239 / 14%)" : "rgb(23 24 27 / 8%)"
        }
      />
      {book.tabs.length > 1 && (
        <div className="reader-tabs" role="group" aria-label={t("Sheets")}>
          {book.tabs.map((tab, index) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={index === book.activeTabIndex}
              onClick={() => book.setActiveTabIndex(index)}
            >
              {tab.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
