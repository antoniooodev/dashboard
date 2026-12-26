import { useCallback, useSyncExternalStore } from "react";
import { chatPrefix } from "./chat";

interface Signals {
  /** Changes whenever open data must be read again. */
  revision: number;
  live: boolean;
}
interface Channel {
  signals: Signals;
  readers: Set<() => void>;
  stop: () => void;
}
const channels = new Map<string, Channel>();
const silent: Signals = { revision: 0, live: true };
/** The service ends each stream after a while, and the browser opens another. */
const patience = 4_000;
const refusedPause = 20_000;

function change(channel: Channel, next: Partial<Signals>) {
  channel.signals = { ...channel.signals, ...next };
  for (const reader of channel.readers) reader();
}
const update = (channel: Channel) =>
  change(channel, { revision: channel.signals.revision + 1 });

function listen(workspace: string, channel: Channel) {
  let stream: EventSource | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  function close() {
    stream?.close();
    stream = undefined;
    clearTimeout(again);
    clearTimeout(silence);
    silence = undefined;
  }
  function open(read = false) {
    close();
    if (read) update(channel);
    const current = new EventSource(
      `${chatPrefix}workspaces/${workspace}/events`,
    );
    stream = current;
    current.addEventListener("update", () => update(channel));
    // A confirmed sign-in replaces the session and ends its stream. The new
    // session opens another one, which the service refuses without access.
    current.addEventListener("revoked", () => {
      close();
      again = setTimeout(() => open(true), 1500);
    });
    current.onopen = () => {
      clearTimeout(silence);
      silence = undefined;
      if (!channel.signals.live) change(channel, { live: true });
    };
    current.onerror = () => {
      silence ??= setTimeout(() => change(channel, { live: false }), patience);
      // The browser gives up after a refusal, for example when the service has
      // no room for another stream. Until it has, messages come with a delay.
      if (current.readyState === EventSource.CLOSED) {
        clearTimeout(again);
        again = setTimeout(() => {
          update(channel);
          open();
        }, refusedPause);
      }
    };
  }
  /** A page out of sight holds no stream, and catches up when it is back. */
  const follow = () => (document.hidden ? close() : open(true));
  if (!document.hidden) open();
  document.addEventListener("visibilitychange", follow);
  return () => {
    close();
    document.removeEventListener("visibilitychange", follow);
  };
}

function join(workspace: string, reader: () => void) {
  let channel = channels.get(workspace);
  if (!channel) {
    channel = { signals: silent, readers: new Set(), stop: () => undefined };
    channels.set(workspace, channel);
    channel.stop = listen(workspace, channel);
  }
  const joined = channel;
  joined.readers.add(reader);
  return () => {
    joined.readers.delete(reader);
    if (joined.readers.size) return;
    joined.stop();
    channels.delete(workspace);
  };
}

/** Counts server signals. Everything on screen shares one stream. */
export function useChatSignals(workspace: string | null) {
  return useSyncExternalStore(
    useCallback(
      (reader) => (workspace ? join(workspace, reader) : () => undefined),
      [workspace],
    ),
    () => channels.get(workspace ?? "")?.signals ?? silent,
    () => silent,
  );
}

/** Tells everything on screen that the reader changed something. */
export function noteChatChange(workspace: string) {
  const channel = channels.get(workspace);
  if (channel) update(channel);
}
