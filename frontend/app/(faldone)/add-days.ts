export const utc = (day: string) => new Date(day + "T00:00:00Z");

export function addDays(day: string, count: number) {
  const date = utc(day);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
