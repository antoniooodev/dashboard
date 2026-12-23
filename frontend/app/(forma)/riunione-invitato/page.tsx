"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { request } from "../../model";
import type { RoomGrant } from "../../meeting-room";

const MeetingRoom = dynamic(
  () => import("../../meeting-room").then((module) => module.MeetingRoom),
  { ssr: false },
);

export default function GuestMeeting() {
  const [pending, setPending] = useState<RoomGrant | null>(null);
  const [grant, setGrant] = useState<RoomGrant | null>(null);
  const [status, setStatus] = useState("Verifica dell’invito…");
  const [left, setLeft] = useState(false);
  const redemption = useRef<Promise<void> | null>(null);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const token = window.location.hash.slice(1);
    async function check() {
      try {
        const scope = await request<RoomGrant | { status: "waiting" }>(
          "meeting-guest",
        );
        if (disposed) return;
        if (scope.status === "admitted") {
          setPending(scope);
          setStatus("Puoi entrare nella sala.");
        } else {
          setStatus("In attesa dell’ammissione da parte dell’organizzatore.");
          timer = setTimeout(() => void check(), 2500);
        }
      } catch {
        if (!disposed) setStatus("L’invito è scaduto o non è disponibile.");
      }
    }
    void (async () => {
      if (token) {
        try {
          redemption.current ??= request<void>("meeting-guest/redeem", {
            method: "POST",
            body: JSON.stringify({ token }),
          });
          await redemption.current;
          if (disposed) return;
          window.history.replaceState(
            window.history.state,
            "",
            window.location.pathname,
          );
        } catch {
          if (!disposed) setStatus("L’invito è scaduto o non è disponibile.");
          return;
        }
      }
      if (!disposed) await check();
    })();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, []);

  return (
    <main className={grant ? "meeting-detail" : "entry"}>
      <section className="card">
        <h1>Riunione come ospite</h1>
        {!grant && (
          <p role="status">{left ? "Hai lasciato la sala." : status}</p>
        )}
        {pending && !grant && !left && (
          <button
            type="button"
            className="primary"
            onClick={async () => {
              try {
                const latest = await request<RoomGrant | { status: "waiting" }>(
                  "meeting-guest",
                );
                if (latest.status === "admitted") setGrant(latest);
              } catch {
                setPending(null);
                setStatus("L’invito è scaduto o non è disponibile.");
              }
            }}
          >
            Entra nella sala
          </button>
        )}
      </section>
      {grant && (
        <MeetingRoom
          grant={grant}
          leave={() => {
            setGrant(null);
            setLeft(true);
          }}
        />
      )}
    </main>
  );
}
