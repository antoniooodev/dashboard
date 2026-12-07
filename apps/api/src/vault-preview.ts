export function vaultPreviewUrl(
  configured: string | undefined,
  dashboardOrigin: string,
  local: boolean,
) {
  if (!local || !configured) return undefined;

  const vault = new URL(configured);
  const dashboard = new URL(dashboardOrigin);
  const loopback = ["localhost", "127.0.0.1", "[::1]"];
  if (
    !loopback.includes(vault.hostname) ||
    !loopback.includes(dashboard.hostname) ||
    vault.hostname === dashboard.hostname ||
    !["http:", "https:"].includes(vault.protocol) ||
    vault.username ||
    vault.password ||
    vault.pathname !== "/" ||
    vault.search ||
    vault.hash
  ) {
    throw new Error("Use a separate loopback hostname for the Vault preview.");
  }
  return vault.origin;
}
