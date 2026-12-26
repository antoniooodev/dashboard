"use client";

import { useState } from "react";
import { ApiError, request } from "../../model";
import { t } from "../../text";
import { LanguageChoice } from "../language-choice";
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
          ? t(
              "This invitation has expired or is no longer available. Ask the person who invited you for another one.",
            )
          : t("Couldn’t open the sign-in. Try again."),
      );
    }
  }
  return (
    <main className="notice-page">
      <h1>{t("You’ve been invited to a workspace")}</h1>
      {token === undefined ? (
        <p role="status">{t("Reading the invitation…")}</p>
      ) : token ? (
        <>
          <p>
            {t("Sign in with the email address that received the invitation.")}
          </p>
          <p>
            {t(
              "If you don’t have an account yet, first follow the instructions from the sign-in service.",
            )}
          </p>
          <button
            type="button"
            className="button primary large"
            disabled={busy}
            onClick={() => void accept()}
          >
            {t("Sign in to accept")}
          </button>
        </>
      ) : (
        <p role="alert">
          {t(
            "The link isn’t complete. Open it again from the message you received.",
          )}
        </p>
      )}
      <Problem>{problem}</Problem>
      <LanguageChoice secret={token} />
    </main>
  );
}
