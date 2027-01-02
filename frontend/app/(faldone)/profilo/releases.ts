import { type Message, msg } from "../../text";

/** What each version brought, for the people who use it. The newest is first. */
export const releases: { version: string; day: string; news: Message[] }[] = [
  {
    version: "1.0.2",
    day: "2027-01-02",
    news: [
      msg("Messages and Meetings are part of the app on this computer."),
      msg(
        "Giulia, a simulated colleague, writes to you and takes your calls. You can turn Giulia off in the settings.",
      ),
    ],
  },
  {
    version: "1.0.1",
    day: "2027-01-02",
    news: [
      msg("The Vault is part of the app on this computer."),
      msg(
        "The app stops everything that would leave this computer, except the search for updates.",
      ),
      msg(
        "Privacy, in the settings: what protects you, checked when you look.",
      ),
      msg("You can hide Forma from screenshots."),
    ],
  },
  {
    version: "1.0.0",
    day: "2026-12-30",
    news: [
      msg(
        "Settings in one place: look, notifications, security, shortcuts and version.",
      ),
      msg(
        "On the Mac, Forma updates itself: a new version arrives while you work and opens the next time.",
      ),
      msg("Every screen fits small windows and phones better."),
    ],
  },
  {
    version: "0.2.0",
    day: "2026-12-28",
    news: [
      msg("The board of ToDoTree, with the tasks of your projects."),
      msg("Documents, spreadsheets and PDFs to read, change and sign."),
      msg("Calls, replies and reactions in messages, and files to send."),
      msg("One window for notifications and for what waits for your decision."),
    ],
  },
];
