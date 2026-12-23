import type { PDFDocumentProxy } from "pdfjs-dist";
import { usePdfDocument, usePdfPages } from "./use-pdf-preview";

export function PdfPreview({
  href,
  filename,
}: {
  href: string;
  filename: string;
}) {
  const { document, failed } = usePdfDocument(href);

  return (
    <>
      {failed ? (
        <p role="status">Anteprima non disponibile.</p>
      ) : document ? (
        <PdfPages document={document} />
      ) : (
        <p role="status">Caricamento anteprima…</p>
      )}
      <a className="secondary" href={href} download={filename}>
        Scarica PDF
      </a>
    </>
  );
}

function PdfPages({ document }: { document: PDFDocumentProxy }) {
  const { canvas, page, pages, ready, failed, setPage } = usePdfPages(document);
  const label = `Pagina ${page} di ${pages}`;
  return (
    <>
      <canvas ref={canvas} hidden={!ready} role="img" aria-label={label} />
      {!ready && (
        <p role="status">
          {failed
            ? "Anteprima della pagina non disponibile."
            : "Caricamento pagina…"}
        </p>
      )}
      {pages > 1 && (
        <div className="file-preview-pages">
          <button
            type="button"
            className="secondary"
            aria-disabled={page === 1}
            onClick={() => page > 1 && setPage(page - 1)}
          >
            Pagina precedente
          </button>
          <span role="status">{label}</span>
          <button
            type="button"
            className="secondary"
            aria-disabled={page === pages}
            onClick={() => page < pages && setPage(page + 1)}
          >
            Pagina successiva
          </button>
        </div>
      )}
    </>
  );
}
