"use client";

import { use, useMemo } from "react";
import { mainLanguage, type Language } from "./languages";
import { type Catalog, read, ReadingContext } from "./text";

type Translated = Exclude<Language, typeof mainLanguage>;
/** A reader downloads one catalog at most. */
const catalogs: Record<Translated, () => Promise<{ default: Catalog }>> = {
  it: () => import("./languages/it.json"),
  es: () => import("./languages/es.json"),
  fr: () => import("./languages/fr.json"),
  de: () => import("./languages/de.json"),
};
const loaded = new Map<Translated, Promise<Catalog>>();
function load(language: Translated) {
  let catalog = loaded.get(language);
  if (!catalog) {
    catalog = catalogs[language]().then((module) => module.default);
    loaded.set(language, catalog);
  }
  return catalog;
}

/** Gives the page its language. Another choice opens the page again. */
export function TextProvider({
  language,
  children,
}: {
  language: Language;
  children: React.ReactNode;
}) {
  const catalog = language === mainLanguage ? null : use(load(language));
  const reading = useMemo(() => ({ language, catalog }), [language, catalog]);
  if (typeof window !== "undefined") read(reading);
  return <ReadingContext value={reading}>{children}</ReadingContext>;
}
