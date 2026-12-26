"use client";

import { useState } from "react";
import { t } from "../../text";
import { LanguageChoice } from "../language-choice";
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
            ? t(
                "This link has expired or is no longer available. Ask the person who sent it for another one.",
              )
            : t("Couldn’t download the file. Try again."),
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
      setProblem(t("Couldn’t download the file. Try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="notice-page">
      <h1>{t("A file for you")}</h1>
      {secret === undefined ? (
        <p role="status">{t("Reading the link…")}</p>
      ) : secret ? (
        <>
          <p>
            {t(
              "Anyone with this link can download the file until it expires. Open it only if you know who sent it.",
            )}
          </p>
          <button
            type="button"
            className="button primary large"
            disabled={busy}
            onClick={() => void download()}
          >
            {busy ? t("Downloading…") : t("Download file")}
          </button>
        </>
      ) : (
        <p role="alert">
          {t(
            "The link isn’t complete. Open it again from the message you received.",
          )}
        </p>
      )}
      <div role="status">
        {saved && <p>{t("You downloaded {saved}.", { saved })}</p>}
      </div>
      <Problem>{problem}</Problem>
      <LanguageChoice secret={secret} />
    </main>
  );
}
