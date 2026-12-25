import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useState } from "react";
import { ApiError } from "../../model";
import { usePdfDocument, usePdfPages } from "../../use-pdf-preview";

function PdfPages({ document }: { document: PDFDocumentProxy }) {
  const { canvas, page, pages, ready, failed, setPage } = usePdfPages(document);
  const label = `Pagina ${page} di ${pages}`;
  return (
    <>
      <canvas ref={canvas} role="img" aria-label={label} hidden={!ready} />
      {!ready && (
        <p role="status">
          {failed ? "Questa pagina non si può mostrare." : "Carico la pagina…"}
        </p>
      )}
      {pages > 1 && (
        <div className="actions">
          <button
            type="button"
            className="button"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            Indietro
          </button>
          <button
            type="button"
            className="button"
            disabled={page === pages}
            onClick={() => setPage(page + 1)}
          >
            Avanti
          </button>
          <p role="status">{label}</p>
        </div>
      )}
    </>
  );
}

function PdfPreview({ href }: { href: string }) {
  const { document, failed } = usePdfDocument(href);
  if (document) return <PdfPages document={document} />;
  return (
    <p role="status">
      {failed ? "L’anteprima non è disponibile." : "Carico l’anteprima…"}
    </p>
  );
}

/** The service sends files as downloads, so the page reads them itself. */
function DirectPreview({ href, image }: { href: string; image: boolean }) {
  const [content, setContent] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let url = "";
    fetch(href, { cache: "no-store", signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new ApiError(response.status);
        if (!image) return setContent((await response.text()).slice(0, 20000));
        url = URL.createObjectURL(await response.blob());
        if (abort.signal.aborted) URL.revokeObjectURL(url);
        else setContent(url);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [href, image]);
  if (content === null)
    return (
      <p role="status">
        {failed ? "L’anteprima non è disponibile." : "Carico l’anteprima…"}
      </p>
    );
  return image ? (
    // The address is a local copy, which the image optimizer cannot read.
    <img src={content} alt="Anteprima" />
  ) : (
    <pre>{content}</pre>
  );
}

/** Shows a stored file. A new revision needs a new key. */
export function FilePreview({
  href,
  filename,
}: {
  href: string;
  filename: string;
}) {
  const extension = filename.split(".").at(-1)!.toLowerCase();
  return (
    <div className="file-preview">
      {extension === "pdf" ? (
        <PdfPreview href={href} />
      ) : (
        <DirectPreview href={href} image={extension === "png"} />
      )}
    </div>
  );
}
