import { useState } from "react";

/** A secret address that the reader copies once. It never enters the page address. */
export function LinkBox({ url }: { url: string }) {
  const [copied, setCopied] = useState("");
  return (
    <div className="with-button invite-form">
      <label className="field">
        Link da mandare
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
            () => setCopied("Link copiato."),
            () => setCopied("Seleziona il link e copialo."),
          )
        }
      >
        Copia il link
      </button>
      <p role="status">{copied}</p>
    </div>
  );
}
