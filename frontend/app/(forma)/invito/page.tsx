"use client";

import { useEffect, useState } from "react";
import { ApiError, request } from "../../model";

export default function InvitationEntry() {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const candidate = location.hash.slice(1);
    if (/^[0-9a-f]{64}$/.test(candidate)) setToken(candidate);
    if (location.hash) history.replaceState(null, "", location.pathname);
    setReady(true);
  }, []);

  async function accept() {
    setBusy(true);
    setError("");
    try {
      const { authorizationUrl } = await request<{ authorizationUrl: string }>(
        "auth/invitation",
        {
          method: "POST",
          body: JSON.stringify({ token }),
        },
      );
      location.assign(authorizationUrl);
    } catch (reason) {
      setBusy(false);
      setError(
        reason instanceof ApiError && reason.status === 403
          ? "Questo invito è scaduto o non è più disponibile."
          : "Accesso tramite invito non disponibile.",
      );
    }
  }
  return (
    <main className="entry">
      <h1>Invito al workspace</h1>
      {!ready ? (
        <p role="status">Caricamento invito…</p>
      ) : token ? (
        <>
          <p>Accedi con l’indirizzo email a cui è destinato l’invito.</p>
          <p>
            Se devi ancora configurare il tuo account, segui prima le istruzioni
            ricevute dal servizio di accesso.
          </p>
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={() => void accept()}
          >
            Accedi per accettare
          </button>
        </>
      ) : (
        <p role="alert">Apri il link di invito completo.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
