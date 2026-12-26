import { useState } from "react";
import { t } from "../text";

/** A secret address that the reader copies once. It never enters the page address. */
export function LinkBox({ url }: { url: string }) {
  const [copied, setCopied] = useState("");
  return (
    <div className="with-button invite-form">
      <label className="field">
        {t("Link to send")}
        <input
          className="input"
          readOnly
          value={url}
          onFocus={({ target }) => target.select()}
        />
      </label>
      <button
        type="button"
        className="button"
        onClick={() =>
          void navigator.clipboard.writeText(url).then(
            () => setCopied(t("Link copied.")),
            () => setCopied(t("Select the link and copy it.")),
          )
        }
      >
        {t("Copy the link")}
      </button>
      <p role="status">{copied}</p>
    </div>
  );
}
