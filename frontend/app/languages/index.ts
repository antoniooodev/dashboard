/** The languages of the interface, each under its own name. English is the source. */
export const languages = {
  en: "English",
  it: "Italiano",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
} as const;
export type Language = keyof typeof languages;
export const mainLanguage = "en" satisfies Language;
export const isLanguage = (value: unknown): value is Language =>
  typeof value === "string" && Object.hasOwn(languages, value);

/** The server reads this cookie to write the page in the right language. */
export const languageCookie = "forma-language";
