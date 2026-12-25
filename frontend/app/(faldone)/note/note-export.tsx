import { useState } from "react";
import { request } from "../../model";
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
      <h3>Porta fuori</h3>
      <div className="actions">
        {(
          [
            ["print", "Stampa o salva in PDF"],
            ["markdown", "Scarica in Markdown"],
            ["html", "Scarica in HTML"],
          ] as const
        ).map(([format, label]) => (
          <button
            key={format}
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void take(format)}
          >
            {label}
          </button>
        ))}
      </div>
      <Problem>{problem}</Problem>
      {printed && (
        <iframe
          key={printed.key}
          title="Copia da stampare"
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
