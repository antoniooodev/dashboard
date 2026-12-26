import { useState } from "react";
import { request } from "../../model";
import { t } from "../../text";
import { FileMark, IconButton } from "../form-parts";
import { Problem } from "../sheet";
import { useAction } from "../workspace";

type Exported = { filename: string } & (
  { markdown: string } | { html: string }
);

/** Saves the note as a file, or prints it, which can also make a PDF. */
export function NoteExport({
  path,
  settle,
}: {
  path: string;
  settle: () => Promise<void>;
}) {
  const [printed, setPrinted] = useState<{ html: string; key: number } | null>(
    null,
  );
  const { run, busy, problem } = useAction(() => undefined);
  async function take(format: "markdown" | "html" | "print") {
    await settle();
    const taken = await run(() =>
      request<Exported>(
        `${path}/export?format=${format === "markdown" ? format : "html"}`,
      ),
    );
    if (!taken) return;
    const { value } = taken;
    if (format === "print" && "html" in value)
      return setPrinted({ html: value.html, key: Date.now() });
    const url = URL.createObjectURL(
      new Blob(["html" in value ? value.html : value.markdown], {
        type: `text/${format};charset=utf-8`,
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = value.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section>
      <h3>{t("Export")}</h3>
      <ul className="settings-list">
        {(
          [
            [
              "print",
              ".pdf",
              t("Print or save as PDF"),
              t("As you see it, with the title"),
            ],
            [
              "markdown",
              ".md",
              t("Download as Markdown"),
              t("For another text editor"),
            ],
            ["html", ".html", t("Download as HTML"), t("For a web page")],
          ] as const
        ).map(([format, extension, label, use]) => (
          <li key={format}>
            <FileMark name={t("note") + extension} />
            <div>
              <strong>{label}</strong>
              <span>{use}</span>
            </div>
            <IconButton
              icon="download"
              label={label}
              disabled={busy}
              onClick={() => void take(format)}
            />
          </li>
        ))}
      </ul>
      <Problem>{problem}</Problem>
      {printed && (
        <iframe
          key={printed.key}
          title={t("Copy to print")}
          hidden
          // The copy cannot run scripts.
          sandbox="allow-same-origin allow-modals"
          srcDoc={printed.html}
          onLoad={({ currentTarget }) => currentTarget.contentWindow?.print()}
        />
      )}
    </section>
  );
}
