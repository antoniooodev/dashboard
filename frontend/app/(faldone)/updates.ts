import { useSyncExternalStore } from "react";

/** What the desktop application says about its own version. */
export interface UpdateState {
  phase:
    | "idle"
    | "checking"
    | "downloading"
    | "ready"
    | "current"
    | "failed"
    | "signed-out"
    | "misplaced"
    | "unavailable";
  version: string;
  /** The version that is arriving, or that is ready. */
  next?: string;
  /** The part of the download that has arrived, from 0 to 1. */
  progress?: number;
  automatic: boolean;
  checkedAt?: string;
}
interface Updates {
  read: () => Promise<UpdateState>;
  check: () => Promise<void>;
  install: () => Promise<void>;
  automatic: (on: boolean) => Promise<void>;
  follow: (listener: (state: UpdateState) => void) => void;
}
declare global {
  interface Window {
    /** Only the desktop application has it. */
    formaUpdates?: Updates;
  }
}

let state: UpdateState | null = null;
const listeners = new Set<() => void>();
function keep(next: UpdateState) {
  state = next;
  for (const listener of listeners) listener();
}
let followed = false;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!followed && window.formaUpdates) {
    followed = true;
    window.formaUpdates.follow(keep);
    window.formaUpdates.read().then(keep, () => undefined);
  }
  return () => void listeners.delete(listener);
}
/** Null in a browser, where whoever runs the server updates Forma. */
export const useUpdates = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => null,
  );
