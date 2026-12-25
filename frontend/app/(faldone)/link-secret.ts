import { useEffect, useState } from "react";

/**
 * Reads the secret of a personal link once and removes it from the address,
 * so that it stays out of the history. Null means that the link is not whole.
 */
export function useLinkSecret(pattern: RegExp) {
  const [secret, setSecret] = useState<string | null>();
  useEffect(() => {
    const read = () => {
      const value = location.hash.slice(1);
      if (!value) return setSecret((current) => current ?? null);
      setSecret(pattern.test(value) ? value : null);
      history.replaceState(null, "", location.pathname);
    };
    read();
    // Another link pasted in the same tab changes only the hash.
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [pattern]);
  return secret;
}
