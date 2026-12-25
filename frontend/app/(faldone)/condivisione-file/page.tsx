"use client";

import { useState } from "react";
import { useLinkSecret } from "../link-secret";
import { Problem } from "../sheet";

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

/** Downloads one file from a link, without an account. */
export default function SharedFilePage() {
  const secret = useLinkSecret(link);
  const [, workspace, token] = link.exec(secret ?? "") ?? [];
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  const [problem, setProblem] = useState("");

  async function download() {
    setBusy(true);
    setSaved("");
    setProblem("");
    try {
      const response = await fetch("/api/v1/storage/shared-download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "omit",
        cache: "no-store",
        body: JSON.stringify({ workspace, token }),
      });
      if (!response.ok) {
        setProblem(
          response.status === 404
            ? "Questo link è scaduto o non è più disponibile. Chiedine un altro a chi te l’ha mandato."
            : "Non riesco a scaricare il file. Riprova.",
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
      setSaved(anchor.download);
    } catch {
      setProblem("Non riesco a scaricare il file. Riprova.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="notice-page">
      <h1>Un file per te</h1>
      {secret === undefined ? (
        <p role="status">Leggo il link…</p>
      ) : secret ? (
        <>
          <p>
            Chi ha questo link può scaricare il file finché non scade. Aprilo
            solo se conosci chi te l’ha mandato.
          </p>
          <button
            type="button"
            className="button primary large"
            disabled={busy}
            onClick={() => void download()}
          >
            {busy ? "Scarico…" : "Scarica file"}
          </button>
        </>
      ) : (
        <p role="alert">
          Il link non è completo. Aprilo di nuovo dal messaggio che hai
          ricevuto.
        </p>
      )}
      <div role="status">{saved && <p>Hai scaricato {saved}.</p>}</div>
      <Problem>{problem}</Problem>
    </main>
  );
}
