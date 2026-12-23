import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type Settings = { revision: number; has_logo: boolean };

function readPng(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(new Error("Cannot read logo"));
    reader.readAsDataURL(file);
  });
}

export function WorkspaceLogoSettings({ path }: { path: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    request<Settings>(path, { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) setSettings(result);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 428) setFresh(true);
        else setError("Impossibile caricare le impostazioni del logo.");
      },
    );
    return () => abort.abort();
  }, [path, attempt]);

  function reload() {
    setSettings(null);
    setFresh(false);
    setError("");
    setAttempt((n) => n + 1);
  }

  async function save(removing = false) {
    if (!settings || busy) return;
    const selected = file.current?.files?.[0];
    if (
      !removing &&
      (!selected || selected.size < 1 || selected.size > 65536)
    ) {
      setError("Scegli un file PNG di massimo 64 KiB.");
      return;
    }
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const current = await request<Settings>(path, {
        method: "PUT",
        body: JSON.stringify({
          revision: settings.revision,
          png: selected && !removing ? await readPng(selected) : null,
        }),
      });
      setSettings(current);
      if (file.current) file.current.value = "";
      setNotice(removing ? "Logo rimosso." : "Logo del workspace aggiornato.");
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 428 || status === 409) {
        setSettings(null);
        if (status === 428) setFresh(true);
        else setError("Il logo è cambiato. Ricarica le impostazioni.");
      } else if (status === 400) {
        setError("Scegli un PNG valido di massimo 512 × 512 pixel.");
      } else if (status === 503)
        setError("La scansione del logo è temporaneamente indisponibile.");
      else setError("Impossibile salvare il logo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label="Logo del workspace"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={busy || !settings}>
        <legend>Logo del workspace</legend>
        <label>
          File PNG{" "}
          <input ref={file} type="file" accept=".png,image/png" required />
        </label>
        <small>
          Massimo 512 × 512 pixel e 64 KiB. Il logo è visibile ai membri del
          workspace.
        </small>
        <button type="submit" className="secondary">
          Carica logo
        </button>
        {settings?.has_logo && (
          <button
            type="button"
            className="secondary"
            onClick={() => void save(true)}
          >
            Rimuovi logo
          </button>
        )}
      </fieldset>
      {fresh && (
        <FreshLogin
          membership
          newTab
          confirmed={reload}
          description="Conferma l’accesso per modificare il logo."
        />
      )}
      {(fresh || error) && !settings && (
        <button type="button" className="secondary" onClick={reload}>
          Ricarica logo
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
