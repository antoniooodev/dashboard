import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useState } from "react";
import { ApiError } from "../../model";
import { t } from "../../text";
import { IconButton } from "../form-parts";
import { usePdfDocument, usePdfPages } from "../../use-pdf-preview";

function PdfPages({ document }: { document: PDFDocumentProxy }) {
  const { canvas, page, pages, ready, failed, setPage } = usePdfPages(document);
  const label = t("Page {page} of {pages}", { page, pages });
  return (
    <>
      <canvas ref={canvas} role="img" aria-label={label} hidden={!ready} />
      {!ready && (
        <p role="status">
          {failed ? t("This page can’t be shown.") : t("Loading the page…")}
        </p>
      )}
      {pages > 1 && (
        <div className="file-pages">
          <IconButton
            icon="back"
            label={t("Back")}
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          />
          <p role="status">{label}</p>
          <IconButton
            icon="forward"
            label={t("Next")}
            disabled={page === pages}
            onClick={() => setPage(page + 1)}
          />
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
      {failed ? t("The preview isn’t available.") : t("Loading the preview…")}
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
        {failed ? t("The preview isn’t available.") : t("Loading the preview…")}
      </p>
    );
  return image ? (
    // The address is a local copy, which the image optimizer cannot read.
    <img src={content} alt={t("Preview")} />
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
        <DirectPreview href={href} image={/^(png|jpe?g)$/.test(extension)} />
      )}
    </div>
  );
}
