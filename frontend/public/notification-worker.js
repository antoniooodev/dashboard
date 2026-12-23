self.addEventListener("push", (event) => {
  event.waitUntil(
    self.registration.showNotification("Notifiche Forma", {
      body: "Hai nuove notifiche da leggere su Forma.",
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
