import { createContext, createElement, Fragment, use } from "react";
import { mainLanguage, type Language } from "./languages";
import type italian from "./languages/it.json";

/** Regional forms of dates and numbers. English uses the 24-hour clock. */
const locales: Record<Language, string> = {
  en: "en-GB",
  it: "it-IT",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
};

/**
 * An English phrase of the interface, which is also its key in the catalogs.
 * "::" starts a note for the translators that nobody else sees. It separates
 * phrases that are equal in English and different elsewhere.
 */
export type Phrase = keyof typeof italian;
export type Catalog = Readonly<Record<Phrase, string>>;

/** A phrase kept in a constant. It is not text until `t` reads it. */
export interface Message {
  readonly phrase: Phrase;
}
export const msg = (phrase: Phrase) => phrase as unknown as Message;

export interface Reading {
  language: Language;
  /** Null for English, which needs no catalog. */
  catalog: Catalog | null;
}
export const ReadingContext = createContext<Reading>({
  language: mainLanguage,
  catalog: null,
});
let current: Reading | undefined;
/** Fixes the language of this browser. The server never calls it. */
export function read(reading: Reading) {
  current = reading;
}
/**
 * The server renders pages for readers of different languages at once, so
 * there the language comes from the page. A constant that asks for text while
 * a module loads fails here: use `msg` instead.
 */
const reading = () => current ?? use(ReadingContext);

type Names<P> = P extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Names<Rest>
  : never;
type Values<P, V> = [Names<P>] extends [never]
  ? []
  : [values: Record<Names<P>, V>];

function phraseText(phrase: Phrase | Message) {
  const key = phrase as Phrase;
  return reading().catalog?.[key] ?? key.replace(/::.*$/, "");
}

/** The text of a phrase in the language of the reader. */
export function t<P extends Phrase>(
  phrase: P,
  ...values: Values<P, string | number>
): string;
export function t(message: Message): string;
export function t(
  phrase: Phrase | Message,
  values?: Record<string, string | number>,
) {
  const text = phraseText(phrase);
  return values
    ? text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]))
    : text;
}

/** A phrase with elements in its places, in the order of each language. */
export function rich<P extends Phrase>(
  phrase: P,
  ...[parts]: Values<P, React.ReactNode>
): React.ReactNode {
  const pieces = phraseText(phrase).split(/\{(\w+)\}/);
  return createElement(
    Fragment,
    null,
    ...pieces.map((piece, index) =>
      index % 2
        ? (parts as Record<string, React.ReactNode> | undefined)?.[piece]
        : piece,
    ),
  );
}

export const language = () => reading().language;
export const locale = () => locales[language()];

/** A label in the middle of a sentence. German keeps the capitals of nouns. */
export const lowered = (text: string) =>
  language() === "de" ? text : text.toLocaleLowerCase(locale());

/** What separates decimals in typed numbers. The other mark groups thousands. */
export const decimalMark = (): "." | "," => (language() === "en" ? "." : ",");

export const compareText = (a: string, b: string) =>
  a.localeCompare(b, locale());

const dates = new Map<string, Intl.DateTimeFormat>();
/** Formats are slow to create, so each language keeps its own. */
export function dateFormat(options: Intl.DateTimeFormatOptions) {
  const key = locale() + JSON.stringify(options);
  let format = dates.get(key);
  if (!format)
    dates.set(key, (format = new Intl.DateTimeFormat(locale(), options)));
  return format;
}
const numbers = new Map<string, Intl.NumberFormat>();
export function numberFormat(options: Intl.NumberFormatOptions = {}) {
  const key = locale() + JSON.stringify(options);
  let format = numbers.get(key);
  if (!format)
    numbers.set(key, (format = new Intl.NumberFormat(locale(), options)));
  return format;
}
