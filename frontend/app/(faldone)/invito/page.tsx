"use client";

import { useState } from "react";
import { ApiError, request } from "../../model";
import { useLinkSecret } from "../link-secret";
import { Problem } from "../sheet";

const invitation = /^[0-9a-f]{64}$/;

/** Opens an invitation to a workspace. The sign-in service does the rest. */
export default function InvitationPage() {
  const token = useLinkSecret(invitation);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function accept() {
    setBusy(true);
    setProblem("");
    try {
      const { authorizationUrl } = await request<{ authorizationUrl: string }>(
        "auth/invitation",
        { method: "POST", body: JSON.stringify({ token }) },
      );
      location.assign(authorizationUrl);
    } catch (reason) {
      setBusy(false);
      setProblem(
        reason instanceof ApiError && reason.status === 403
          ? "Questo invito è scaduto o non è più disponibile. Chiedine un altro a chi ti ha invitato."
          : "Non riesco ad aprire l’accesso. Riprova.",
      );
    }
  }
  return (
    <main className="notice-page">
      <h1>Ti hanno invitato in un workspace</h1>
      {token === undefined ? (
        <p role="status">Leggo l’invito…</p>
      ) : token ? (
        <>
          <p>Accedi con l’indirizzo email a cui è arrivato l’invito.</p>
          <p>
            Se non hai ancora un account, segui prima le istruzioni ricevute dal
            servizio di accesso.
          </p>
          <button
            type="button"
            className="button primary large"
            disabled={busy}
            onClick={() => void accept()}
          >
            Accedi per accettare
          </button>
        </>
      ) : (
        <p role="alert">
          Il link non è completo. Aprilo di nuovo dal messaggio che hai
          ricevuto.
        </p>
      )}
      <Problem>{problem}</Problem>
    </main>
  );
}
