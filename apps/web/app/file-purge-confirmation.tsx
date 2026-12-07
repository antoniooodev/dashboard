import { useEffect, useRef } from "react";

export function FilePurgeConfirmation({
  filename,
  busy,
  cancel,
  purge,
}: {
  filename: string;
  busy: boolean;
  cancel: () => void;
  purge: () => void;
}) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelButton.current?.focus(), []);
  return (
    <fieldset>
      <legend>Eliminare definitivamente {filename}?</legend>
      <p>Dopo l’eliminazione il file non sarà più recuperabile dal cestino.</p>
      <button type="button" className="danger" disabled={busy} onClick={purge}>
        Elimina definitivamente
      </button>
      <button
        type="button"
        className="secondary"
        ref={cancelButton}
        disabled={busy}
        onClick={cancel}
      >
        Annulla
      </button>
    </fieldset>
  );
}
