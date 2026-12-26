import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "../../model";
import { t } from "../../text";
import { outlives } from "../../use-note-collaboration";
import { SheetStatus } from "../sheet";
import { signIn } from "../../sign-in";
import { useResource } from "../workspace";

interface Pad {
  text: string;
  version: number;
}
type State = "saved" | "waiting" | "offline" | "conflict" | "gone";

/** Private notes on a task. Only the person who writes them can read them. */
export function Notepad({ path }: { path: string }) {
  const { data, error, retry } = useResource<Pad>(path + "/notes", 0);
  if (!data) return <SheetStatus error={error} retry={retry} />;
  return <PadField path={path + "/notes"} first={data} />;
}

/** Saves shortly after each change, and once more when the panel closes. */
function PadField({ path, first }: { path: string; first: Pad }) {
  const work = useRef({
    stored: first,
    draft: first.text,
    saving: false,
    blocked: false,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  });
  const [text, setText] = useState(first.text);
  const [state, setState] = useState<State>("saved");
  const save = useRef(async () => {
    const current = work.current;
    clearTimeout(current.timer);
    if (current.saving || current.blocked) return;
    current.saving = true;
    try {
      while (current.draft !== current.stored.text) {
        const sent = current.draft;
        const body = JSON.stringify({
          text: sent,
          version: current.stored.version,
        });
        const { version } = await request<{ version: number }>(path, {
          method: "PUT",
          body,
          keepalive: outlives(body),
        });
        current.stored = { text: sent, version };
      }
      setState("saved");
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 401) return signIn();
      if ([403, 404, 409].includes(status)) {
        current.blocked = true;
        setState(status === 409 ? "conflict" : "gone");
      } else {
        setState("offline");
        current.timer = setTimeout(() => void save.current(), 5000);
      }
    } finally {
      current.saving = false;
    }
  });
  useEffect(() => {
    const flush = save.current;
    const warn = (event: BeforeUnloadEvent) => {
      if (work.current.draft === work.current.stored.text) return;
      void flush();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      void flush().then(() => window.removeEventListener("beforeunload", warn));
    };
  }, []);
  /** Reads the copy saved elsewhere, then keeps one of the two texts. */
  async function settle(mine: boolean) {
    const current = work.current;
    try {
      current.stored = await request<Pad>(path);
    } catch {
      return;
    }
    current.blocked = false;
    if (!mine) setText((current.draft = current.stored.text));
    setState("waiting");
    await save.current();
  }
  return (
    <>
      <label className="field">
        {t("Scratchpad")}
        <textarea
          className="input"
          rows={8}
          maxLength={10000}
          value={text}
          onChange={({ target }) => {
            const current = work.current;
            setText((current.draft = target.value));
            if (current.blocked) return;
            setState("waiting");
            clearTimeout(current.timer);
            current.timer = setTimeout(() => void save.current(), 700);
          }}
        />
      </label>
      {state === "conflict" ? (
        <div className="problem" role="alert">
          <p>
            {t(
              "You’ve changed these notes elsewhere too. Choose which text to keep: the other is lost.",
            )}
          </p>
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => void settle(true)}
            >
              {t("Keep this one")}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => void settle(false)}
            >
              {t("Use the other")}
            </button>
          </div>
        </div>
      ) : (
        <p className="quiet" role="status">
          {state === "waiting"
            ? t("Saving…")
            : state === "offline"
              ? t("Couldn’t save. Trying again shortly: keep the page open.")
              : state === "gone"
                ? t(
                    "You can no longer save these notes. Copy the text if you need it.",
                  )
                : t("Only you see them. They save themselves.")}
        </p>
      )}
    </>
  );
}
