import { request } from "./model";

const returnKey = "faldone-return";
const signedOut = "signed-out";

/** The entry page comes back to this address after a sign-in. */
export function rememberReturn(path = location.pathname + location.search) {
  sessionStorage.setItem(returnKey, path);
}
/** Reads the address to come back to. It serves one sign-in only. */
export function takeReturn() {
  const path = sessionStorage.getItem(returnKey) ?? "";
  sessionStorage.removeItem(returnKey);
  return path;
}

/** Leaves for the entry page when the session is over. */
export function signIn() {
  rememberReturn();
  location.assign("/");
}

/** Whoever signed out stays out, although the local service needs no password. */
export const hasSignedOut = () => sessionStorage.getItem(signedOut) !== null;
export const allowSignIn = () => sessionStorage.removeItem(signedOut);

export async function signOut() {
  const result = await request<
    { providerLogoutUrl: string | null } | undefined
  >("auth/logout", {
    method: "POST",
    body: JSON.stringify({ provider: true }),
  });
  sessionStorage.setItem(signedOut, "1");
  sessionStorage.removeItem(returnKey);
  location.assign(
    result
      ? (result.providerLogoutUrl ?? "/?logout=provider-unavailable")
      : "/",
  );
}
