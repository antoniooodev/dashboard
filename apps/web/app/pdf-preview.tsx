import { useEffect, useRef, useState } from "react";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist";

export function PdfPreview({
  href,
  filename,
}: {
  href: string;
  filename: string;
}) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let loading: PDFDocumentLoadingTask | undefined;
    void (async () => {
      try {
        const pdf = await import("pdfjs-dist");
        if (!active) return;
        pdf.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/build/pdf.worker.min.mjs",
          import.meta.url,
        ).href;
        // Storage verifies the whole object and serves it as an attachment.
        loading = pdf.getDocument({
          url: href,
          disableRange: true,
          maxImageSize: 16_000_000,
          enableXfa: false,
        });
        const result = await loading.promise;
        if (active) setDocument(result);
      } catch {
        if (active) setFailed(true);
      }
    })();

    return () => {
      active = false;
      void loading?.destroy().catch(() => undefined);
    };
  }, [href]);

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
  const [page, setPage] = useState(1);
  const [rendered, setRendered] = useState(0);
  const [failedPage, setFailedPage] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let active = true;
    let rendering: RenderTask | undefined;
    void (async () => {
      try {
        const source = await document.getPage(page);
        const output = canvas.current;
        if (!active || !output) return;
        const size = source.getViewport({ scale: 1 });
        const scale = Math.min(2, 960 / Math.max(size.width, size.height));
        const viewport = source.getViewport({ scale });
        output.width = Math.ceil(viewport.width);
        output.height = Math.ceil(viewport.height);
        rendering = source.render({
          canvas: output,
          viewport,
          // Render the page without document annotations or form widgets.
          annotationMode: 0,
        });
        await rendering.promise;
        if (active) setRendered(page);
      } catch {
        if (active) setFailedPage(page);
      }
    })();

    return () => {
      active = false;
      rendering?.cancel();
    };
  }, [document, page]);

  const label = `Pagina ${page} di ${document.numPages}`;
  return (
    <>
      <canvas
        ref={canvas}
        hidden={rendered !== page}
        role="img"
        aria-label={label}
      />
      {rendered !== page && (
        <p role="status">
          {failedPage === page
            ? "Anteprima della pagina non disponibile."
            : "Caricamento pagina…"}
        </p>
      )}
      {document.numPages > 1 && (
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
            aria-disabled={page === document.numPages}
            onClick={() => page < document.numPages && setPage(page + 1)}
          >
            Pagina successiva
          </button>
        </div>
      )}
    </>
  );
}
