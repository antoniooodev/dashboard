"use client";

import { useEffect, useState } from "react";
import { ApiError, localEventDay, request } from "../../model";
import { t } from "../../text";
import { Solid } from "../art";
import {
  Door,
  InvitationField,
  invitationSecret,
  MarkScene,
  SolidScene,
} from "../door";
import { useLinkSecret } from "../link-secret";
import { Problem } from "../sheet";
import { dayInSentence, timeLabel } from "../week";

interface Card {
  workspace: string;
  inviter: string;
  /** Partly hidden: links get forwarded. */
  email: string;
  expiresAt: string;
}
type Reading = Card | "over" | "unknown";

const refused = (reason: unknown) =>
  reason instanceof ApiError && reason.status === 403;
const post = <Answer,>(path: string, token: string) =>
  request<Answer>(path, { method: "POST", body: JSON.stringify({ token }) });

/** Opens an invitation to a workspace. The sign-in service does the rest. */
export default function InvitationPage() {
  const token = useLinkSecret(invitationSecret);
  const [reading, setReading] = useState<Reading>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (!token) return;
    let current = true;
    post<Card>("auth/invitation/details", token).then(
      (card) => current && setReading(card),
      // Without an answer the person can still go on.
      (reason) => current && setReading(refused(reason) ? "over" : "unknown"),
    );
    return () => {
      current = false;
      setReading(undefined);
    };
  }, [token]);

  async function accept(secret: string) {
    setBusy(true);
    setProblem("");
    try {
      const { authorizationUrl } = await post<{ authorizationUrl: string }>(
        "auth/invitation",
        secret,
      );
      location.assign(authorizationUrl);
    } catch (reason) {
      setBusy(false);
      if (refused(reason)) setReading("over");
      else
        setProblem(
          reason instanceof ApiError && reason.status === 404
            ? t(
                "This copy of Forma has no sign-in service, so invitations can’t be accepted here.",
              )
            : t("Couldn’t open the sign-in. Try again."),
        );
    }
  }

  const card = typeof reading === "object" ? reading : undefined;
  if (token === null)
    return (
      <Door scene={<SolidScene shape="envelope" />} secret={token}>
        <h1>{t("Open your invitation")}</h1>
        <p>{t("Paste the whole link, or type the code you were given.")}</p>
        <InvitationField asked />
      </Door>
    );
  // A mistyped code and one that ended give the same answer.
  if (reading === "over" && token?.length === 8)
    return (
      <Door scene={<SolidScene shape="envelope" />} secret={token}>
        <h1>{t("This code doesn’t open an invitation")}</h1>
        <p role="alert">
          {t(
            "Check that you typed it right. A code lasts 24 hours and works once: the person who invited you can give you another one.",
          )}
        </p>
        <InvitationField asked />
      </Door>
    );
  if (reading === "over")
    return (
      <Door scene={<SolidScene shape="envelope" />} secret={token}>
        <h1>{t("This invitation is no longer valid")}</h1>
        <p role="alert">
          {t(
            "An invitation lasts 24 hours and works once. Ask the person who invited you for another one.",
          )}
        </p>
        <a className="button large" href="/">
          {t("Go to the sign-in")}
        </a>
      </Door>
    );
  return (
    <Door scene={card ? <Pass {...card} /> : <MarkScene />} secret={token}>
      {!token || !reading ? (
        <p role="status">{t("Reading the invitation…")}</p>
      ) : (
        <>
          <h1>
            {card
              ? t("Join {workspace}", { workspace: card.workspace })
              : t("You’ve been invited to a workspace")}
          </h1>
          <p>
            {card
              ? t("{inviter} invited you. Sign in with {email}.", {
                  inviter: card.inviter,
                  email: card.email,
                })
              : t(
                  "Sign in with the email address that received the invitation.",
                )}
          </p>
          <button
            type="button"
            className="button primary large"
            disabled={busy}
            onClick={() => void accept(token)}
          >
            {t("Sign in to accept")}
          </button>
          <Problem>{problem}</Problem>
          <p className="quiet">
            {t(
              "If you don’t have an account yet, first follow the instructions from the sign-in service.",
            )}{" "}
            {card &&
              t("The invitation is valid until {day} at {time}.", ends(card))}
          </p>
        </>
      )}
    </Door>
  );
}

function ends({ expiresAt }: Card) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    day: dayInSentence(
      localEventDay(expiresAt, zone),
      localEventDay(new Date().toISOString(), zone),
    ),
    time: timeLabel(expiresAt, zone),
  };
}

/** The invitation as a pass. The words of the page say the same. */
function Pass(card: Card) {
  return (
    <div className="door-pass">
      <div className="door-pass-top">
        <i />
        <Solid shape="envelope" large />
      </div>
      <strong>{card.workspace}</strong>
      <span>{t("Invitation from {inviter}", { inviter: card.inviter })}</span>
      <hr />
      <span>{card.email}</span>
      <span>{t("until {day} at {time}", ends(card))}</span>
    </div>
  );
}
