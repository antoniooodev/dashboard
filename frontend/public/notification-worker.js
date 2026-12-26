self.addEventListener("push", (event) => {
  // The service writes the text in the language of the reader's profile.
  let text = {};
  try {
    text = event.data?.json() ?? {};
  } catch {
    // An unreadable message still means that something waits.
  }
  event.waitUntil(
    self.registration.showNotification(text.title || "Forma alerts", {
      body: text.body || "You have new alerts to read in Forma.",
      tag: "forma-inbox",
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.openWindow(
      new URL("/?notifications=1", self.location.origin).href,
    ),
  );
});
