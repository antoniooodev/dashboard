"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RoomGrant } from "../../meeting-media";
import { ApiError, request } from "../../model";
import { t } from "../../text";
import { Icon } from "../icons";
import { LanguageChoice } from "../language-choice";
import { useLinkSecret } from "../link-secret";

const GuestRoom = dynamic(
  () => import("../room/guest-room").then((module) => module.GuestRoom),
  { ssr: false },
);

const invitation = /^[0-9a-f]{64}$/;
type Access = RoomGrant | { status: "waiting" };
type Step =
  "checking" | "waiting" | "ready" | "left" | "unknown" | "gone" | "offline";

const refused = (reason: unknown) =>
  reason instanceof ApiError && reason.status >= 400 && reason.status < 500;
/** Without the cookie of a used link the service answers 403. */
const failure = (reason: unknown): Step =>
  !refused(reason)
    ? "offline"
    : (reason as ApiError).status === 403
      ? "unknown"
      : "gone";

/** The door of a meeting for someone without an account. */
export default function GuestMeetingPage() {
  const secret = useLinkSecret(invitation);
  const [step, setStep] = useState<Step>("checking");
  const [attempt, setAttempt] = useState(0);
  const [grant, setGrant] = useState<RoomGrant | null>(null);
  const [start, setStart] = useState({ microphone: false, camera: false });
  const [busy, setBusy] = useState(false);
  // The link works once. After that a cookie recognizes the guest.
  const redemption = useRef<{ secret: string; done: Promise<void> }>(null);

  useEffect(() => {
    if (secret === undefined) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check(asked: boolean) {
      let next: Step;
      try {
        const access = await request<Access>("meeting-guest");
        next = access.status === "admitted" ? "ready" : "waiting";
      } catch (reason) {
        // A short interruption must not end the wait.
        next = asked && !refused(reason) ? "waiting" : failure(reason);
      }
      if (disposed) return;
      setStep(next);
      if (next === "waiting") timer = setTimeout(() => void check(true), 2500);
    }
    void (async () => {
      if (secret) {
        if (redemption.current?.secret !== secret)
          redemption.current = {
            secret,
            done: request<void>("meeting-guest/redeem", {
              method: "POST",
              body: JSON.stringify({ token: secret }),
            }),
          };
        try {
          await redemption.current.done;
        } catch (reason) {
          if (!refused(reason)) redemption.current = null;
          if (!disposed) setStep(refused(reason) ? "gone" : "offline");
          return;
        }
      }
      if (!disposed) await check(false);
    })();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [secret, attempt]);

  const again = () => {
    setStep("checking");
    setAttempt((count) => count + 1);
  };
  /** Every entrance needs a new, short-lived grant. */
  const enter = useCallback(async () => {
    setBusy(true);
    try {
      const access = await request<Access>("meeting-guest");
      if (access.status === "admitted") setGrant(access);
      else {
        setGrant(null);
        setStep("checking");
        setAttempt((count) => count + 1);
      }
    } catch (reason) {
      setStep(failure(reason));
      if (refused(reason)) setGrant(null);
    } finally {
      setBusy(false);
    }
  }, []);

  if (grant)
    return (
      <GuestRoom
        key={grant.token}
        {...{ grant, start, busy }}
        reconnect={() => void enter()}
        leave={() => {
          setGrant(null);
          setStep("left");
        }}
      />
    );
  return (
    <main className="notice-page">
      <h1>
        {step === "left"
          ? t("You’ve left the room")
          : t("They’re waiting for you in the meeting")}
      </h1>
      {step === "checking" && (
        <p role="status">{t("Checking the invitation…")}</p>
      )}
      {step === "waiting" && (
        <p role="status" className="lobby-wait">
          {t(
            "The organizer knows you’re here. You enter as soon as they let you in.",
          )}
        </p>
      )}
      {step === "ready" && (
        <>
          <p role="status">{t("The room is open for you.")}</p>
          <div className="actions">
            <button
              type="button"
              className="button primary large"
              disabled={busy}
              onClick={() => void enter()}
            >
              {t("Enter the room")}
            </button>
            {(["microphone", "camera"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                className="button toggle"
                aria-pressed={start[kind]}
                onClick={() => setStart({ ...start, [kind]: !start[kind] })}
              >
                <Icon name={start[kind] ? kind : `${kind}Off`} size={18} />
                {kind === "microphone"
                  ? start[kind]
                    ? t("Microphone on")
                    : t("Microphone off")
                  : start[kind]
                    ? t("Video on")
                    : t("Video off")}
              </button>
            ))}
          </div>
        </>
      )}
      {step === "unknown" && (
        <p role="alert">
          {t("Open the full link you received from the organizer.")}
        </p>
      )}
      {step === "gone" && (
        <p role="alert">
          {t(
            "The invitation has expired or is no longer available. Ask the organizer for another one.",
          )}
        </p>
      )}
      {step === "offline" && (
        <p role="alert">{t("Couldn’t reach the room.")}</p>
      )}
      {(step === "offline" || step === "left") && (
        <button type="button" className="button" onClick={again}>
          {step === "left" ? t("Back to the door") : t("Try again")}
        </button>
      )}
      {/* The invitation works once, so it returns only while it is unused. */}
      <LanguageChoice secret={step === "offline" ? secret : null} />
    </main>
  );
}
