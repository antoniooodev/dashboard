import { useState } from "react";
import { ApiError, request } from "./model";
import { PopoverButton } from "./menu";
import { FreshLogin } from "./project-team";

export function ChatMessageModeration({
  sequence,
  path,
  prefix,
  expire,
  removed,
}: {
  sequence: number;
  path: string;
  prefix: string;
  expire: () => void;
  removed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request(
        path + "/messages/" + sequence + "/moderation",
        { method: "PUT" },
        prefix,
      );
      removed();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
      else setError("Impossibile rimuovere il messaggio dal canale.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PopoverButton
      label="Rimuovi messaggio dal canale"
      placement="top-end"
      content={(close) => (
        <div>
          <p>
            Il testo sparirà dalla cronologia, dalla ricerca e dalle notifiche.
          </p>
          <div className="toolbar">
            <button
              type="button"
              className="secondary"
              onClick={() => close()}
              disabled={busy}
            >
              Annulla
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => void remove()}
              disabled={busy}
            >
              {fresh ? "Riprova dopo la conferma" : "Rimuovi dal canale"}
            </button>
          </div>
          {fresh && (
            <FreshLogin
              membership
              newTab
              description="Conferma l’accesso per completare la moderazione del canale."
              confirmed={() => void remove()}
            />
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    >
      Modera<span className="visually-hidden"> messaggio {sequence}</span>
    </PopoverButton>
  );
}
