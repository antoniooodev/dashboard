const identifier = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

/**
 * Turns an address of the entry page into a screen. Emails, notifications,
 * calendar services and links that people saved earlier use these addresses.
 */
export function linkedScreen(link: URLSearchParams) {
  const id = (name: string) => {
    const value = link.get(name) ?? "";
    return identifier.test(value) ? value : "";
  };
  const w = id("w");
  const screen = (path: string, parameters: Record<string, string> = {}) =>
    `${path}?${new URLSearchParams({ ...(w && { w }), ...parameters })}`;
  if (link.get("notifications") === "1")
    return screen("/profilo", { section: "inbox" });
  if (!w) return "";
  if (id("note")) return screen("/documenti", { sheet: "note:" + id("note") });
  if (id("meeting_room"))
    return screen("/riunioni", { room: id("meeting_room") });
  const sync = link.get("calendar_sync");
  if (sync)
    return screen("/agenda", { sheet: "calendars:", calendar_sync: sync });
  return screen("/settimana");
}
