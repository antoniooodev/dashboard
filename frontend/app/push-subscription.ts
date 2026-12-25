export const pushSupported = () =>
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

/**
 * Subscribes this browser with the key of the server. Returns null when the
 * reader refuses. A subscription made for another key is replaced.
 */
export async function subscribeToPush(key: string) {
  if ((await Notification.requestPermission()) !== "granted") return null;
  await navigator.serviceWorker.register("/notification-worker.js", {
    updateViaCache: "none",
  });
  const { pushManager } = await navigator.serviceWorker.ready;
  const applicationServerKey = Uint8Array.from(
    atob(key.replaceAll("-", "+").replaceAll("_", "/")),
    (character) => character.charCodeAt(0),
  );
  const existing = await pushManager.getSubscription();
  const previous = existing?.options.applicationServerKey;
  const outdated =
    previous &&
    new Uint8Array(previous).some(
      (byte, i) => byte !== applicationServerKey[i],
    );
  if (existing && !outdated) return existing;
  await existing?.unsubscribe();
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
}
