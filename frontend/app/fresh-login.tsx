import { useEffect, useState } from "react";
import { request } from "./model";
import { rememberReturn } from "./sign-in";

export function FreshLogin({
  confirmed,
  membership = false,
  bindSession = false,
  newTab = false,
  description,
  beforeRedirect,
}: {
  confirmed: () => void;
  membership?: boolean;
  bindSession?: boolean;
  newTab?: boolean;
  description?: string;
  beforeRedirect?: () => void;
}) {
  const [error, setError] = useState("");
  const [localMode, setLocalMode] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loginPath =
    "/api/v1/auth/login?fresh=1" +
    (membership ? "&membership=1" : "") +
    (bindSession || newTab ? "&bind=1" : "");
  useEffect(() => {
    if (!newTab) return;
    const controller = new AbortController();
    void request<{ local: boolean }>("auth/mode", {
      signal: controller.signal,
    }).then(
      ({ local }) => {
        if (!controller.signal.aborted) setLocalMode(local);
      },
      () => {
        if (!controller.signal.aborted)
          setError("Impossibile avviare la verifica dell’accesso.");
      },
    );
    return () => controller.abort();
  }, [newTab, attempt]);

  async function confirm() {
    setError("");
    try {
      const local =
        localMode ?? (await request<{ local: boolean }>("auth/mode")).local;
      if (!local) {
        beforeRedirect?.();
        rememberReturn();
        location.assign(loginPath);
        return;
      }
      await request("auth/local/confirm", { method: "POST" });
      confirmed();
    } catch {
      setError("Conferma dell’accesso non riuscita.");
    }
  }
  return (
    <div>
      <p>
        {description ??
          (newTab
            ? "Per condividere l’attività serve un accesso recente. Dopo la conferma, torna al modulo e scegli Crea attività."
            : membership
              ? "Per proseguire, conferma l’accesso con autenticazione a più fattori."
              : "Per modificare i permessi o le assegnazioni serve un accesso recente.")}
      </p>
      {newTab && localMode === false ? (
        <a
          className="secondary"
          href={loginPath}
          target="_blank"
          rel="noopener"
        >
          Conferma accesso in una nuova scheda
        </a>
      ) : !newTab || localMode === true ? (
        <button className="secondary" type="button" onClick={confirm}>
          Conferma accesso
        </button>
      ) : !error ? (
        <p role="status">Caricamento della verifica dell’accesso…</p>
      ) : null}
      {error && (
        <p role="alert">
          {error}{" "}
          {newTab && localMode === null && (
            <button
              type="button"
              onClick={() => {
                setError("");
                setAttempt((value) => value + 1);
              }}
            >
              Riprova
            </button>
          )}
        </p>
      )}
    </div>
  );
}
