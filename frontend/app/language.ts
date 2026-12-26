import { useEffect } from "react";
import { request, type Profile } from "./model";
import { isLanguage, languageCookie, type Language } from "./languages";
import { language } from "./text";

const chosen = "language-chosen";

/** Opens the page again in another language, unless cookies are refused. */
export function changeLanguage(next: Language) {
  const pair = `${languageCookie}=${next}`;
  document.cookie =
    pair +
    "; path=/; max-age=31536000; samesite=lax" +
    (location.protocol === "https:" ? "; secure" : "");
  if (document.cookie.split("; ").includes(pair)) location.reload();
}

/**
 * A choice made before the sign-in. The account that enters next receives it.
 * The secret of a personal link returns to the address to survive the reload.
 */
export function chooseLanguage(next: Language, secret?: string | null) {
  sessionStorage.setItem(chosen, "1");
  if (secret) history.replaceState(null, "", "#" + secret);
  changeLanguage(next);
}

/** Saves in the profile the language chosen before the sign-in. */
export async function keepChosenLanguage(profile: Profile) {
  if (!sessionStorage.getItem(chosen)) return;
  sessionStorage.removeItem(chosen);
  if (profile.language === language()) return;
  await request("me/profile", {
    method: "PUT",
    body: JSON.stringify({
      name: profile.name,
      timezone: profile.timezone,
      language: language(),
      version: profile.version,
    }),
  }).catch(() => undefined);
}

/** The profile decides the language on every device of the same person. */
export function useAccountLanguage(profile: Profile | undefined) {
  const wanted = profile?.language;
  useEffect(() => {
    if (isLanguage(wanted) && wanted !== language()) changeLanguage(wanted);
  }, [wanted]);
}
