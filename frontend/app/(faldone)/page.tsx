"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { keepChosenLanguage } from "../language";
import { ApiError, request, type Profile } from "../model";
import {
  allowSignIn,
  hasSignedOut,
  rememberReturn,
  takeReturn,
} from "../sign-in";
import { t } from "../text";
import { Door, InvitationField, MarkScene } from "./door";
import { linkedScreen } from "./entry-link";
import { firstScreen } from "./first-screen";
import { isScreen } from "./screen-link";
import { Problem } from "./sheet";

interface Mode {
  local: boolean;
  canRecoverAccount: boolean;
}
type Entry = { path: string } | { mode: Mode } | "failed";

const isUnsigned = (reason: unknown) =>
  reason instanceof ApiError && reason.status === 401;

/** Where this person goes, or how to sign in. */
async function enter(): Promise<Entry> {
  const address = new URLSearchParams(location.search);
  const linked = linkedScreen(address);
  try {
    let profile: Profile;
    try {
      profile = await request<Profile>("me");
    } catch (reason) {
      if (!isUnsigned(reason)) throw reason;
      const mode = await request<Mode>("auth/mode");
      if (!mode.local || hasSignedOut()) {
        // The sign-in service comes back without these parameters.
        if (linked) rememberReturn(linked);
        return { mode };
      }
      await request("auth/local", { method: "POST" });
      profile = await request<Profile>("me");
    }
    allowSignIn();
    await keepChosenLanguage(profile);
    const saved = takeReturn();
    const returning = isScreen(saved) ? saved : "";
    const sync = address.get("calendar_sync");
    if (returning && sync)
      return {
        path: `${returning}&calendar_sync=${encodeURIComponent(sync)}`,
      };
    return {
      path:
        linked ||
        returning ||
        (!profile.workspaces.length && profile.has_guest_projects
          ? "/accessi-ospite"
          : firstScreen()),
    };
  } catch {
    return "failed";
  }
}
/** One visit reads the saved address once, even if effects run twice. */
let visit: Promise<Entry> | undefined;

/** The first page: it signs people in and opens the screen they need. */
export default function EntryPage() {
  const router = useRouter();
  const [entry, setEntry] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  const [partial, setPartial] = useState(false);
  useEffect(() => {
    let active = true;
    setPartial(
      new URLSearchParams(location.search).get("logout") ===
        "provider-unavailable",
    );
    visit ??= enter();
    void visit.then((next) => {
      if (!active) return;
      if (typeof next === "object" && "path" in next) router.replace(next.path);
      else setEntry(next);
    });
    return () => {
      active = false;
    };
  }, [router]);

  async function start() {
    setBusy(true);
    setProblem(false);
    try {
      const { local } = await request<Mode>("auth/mode");
      allowSignIn();
      if (local) location.replace("/");
      else location.assign("/api/v1/auth/login");
    } catch {
      setBusy(false);
      setProblem(true);
    }
  }
  return (
    <Door scene={<MarkScene />} language={typeof entry === "object"}>
      {entry === undefined ? (
        <p role="status">{t("Opening your work…")}</p>
      ) : entry === "failed" ? (
        <>
          <h1>{t("Couldn’t open Forma")}</h1>
          <p role="alert">
            {t("The service isn’t answering. Try again shortly.")}
          </p>
          <button
            type="button"
            className="button primary large"
            onClick={() => location.reload()}
          >
            {t("Try again")}
          </button>
        </>
      ) : (
        <>
          <h1>{t("Sign in to Forma")}</h1>
          <p>
            {t(
              "Projects, documents, messages, calls and your vault, in one place.",
            )}
          </p>
          {partial && (
            <p role="status">
              {t(
                "You’ve left Forma, but the sign-in service isn’t answering and may keep your session open. On a shared computer, close the browser too.",
              )}
            </p>
          )}
          <div className="door-ways">
            <button
              type="button"
              className="button primary large"
              disabled={busy}
              onClick={() => void start()}
            >
              {t("Sign in")}
            </button>
            <InvitationField />
          </div>
          {"mode" in entry && entry.mode.canRecoverAccount && (
            <a className="link" href="/api/v1/auth/recovery">
              {t("Forgot your password?")}
            </a>
          )}
          <Problem>
            {problem ? t("Couldn’t start the sign-in. Try again.") : ""}
          </Problem>
          <p className="quiet">
            {t(
              "You enter a workspace by invitation, with your own account. Nobody shares a password.",
            )}
          </p>
        </>
      )}
    </Door>
  );
}
