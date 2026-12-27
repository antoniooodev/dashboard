import { useEffect } from "react";
import { request } from "../../model";
import { useKept } from "../workspace";

export type FeedProvider = "google" | "apple" | "microsoft" | "other";
export type FeedFailure = "address" | "content" | "network" | "refused";
export interface Feed {
  id: string;
  provider: FeedProvider;
  name: string;
  host: string;
  checked_at: string | null;
  synced_at: string | null;
  failure: FeedFailure | null;
  events: number;
}
export interface FeedList {
  available: boolean;
  fresh_minutes: number;
  feeds: Feed[];
  subscription: { created_at: string; read_at: string | null } | null;
  /** Other services can read an address of this installation. */
  reachable: boolean;
}

export const useFeeds = (workspace: string, revision: number, on = true) =>
  useKept<FeedList>(
    on ? `workspaces/${workspace}/calendar/feeds` : null,
    revision,
  );

const every = 5 * 60_000;
const asked = new Map<string, number>();

/** Any open screen keeps the connected calendars up to date. */
export function useFeedRefresh(
  workspace: string | undefined,
  on: boolean | undefined,
  refresh: () => void,
) {
  useEffect(() => {
    if (!workspace || !on) return;
    const ask = () => {
      if (
        document.hidden ||
        Date.now() - (asked.get(workspace) ?? -every) < every
      )
        return;
      asked.set(workspace, Date.now());
      request<{ changed: boolean }>(
        `workspaces/${workspace}/calendar/feeds/refresh`,
        { method: "POST", body: "{}" },
      ).then(
        ({ changed }) => changed && refresh(),
        () => undefined,
      );
    };
    ask();
    const timer = setInterval(ask, 30_000);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [workspace, on, refresh]);
}
