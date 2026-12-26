import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "../model";
import { t } from "../text";
import { useResource, useScreen } from "./workspace";

/** First page from the server, plus the pages that the reader asked for. */
export function usePages<P extends { next: string | null }, T>(
  path: string | null,
  list: (page: P) => T[],
  cursor: "after" | "before",
  more = t("Show more::others"),
) {
  const { revision } = useScreen();
  const first = useResource<P>(path, revision);
  // Later pages belong to one first page and leave with it.
  const [later, setLater] = useState<P[]>([]);
  const [state, setState] = useState<"" | "busy" | "failed">("");
  const current = useRef(first.data);
  useEffect(() => {
    current.current = first.data;
    setLater([]);
    setState("");
  }, [first.data]);
  const pages = first.data ? [first.data, ...later] : [];
  const next = pages.at(-1)?.next;
  async function load() {
    if (!path || !next) return;
    const origin = first.data;
    setState("busy");
    try {
      const page = await request<P>(
        `${path}${path.includes("?") ? "&" : "?"}${cursor}=${encodeURIComponent(next)}`,
      );
      if (current.current !== origin) return;
      setLater((previous) => [...previous, page]);
      setState("");
    } catch (reason) {
      if (current.current !== origin) return;
      setState("failed");
      // The first page reports a sign-in that is no longer recent.
      if (reason instanceof ApiError && reason.status === 428) first.retry();
    }
  }
  return {
    ...first,
    items: pages.flatMap(list),
    pager: next && (
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={state === "busy"}
          onClick={() => void load()}
        >
          {state === "busy" ? t("Loading…") : more}
        </button>
        {state === "failed" && (
          <p className="problem" role="alert">
            {t("Couldn’t load the rest. Try again.")}
          </p>
        )}
      </div>
    ),
  };
}
