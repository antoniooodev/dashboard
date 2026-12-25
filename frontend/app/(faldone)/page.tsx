"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ApiError, request, type Profile } from "../model";
import {
  allowSignIn,
  hasSignedOut,
  rememberReturn,
  takeReturn,
} from "../sign-in";
import { linkedScreen } from "./entry-link";
import { isScreen } from "./screen-link";
import { Problem } from "./sheet";

interface Mode {
  local: boolean;
  canRecoverAccount: boolean;
}
type Entry = { path: string } | { mode: Mode } | "failed";

const isUnsigned = (reason: unknown) =>
  reason instanceof ApiError && reason.status === 401;
const isPrevious = (path: string) => /^\/precedente(?:\?|$)/.test(path);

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
    const saved = takeReturn();
    const returning = isScreen(saved) || isPrevious(saved) ? saved : "";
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
          : "/settimana"),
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
      if (typeof next === "object" && "path" in next) {
        if (isPrevious(next.path)) location.replace(next.path);
        else router.replace(next.path);
      } else setEntry(next);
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
    <main className="front">
      <p className="front-name">Forma</p>
      <div className="front-door">
        {entry === undefined ? (
          <p role="status">Apro il tuo lavoro…</p>
        ) : entry === "failed" ? (
          <>
            <h1>Non riesco ad aprire Forma</h1>
            <p role="alert">Il servizio non risponde. Riprova tra poco.</p>
            <button
              type="button"
              className="button primary large"
              onClick={() => location.reload()}
            >
              Riprova
            </button>
          </>
        ) : (
          <>
            <h1>Accedi a Forma</h1>
            {partial && (
              <p role="status">
                Hai lasciato Forma, ma il servizio di accesso non risponde e
                potrebbe tenere aperta la tua sessione. Su un computer condiviso
                chiudi anche il browser.
              </p>
            )}
            <button
              type="button"
              className="button primary large"
              disabled={busy}
              onClick={() => void start()}
            >
              Accedi
            </button>
            {"mode" in entry && entry.mode.canRecoverAccount && (
              <a className="link" href="/api/v1/auth/recovery">
                Hai dimenticato la password?
              </a>
            )}
            <Problem>
              {problem ? "Non riesco ad avviare l’accesso. Riprova." : ""}
            </Problem>
          </>
        )}
      </div>
    </main>
  );
}
