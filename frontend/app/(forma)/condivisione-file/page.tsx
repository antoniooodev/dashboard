"use client";

import { useEffect, useState } from "react";

const link = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([0-9a-f]{64})$/;

function filename(disposition: string) {
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (extended) {
    try {
      return decodeURIComponent(extended);
    } catch {
      return "file";
    }
  }
  // Simple names arrive without quotes.
  const [, quoted, simple] =
    /filename=(?:"([^"]+)"|([^;\s]+))/i.exec(disposition) ?? [];
  return quoted ?? simple ?? "file";
}

export default function SharedFile() {
  const [access, setAccess] = useState<{
    workspace: string;
    token: string;
  } | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const candidate = link.exec(location.hash.slice(1));
    if (candidate) setAccess({ workspace: candidate[1], token: candidate[2] });
    if (location.hash) history.replaceState(null, "", location.pathname);
    setReady(true);
  }, []);

  async function download() {
    if (!access) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/storage/shared-download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        cache: "no-store",
        body: JSON.stringify(access),
      });
      if (!response.ok) {
        setError(
          response.status === 404
            ? "Questo link è scaduto o non è più disponibile."
            : "Download non disponibile. Riprova.",
        );
        return;
      }
      const target = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = target;
      anchor.download = filename(
        response.headers.get("content-disposition") ?? "",
      );
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(target), 1000);
    } catch {
      setError("Download non disponibile. Riprova.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="entry">
      <h1>File condiviso</h1>
      {!ready ? (
        <p role="status">Caricamento…</p>
      ) : access ? (
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void download()}
        >
          Scarica file
        </button>
      ) : (
        <p role="alert">Apri il link di condivisione completo.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
