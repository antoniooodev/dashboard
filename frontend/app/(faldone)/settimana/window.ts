import { addDays } from "../week";

/**
 * Events of the next two weeks. One extra day on each side covers those that
 * are stored in another time zone.
 */
export const boardEvents = (workspace: string, today: string) =>
  `workspaces/${workspace}/calendar/events?from=${addDays(today, -1)}&to=${addDays(today, 14)}`;
