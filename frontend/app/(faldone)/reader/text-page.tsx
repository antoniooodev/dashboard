"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../text";
import { MarkdownPage } from "../documenti/markdown-page";
import { decode, parseCsv } from "../magazzino/csv";
import type { PageProps } from "./engine";
import { Tools, ToolGroup } from "./tools";

const rowLimit = 1000;

function Table({ text }: { text: string }) {
  const { heads, rows } = useMemo(() => parseCsv(text), [text]);
  return (
    <>
      <table className="reader-table">
        <thead>
          <tr>
            {heads.map((head, index) => (
              <th key={index} scope="col">
                {head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, rowLimit).map((row, index) => (
            <tr key={index}>
              {row.map((cell, column) => (
                <td key={column}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > rowLimit && (
        <p className="quiet">
          {t("You see the first {count} rows.", { count: rowLimit })}
        </p>
      )}
    </>
  );
}

/** Text that is written as it is. Markdown and tables also show set. */
export default function TextPage({
  data,
  filename,
  editable,
  engine,
  changed,
}: PageProps) {
  const table = /\.csv$/i.test(filename);
  const set = table || /\.md$/i.test(filename);
  const [text, setText] = useState(() => decode(data));
  const [plain, setPlain] = useState(!set);
  const written = useRef(text);
  useEffect(() => {
    engine.current = {
      bytes: async () => new TextEncoder().encode(written.current),
    };
    return () => {
      engine.current = null;
    };
  }, [engine]);
  return (
    <div className="reader-office">
      {set && (
        <Tools label={t("How it shows")}>
          <ToolGroup>
            <div
              className="choices track"
              role="group"
              aria-label={t("How it shows")}
            >
              <button
                type="button"
                aria-pressed={!plain}
                onClick={() => setPlain(false)}
              >
                {table ? t("Table") : t("Page")}
              </button>
              <button
                type="button"
                aria-pressed={plain}
                onClick={() => setPlain(true)}
              >
                {t("Text")}
              </button>
            </div>
          </ToolGroup>
        </Tools>
      )}
      <div className="reader-scroll" data-kind="text">
        {plain ? (
          <textarea
            className="reader-paper"
            aria-label={t("Text of the file")}
            spellCheck
            readOnly={!editable}
            value={text}
            onChange={({ target }) => {
              written.current = target.value;
              setText(target.value);
              changed();
            }}
          />
        ) : table ? (
          <Table text={text} />
        ) : (
          <MarkdownPage markdown={text} whole />
        )}
      </div>
    </div>
  );
}
