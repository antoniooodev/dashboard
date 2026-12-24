import Link from "next/link";

const screens =
  /^\/(?:settimana|progetti|agenda|documenti|spese|messaggi|riunioni)(?:\?|$)/;

/**
 * Moves between Faldone screens without loading the page again, which keeps
 * an open meeting connected. Other addresses load as usual.
 */
export function ScreenLink({
  href,
  ...rest
}: React.ComponentProps<"a"> & { href: string }) {
  return screens.test(href) ? (
    <Link href={href} prefetch={false} {...rest} />
  ) : (
    <a href={href} {...rest} />
  );
}
export const isScreen = (path: string) => screens.test(path);

export const projectScreen = (workspace: string, project?: string) =>
  "/progetti?" +
  new URLSearchParams({ w: workspace, ...(project && { project }) });

export const expenseScreen = (
  workspace: string,
  parameters: Record<string, string> = {},
) => "/spese?" + new URLSearchParams({ w: workspace, ...parameters });

export const meetingScreen = (
  workspace: string,
  parameters: Record<string, string> = {},
) => "/riunioni?" + new URLSearchParams({ w: workspace, ...parameters });
