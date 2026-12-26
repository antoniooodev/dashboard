import Link from "next/link";

const screens =
  /^\/(?:settimana|attivita|progetti|agenda|documenti|spese|magazzino|messaggi|riunioni|numeri|cassaforte|cerca|amministrazione|piattaforma|profilo|accessi-ospite)(?:\?|$)/;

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

const searchOrigin = "search-origin";
export const searchScreen = (workspace: string) => "/cerca?w=" + workspace;
/** Remembers the screen that the search covers, so that closing returns there. */
export function rememberScreen() {
  const { pathname, search } = location;
  if (pathname !== "/cerca" && isScreen(pathname))
    sessionStorage.setItem(searchOrigin, pathname + search);
}
export function screenBeforeSearch(workspace: string) {
  const path = sessionStorage.getItem(searchOrigin) ?? "";
  return isScreen(path) ? path : "/settimana?w=" + workspace;
}
export const finderSignal = "forma-finder";
/** Opens the search over the screen. False when the screen does not hold it. */
export const openFinder = () =>
  !window.dispatchEvent(new Event(finderSignal, { cancelable: true }));
/**
 * Every link to the search. It opens over the screen, and another tab or a
 * screen without it gets the page of the search, which keeps the way back.
 */
export function SearchLink({
  workspace,
  ...rest
}: React.ComponentProps<"a"> & { workspace: string }) {
  return (
    <ScreenLink
      href={searchScreen(workspace)}
      onClick={(event) => {
        const elsewhere = event.metaKey || event.ctrlKey || event.shiftKey;
        if (!elsewhere && openFinder()) event.preventDefault();
        else rememberScreen();
      }}
      {...rest}
    />
  );
}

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

export const profileScreen = (
  workspace: string,
  parameters: Record<string, string> = {},
) => "/profilo?" + new URLSearchParams({ w: workspace, ...parameters });
