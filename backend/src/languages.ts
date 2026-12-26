/** Languages of the interface. Its texts live with the front end. */
export const languages = ["en", "it", "es", "fr", "de"] as const;
export type Language = (typeof languages)[number];
export const isLanguage = (value: unknown): value is Language =>
  languages.includes(value as Language);

interface NoticeText {
  title: string;
  /** Without a count: something waits, whatever it is. */
  waiting: string;
  one: string;
  many: (count: string) => string;
  atLeast: string;
}
/** Emails and browser notifications never say what the notice is about. */
export const noticeTexts: Record<Language, NoticeText> = {
  en: {
    title: "Forma alerts",
    waiting: "You have new alerts to read in Forma.",
    one: "Today’s summary has one new alert for you to read.",
    many: (count) => `Today’s summary has ${count} new alerts for you to read.`,
    atLeast: "at least",
  },
  it: {
    title: "Notifiche Forma",
    waiting: "Hai nuove notifiche da leggere su Forma.",
    one: "Nel riepilogo di oggi hai una nuova notifica da leggere.",
    many: (count) =>
      `Nel riepilogo di oggi hai ${count} nuove notifiche da leggere.`,
    atLeast: "almeno",
  },
  es: {
    title: "Avisos de Forma",
    waiting: "Tienes avisos nuevos por leer en Forma.",
    one: "En el resumen de hoy tienes un aviso nuevo por leer.",
    many: (count) =>
      `En el resumen de hoy tienes ${count} avisos nuevos por leer.`,
    atLeast: "al menos",
  },
  fr: {
    title: "Alertes Forma",
    waiting: "Vous avez de nouvelles alertes à lire dans Forma.",
    one: "Le résumé du jour contient une nouvelle alerte à lire.",
    many: (count) =>
      `Le résumé du jour contient ${count} nouvelles alertes à lire.`,
    atLeast: "au moins",
  },
  de: {
    title: "Hinweise von Forma",
    waiting: "In Forma warten neue Hinweise auf dich.",
    one: "In der heutigen Übersicht wartet ein neuer Hinweis auf dich.",
    many: (count) =>
      `In der heutigen Übersicht warten ${count} neue Hinweise auf dich.`,
    atLeast: "mindestens",
  },
};

interface MovementTexts {
  file: string;
  heads: string[];
  kinds: Record<"in" | "out" | "move" | "loan" | "return" | "correct", string>;
}
/** The register of the warehouse as a spreadsheet, in the reader's language. */
export const movementTexts: Record<Language, MovementTexts> = {
  en: {
    file: "movements",
    heads: [
      "When",
      "Movement",
      "Code",
      "Item",
      "Quantity",
      "Unit",
      "From",
      "To",
      "Person",
      "Project",
      "Recorded by",
      "Note",
    ],
    kinds: {
      in: "Goods in",
      out: "Goods out",
      move: "Move",
      loan: "Loan",
      return: "Return",
      correct: "Correction",
    },
  },
  it: {
    file: "movimenti",
    heads: [
      "Quando",
      "Movimento",
      "Codice",
      "Articolo",
      "Quantità",
      "Unità",
      "Da",
      "A",
      "Persona",
      "Progetto",
      "Registrato da",
      "Nota",
    ],
    kinds: {
      in: "Entrata",
      out: "Uscita",
      move: "Spostamento",
      loan: "Prestito",
      return: "Rientro",
      correct: "Correzione",
    },
  },
  es: {
    file: "movimientos",
    heads: [
      "Cuándo",
      "Movimiento",
      "Código",
      "Artículo",
      "Cantidad",
      "Unidad",
      "De",
      "A",
      "Persona",
      "Proyecto",
      "Registrado por",
      "Nota",
    ],
    kinds: {
      in: "Entrada",
      out: "Salida",
      move: "Traslado",
      loan: "Préstamo",
      return: "Devolución",
      correct: "Corrección",
    },
  },
  fr: {
    file: "mouvements",
    heads: [
      "Quand",
      "Mouvement",
      "Code",
      "Article",
      "Quantité",
      "Unité",
      "De",
      "Vers",
      "Personne",
      "Projet",
      "Enregistré par",
      "Note",
    ],
    kinds: {
      in: "Entrée",
      out: "Sortie",
      move: "Déplacement",
      loan: "Prêt",
      return: "Retour",
      correct: "Correction",
    },
  },
  de: {
    file: "bewegungen",
    heads: [
      "Wann",
      "Bewegung",
      "Code",
      "Artikel",
      "Menge",
      "Einheit",
      "Von",
      "Nach",
      "Person",
      "Projekt",
      "Erfasst von",
      "Notiz",
    ],
    kinds: {
      in: "Zugang",
      out: "Abgang",
      move: "Umlagerung",
      loan: "Ausleihe",
      return: "Rückgabe",
      correct: "Korrektur",
    },
  },
};
