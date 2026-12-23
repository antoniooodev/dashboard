import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";

type PresenceLease = { path: string; started: Promise<void> };

export function ChatDirectPresence({
  path,
  prefix,
  expire,
}: {
  path: string;
  prefix: string;
  expire: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [issue, setIssue] = useState("");
  const lease = useRef<PresenceLease | null>(null);
  const presence = path + "/presence";

  const stopSharing = useCallback(() => {
    const active = lease.current;
    lease.current = null;
    if (active) {
      void active.started
        .then(() =>
          request(
            active.path,
            {
              method: "DELETE",
              keepalive: true,
            },
            prefix,
          ),
        )
        .catch(() => undefined);
    }
  }, [prefix]);

  useEffect(() => {
    const abort = new AbortController();
    let running = false;
    async function refresh() {
      if (running || document.visibilityState !== "visible") return;
      running = true;
      try {
        const { peer_visible } = await request<{ peer_visible: boolean }>(
          presence,
          { signal: abort.signal },
          prefix,
        );
        if (abort.signal.aborted || document.visibilityState !== "visible")
          return;
        setVisible(peer_visible);
        const active = lease.current;
        if (!active) return;
        await active.started;
        if (abort.signal.aborted || lease.current !== active) return;
        await request(
          active.path,
          { method: "PUT", signal: abort.signal },
          prefix,
        );
      } catch (reason) {
        if (abort.signal.aborted) return;
        setVisible(false);
        if (reason instanceof ApiError && reason.status === 401) expire();
        if (lease.current) {
          stopSharing();
          setSharing(false);
          setStarting(false);
          setIssue("La condivisione della presenza è terminata.");
        }
      } finally {
        running = false;
      }
    }
    function visibility() {
      if (document.visibilityState === "visible") void refresh();
      else {
        stopSharing();
        setVisible(false);
        setSharing(false);
        setStarting(false);
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10_000);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      abort.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      stopSharing();
    };
  }, [presence, prefix, expire, stopSharing]);

  async function toggle() {
    setIssue("");
    if (sharing) {
      stopSharing();
      setSharing(false);
      return;
    }
    if (starting || document.visibilityState !== "visible") return;
    setStarting(true);
    const scope = presence + "/" + crypto.randomUUID();
    const next = {
      path: scope,
      started: request<void>(scope, { method: "POST" }, prefix),
    };
    lease.current = next;
    try {
      await next.started;
      if (lease.current === next) setSharing(true);
    } catch (reason) {
      if (lease.current === next) {
        lease.current = null;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else
          setIssue(
            "Impossibile condividere la presenza in questa conversazione.",
          );
      }
    } finally {
      if (!lease.current || lease.current === next) setStarting(false);
    }
  }

  return (
    <div className="chat-status">
      <button
        type="button"
        className="secondary"
        aria-pressed={sharing}
        disabled={starting}
        onClick={() => void toggle()}
      >
        Mostra la mia presenza
      </button>
      {visible && (
        <span role="status">
          L’altra persona è online in questa conversazione.
        </span>
      )}
      {issue && <span role="alert">{issue}</span>}
    </div>
  );
}
