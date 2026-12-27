// Reads orders and lists of expenses from spreadsheets. It imports nothing but
// other pure modules, so tests can load it.
import { parseNumber } from "../magazzino/csv.ts";

export type Cell = string | number | boolean | Date | null;
export interface Grid {
  name: string;
  rows: Cell[][];
}

export type LineKind = "item" | "charge" | "discount" | "tax";
export interface Line {
  kind: LineKind;
  description: string;
  /** A name from the file, or the key of a usual category. */
  category: string;
  code: string | null;
  quantity: string | null;
  unit_price: string | null;
  tax_rate: string | null;
  amount: string;
}
/** A sum of the file that is not what its parts say. Rows count from one. */
export interface Mismatch {
  row: number;
  about: "line" | "subtotal" | "tax" | "total";
  found: string;
  expected: string;
}
export interface Order {
  title: string;
  supplier: string;
  day: string | null;
  currency: string | null;
  lines: Line[];
  amount: string;
  mismatches: Mismatch[];
  /** Rows with words and no number that could be read. */
  skipped: number[];
}
export interface ListedExpense {
  row: number;
  description: string;
  day: string | null;
  amount: string | null;
  currency: string | null;
  category: string;
}
export interface Reading {
  sheet: string;
  /** What the sheet looks like. The reader can choose the other. */
  kind: "order" | "list";
  order: Order;
  list: ListedExpense[];
}

const plain = (cell: Cell) =>
  String(cell instanceof Date || cell === null ? "" : cell)
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[\s_]+/g, " ")
    .trim();

type Column =
  | "description"
  | "code"
  | "category"
  | "quantity"
  | "price"
  | "discount"
  | "rate"
  | "tax"
  | "net"
  | "gross"
  | "day"
  | "currency"
  | "supplier"
  | "income"
  | "balance";

/** Usual heads in every language of the interface, without accents. The first
 * match wins, so the narrow names come before the wide ones. */
const heads: [Column, RegExp][] = [
  ["day", /^(data|date|fecha|datum|giorno|day|jour|tag|dia)\b/],
  // Statements of an account: what comes in and what is left are not expenses.
  [
    "income",
    /^(entrat|accredit|avere$|credit|deposit|money in|abonos?$|haber$|ingresos|recettes|haben$|einnahm|gutschrift)/,
  ],
  ["balance", /^(saldo|balance|solde|kontostand)/],
  ["currency", /^(valuta|currency|moneda|devise|wahrung|divisa)/],
  [
    "supplier",
    /^(fornitore|supplier|vendor|proveedor|fournisseur|lieferant|negozio|merchant|esercente)/,
  ],
  [
    "code",
    /^(cod(ice|\.|e|igo)?|sku|ref|rif|referen|art(icolo)?\.? ?(n|cod|nr)|artikel-?(nr|nummer)|item ?(#|(no|n|code|id)\b)|part|ean)/,
  ],
  [
    "category",
    /^(categor|kategorie|tipo|type|gruppo|group|reparto|genre|centro|cost ?cent)/,
  ],
  [
    "quantity",
    /^(q\.?t|quantit|cantidad|qty|menge|anzahl|pezzi|pcs|pz|nr?\.? ?(pezzi|pz)|units?$|unidades|ore$|hours$)/,
  ],
  [
    "gross",
    /(iva (incl|compr)|con iva|ivato|incl(\.|uding|uding)? (vat|tax)|vat incl|gross|lordo|ttc|brutto|bruto|con impuestos|iva inclu)/,
  ],
  [
    "rate",
    /^((aliquota|rate|tasso|taux|satz)|(% ?)?(iva|vat|tva|mwst|tax|ust)\.? ?(%|rate|satz|\(%\)))|^(iva|vat|tva|mwst|ust)$/,
  ],
  [
    "tax",
    /^(iva|vat|tva|mwst|ust|imposta|imposte|tax|taxes|steuer|importe iva|importo iva|montant tva)/,
  ],
  [
    "discount",
    /^(sc\.?$|sconto|disc\.?$|discount|descuento|dto|remise|rabatt)/,
  ],
  [
    "price",
    /(prezzo|price|precio|prix|preis|costo unit|coste unit|cout unit|cost per|unit cost|unitario|unitaire|p\.? ?u\.?$|tariffa|rate per)/,
  ],
  [
    "net",
    /^(importo|totale|total|amount|importe|montant|betrag|summe|gesamt|imponibile|netto|net|neto|subtotal|uscit|addebit|dare$|debit|withdrawal|money out|cargos?$|debe$|gastos?$|depenses|soll$|ausgaben|costo|coste|cost|cout|kosten|valore|spesa|line total|prix total)/,
  ],
  [
    "description",
    /^(descri|prodotto|product|articolo|article|articulo|item|nome|name|nombre|nom|designation|libelle|bezeichnung|beschreibung|artikel|producto|produit|produkt|voce|concepto|causale|oggetto|service|servizio|motivo|dettagl|detail|spesa)/,
  ],
];
const taxIncluded =
  /((iva|vat|tva|mwst|ust|tax)\.? ?(incl|compr)|(incl|con|inkl)\S*\.? (iva|vat|tva|mwst|ust|tax)|ivat|ttc|brutto)/;
function columnsOf(row: Cell[]) {
  const found: Partial<Record<Column, number>> = {};
  row.forEach((cell, at) => {
    if (typeof cell !== "string") return;
    const name = plain(cell);
    if (!name || name.length > 40) return;
    // "Importo IVA" is a tax, "Prezzo totale" is a sum and not a unit price,
    // and "Prezzo IVA inclusa" is still the price of one.
    const unit = /^(prezzo|price|precio|prix|preis|unit price)\b/.test(name);
    const column =
      unit && /^\S+ (totale?|total|gesamt)/.test(name)
        ? "net"
        : unit && taxIncluded.test(name) && found.price === undefined
          ? "price"
          : heads.find(
              ([key, pattern]) =>
                found[key] === undefined && pattern.test(name),
            )?.[0];
    if (column) found[column] = at;
  });
  // "Totale" next to "Imponibile" holds the tax as well.
  return found;
}

const words = {
  total:
    /^(total|totale|totaal|gesamt|gesamtbetrag|gesamtsumme|summe|importe total|montant total|grand total|amount due|da pagare|a pagar|a payer|zu zahlen|totale? (ordine|fattura|documento|generale|general|a pagar|complessivo|dovuto|ttc|due|iva inclusa))/,
  subtotal:
    /^(sub ?-?totale?|zwischensumme|sous-total|imponibile|base imponible|totale? (imponibile|merce|netto|net|neto|ht|parziale|articoli|products?|items)|netto|net amount|net total|nettobetrag|taxable)/,
  tax: /^(totale? )?(iva|vat|tva|mwst|ust|mehrwertsteuer|imposta|imposte|tax|taxes|sales tax|impuestos?|taxe)\b/,
  charge:
    /(spedizion|trasport|consegna|imballo|corriere|contrassegno|commission|shipping|delivery|freight|postage|handling|\bfee\b|envio|transporte|porte|embalaje|gastos de|livraison|expedition|frais|versand|lieferung|fracht|porto\b|gebuhr|verpackung)/,
  discount:
    /\b(sconto|scontistica|discount|descuento|remise|rabatt|buono|coupon|voucher|abbuono)/,
};

/** Keys of the usual categories, with words that tell them apart. */
const usual: [string, RegExp][] = [
  [
    "Software",
    /(licen[zcs]|software|abbonament|subscription|saas|cloud|hosting|dominio|domain|\bapp\b|suscripcion|abonnement|lizenz)/,
  ],
  [
    "Hardware",
    /(monitor|laptop|notebook|computer|\bpc\b|server|stampant|printer|tastiera|keyboard|mouse|cavo|cable|\busb|\bssd|webcam|cuffi|headset|router|tablet|smartphone|portatil|impresora|teclado|ordinateur|clavier|ecran|imprimante|drucker|tastatur|kabel|bildschirm|dock|caricator|charger|batteri)/,
  ],
  [
    "Furniture",
    /(scrivani|sedia|sedie|poltron|tavol|scaffal|armadi|cassettier|lampad|desk\b|chair|table\b|shelf|cabinet|lamp|silla|mesa|estanter|chaise|bureau\b|etagere|stuhl|tisch|regal|schrank|lampe)/,
  ],
  [
    "Office supplies",
    /(carta|paper|penn[ae]|\bpen|quadern|notebook|cancelleri|toner|cartucc|raccoglitor|buste|graffett|evidenziator|stationery|folder|envelope|papel|boligrafo|papier|stylo|cahier|stift|ordner|umschlag)/,
  ],
  [
    "Travel",
    /(treno|train|volo|flight|taxi|autobus|\bbus\b|metro|parchegg|parking|carburant|benzina|fuel|pedaggi|toll|noleggio auto|car rental|viagg|travel|tren|vuelo|avion|vol\b|bahn|flug|fahrt|zug\b|biglietto)/,
  ],
  [
    "Lodging",
    /(hotel|albergo|pernott|alloggi|b&b|airbnb|lodging|alojamiento|hebergement|unterkunft|ubernachtung)/,
  ],
  [
    "Meals",
    /(pranz|cena\b|colazion|ristorant|catering|caffe|coffee|lunch|dinner|breakfast|meal|restaurant|comida|almuerzo|dejeuner|diner|repas|essen|fruhstuck|mittag)/,
  ],
  [
    "Training",
    /(corso|formazion|training|course|workshop|seminar|curso|formation|schulung|libro|book\b)/,
  ],
  [
    "Services",
    /(consulen|servizi|manutenz|assistenz|installaz|montaggio|manodopera|\bore\b|service|consult|maintenance|support|installation|servicio|conseil|beratung|wartung|montage)/,
  ],
  [
    "Materials",
    /(material|vernic|legno|acciaio|vite|viti|bullon|tessut|colla|paint|wood|steel|screw|fabric|glue|pintura|madera|acero|tornillo|peinture|bois|acier|farbe|holz|stahl|schraube|stoff)/,
  ],
];
export const usualCategory = (description: string) => {
  const name = plain(description);
  return usual.find(([, pattern]) => pattern.test(name))?.[0] ?? "Other";
};

const currencySigns: [RegExp, string][] = [
  [/€|\beur\b|\beuro\b/i, "EUR"],
  [/£|\bgbp\b/i, "GBP"],
  [/\bchf\b/i, "CHF"],
  [/\$|\busd\b/i, "USD"],
];
const currencyOf = (cell: Cell) =>
  typeof cell === "string" && cell.length < 60
    ? (currencySigns.find(([sign]) => sign.test(cell))?.[1] ?? null)
    : null;

const iso = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && year > 1990 && year < 2100
    ? date.toISOString().slice(0, 10)
    : null;
};
/** Days are written day first, except in the ISO form. */
export function readDay(cell: Cell): string | null {
  if (cell instanceof Date)
    return Number.isNaN(cell.getTime())
      ? null
      : iso(cell.getUTCFullYear(), cell.getUTCMonth() + 1, cell.getUTCDate());
  if (typeof cell !== "string") return null;
  const first = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(cell);
  if (first) return iso(+first[1], +first[2], +first[3]);
  const last = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\b/.exec(cell);
  if (!last) return null;
  const year = +last[3] < 100 ? 2000 + +last[3] : +last[3];
  return iso(year, +last[2], +last[1]);
}

export interface ReadingOptions {
  decimalMark?: "." | ",";
  /** Decimals of an amount in the currency of the file. */
  digits?: number;
}

/** Reads the sheet that looks most like an order or a list of expenses. */
export function readWorkbook(
  grids: Grid[],
  { decimalMark = ",", digits = 2 }: ReadingOptions = {},
): Reading | null {
  const scale = 10 ** digits;
  /** Amounts are whole cents, so that sums stay exact. */
  const cents = (value: number) =>
    Math.round((value + Math.sign(value) * 1e-9) * scale);
  const written = (value: number) => {
    const text = (Math.abs(value) / scale).toFixed(digits);
    const short = text.includes(".") ? text.replace(/\.?0+$/, "") : text;
    return (value < 0 && short !== "0" ? "-" : "") + short;
  };
  const decimal = (value: number, places: number) =>
    value.toFixed(places).replace(/\.?0+$/, "");
  function number(cell: Cell | undefined): number | null {
    if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
    if (typeof cell !== "string") return null;
    const text = cell
      .replace(/[€$£%]|\b(eur|usd|gbp|chf|euro)\b/gi, "")
      .replace(/^\s*\((.*)\)\s*$/, "-$1")
      .trim();
    const negative = /^[-−]|[-−]$/.test(text);
    const value = parseNumber(text.replace(/[-−]/g, ""), decimalMark);
    return value === null || Number.isNaN(value)
      ? null
      : negative
        ? -value
        : value;
  }

  /** A quantity may carry its unit, as in "12 pz", and a price "35 €/h". */
  const measure = (cell: Cell) =>
    number(
      typeof cell === "string"
        ? cell
            .replace(/\/ ?\p{L}+\.?$/u, "")
            .replace(/(\d) ?\p{L}[\p{L}.²³]{0,7}$/u, "$1")
        : cell,
    );

  let best: {
    grid: Grid;
    at: number;
    columns: Partial<Record<Column, number>>;
    score: number;
  } | null = null;
  for (const grid of grids)
    for (const [at, row] of grid.rows.slice(0, 60).entries()) {
      const columns = columnsOf(row);
      const amounts =
        columns.net !== undefined ||
        columns.gross !== undefined ||
        columns.price !== undefined;
      if (!amounts || Object.keys(columns).length < 2) continue;
      const score =
        Object.keys(columns).length * 4 +
        Math.min(6, grid.rows.length - at) +
        (columns.description === undefined ? 0 : 3);
      if (!best || score > best.score) best = { grid, at, columns, score };
    }
  if (!best) return null;
  const { grid, at: headAt, columns } = best;
  // Without a head for the words, the first free column of text holds them.
  if (columns.description === undefined) {
    const taken = new Set(Object.values(columns));
    const body = grid.rows.slice(headAt + 1, headAt + 12);
    const width = Math.max(...body.map((row) => row.length), 0);
    for (let at = 0; at < width; at++)
      if (!taken.has(at) && body.some((row) => typeof row[at] === "string")) {
        columns.description = at;
        break;
      }
    columns.description ??= columns.supplier ?? columns.category;
  }
  const cell = (row: Cell[], column: Column) =>
    columns[column] === undefined ? null : (row[columns[column]] ?? null);
  const textOf = (value: Cell) =>
    value === null || value instanceof Date ? "" : String(value).trim();

  // What stands around the table: supplier, day, number and currency.
  let supplier = "";
  let day: string | null = null;
  let title = "";
  let currency: string | null = null;
  for (const row of grid.rows.slice(0, headAt))
    row.forEach((value, at) => {
      currency ??= currencyOf(value);
      if (value === null) return;
      const label = plain(value);
      const [, inside = ""] = /^[^:]{2,30}:\s*(.+)$/.exec(textOf(value)) ?? [];
      const after = row.slice(at + 1).find((next) => next !== null) ?? null;
      const given = inside || after;
      if (
        /^(fornitore|ditta|supplier|vendor|proveedor|fournisseur|lieferant)\b/.test(
          label,
        )
      )
        supplier ||= textOf(given);
      else if (/^((data|date|fecha|datum)\b|del$)/.test(label))
        day ??= readDay(given) ?? readDay(value);
      else if (
        /^(ordine|order|pedido|commande|bestellung|fattura|invoice|factura|facture|rechnung|preventivo|quote)/.test(
          label,
        )
      )
        title ||= inside
          ? textOf(value)
          : after !== null &&
              !(after instanceof Date) &&
              !/:\s*$/.test(textOf(after)) &&
              label.length < 24
            ? `${textOf(value)} ${textOf(after)}`
            : textOf(value);
      else day ??= value instanceof Date ? readDay(value) : null;
    });
  for (const at of Object.values(columns))
    currency ??= currencyOf(grid.rows[headAt][at]);

  /** A sheet may hold several tables, each with the same heads. */
  const headAgain = (row: Cell[]) => {
    const again = Object.entries(columnsOf(row));
    return (
      again.length > 2 &&
      again.every(([key, at]) => columns[key as Column] === at)
    );
  };
  const priceWithTax =
    columns.price !== undefined &&
    taxIncluded.test(plain(grid.rows[headAt][columns.price]));

  const lines: (Omit<Line, "amount"> & { cents: number })[] = [];
  const mismatches: Mismatch[] = [];
  const skipped: number[] = [];
  const list: ListedExpense[] = [];
  /** Tax that each row states or implies, by rate. */
  const taxes = new Map<string, number>();
  const statedTaxes: {
    description: string;
    rate: string | null;
    cents: number;
  }[] = [];
  let total: { row: number; cents: number } | null = null;
  let section = "";
  if (grid.rows.slice(headAt + 1).some(headAgain)) {
    const above = (grid.rows[headAt - 1] ?? []).filter((value) => value);
    if (above.length === 1) section = textOf(above[0]).slice(0, 120);
  }
  let started = false;
  const sum = (kinds?: LineKind[]) =>
    lines.reduce(
      (result, line) =>
        !kinds || kinds.includes(line.kind) ? result + line.cents : result,
      0,
    );
  const near = (one: number, other: number, slack = 1) =>
    Math.abs(one - other) <= slack;
  const percent = (value: number | null) =>
    value === null
      ? null
      : Math.abs(value) > 0 && Math.abs(value) < 1
        ? value * 100
        : value;

  for (const [at, row] of grid.rows.entries()) {
    if (at <= headAt || row.every((value) => value === null || value === ""))
      continue;
    if (headAgain(row)) continue;
    const position = at + 1;
    for (const value of row) currency ??= currencyOf(value);
    const description = textOf(cell(row, "description"));
    const firstWords =
      row.find(
        (value) => typeof value === "string" && number(value) === null,
      ) ?? "";
    const label = plain(description || firstWords);
    const net = number(cell(row, "net"));
    const gross = number(cell(row, "gross"));
    const rate = percent(number(cell(row, "rate")));
    const quantity = measure(cell(row, "quantity"));
    const stated = measure(cell(row, "price"));
    const price =
      stated !== null && priceWithTax && rate
        ? stated / (1 + rate / 100)
        : stated;
    const numbers = row
      .map((value) => (value instanceof Date ? null : number(value)))
      .filter((value) => value !== null);
    const last = net ?? gross ?? numbers.at(-1) ?? null;
    const summary =
      quantity === null && price === null
        ? words.total.test(label) && taxIncluded.test(label)
          ? "total"
          : words.subtotal.test(label)
            ? "subtotal"
            : words.tax.test(label)
              ? "tax"
              : words.total.test(label)
                ? "total"
                : null
        : null;
    if (summary && last !== null) {
      if (summary === "total") total = { row: position, cents: cents(last) };
      else if (summary === "tax") {
        const rate = /(\d{1,2}(?:[.,]\d{1,2})?) ?%/.exec(label)?.[1] ?? null;
        statedTaxes.push({
          description: textOf(description || firstWords),
          rate: rate && decimal(Number(rate.replace(",", ".")), 2),
          cents: cents(last),
        });
      } else if (started) {
        // A subtotal closes either the whole table or its last section.
        const all = sum();
        const part = lines
          .filter((line) => !section || line.category === section)
          .reduce((result, line) => result + line.cents, 0);
        if (!near(all, cents(last), 2) && !near(part, cents(last), 2))
          mismatches.push({
            row: position,
            about: "subtotal",
            found: written(cents(last)),
            expected: written(all),
          });
      }
      continue;
    }
    const name = description || textOf(firstWords);
    if (net === null && columns.income !== undefined) {
      if (name) skipped.push(position);
      continue;
    }
    if (last === null) {
      // Words in lower case go on with the row above them.
      const above = lines.at(-1);
      if (name && above && numbers.length === 0 && /^\p{Ll}/u.test(name)) {
        above.description = `${above.description} ${name}`.slice(0, 300);
        continue;
      }
      // A title on its own names the rows below it.
      if (name && columns.category === undefined && numbers.length === 0)
        section = name.slice(0, 120);
      else if (name) skipped.push(position);
      continue;
    }
    if (!name) {
      skipped.push(position);
      continue;
    }
    if (total) {
      // Notes below the total do not change it.
      skipped.push(position);
      continue;
    }
    started = true;
    const kind: LineKind =
      words.discount.test(label) && (quantity === null || last < 0)
        ? "discount"
        : words.charge.test(label) && quantity === null
          ? "charge"
          : "item";
    const tax = number(cell(row, "tax"));
    const off = number(cell(row, "discount"));
    let expected =
      quantity !== null && price !== null ? quantity * price : (price ?? null);
    if (expected !== null && off) {
      const text = textOf(cell(row, "discount"));
      const share =
        text.includes("%") ||
        /%/.test(plain(grid.rows[headAt][columns.discount!]))
          ? percent(off)! / 100
          : off < 1
            ? off
            : null;
      expected =
        share === null ? expected - Math.abs(off) : expected * (1 - share);
    }
    let value: number;
    if (net !== null) {
      value = cents(net);
      if (expected !== null && !near(value, cents(expected), 2)) {
        if (rate && near(value, cents(expected * (1 + rate / 100)), 2))
          value = cents(expected);
        else
          mismatches.push({
            row: position,
            about: "line",
            found: written(value),
            expected: written(cents(expected)),
          });
      }
    } else if (expected !== null) value = cents(expected);
    else if (gross !== null)
      value = rate
        ? cents(gross / (1 + rate / 100))
        : cents(gross - (tax ?? 0));
    else value = cents(last);
    if (kind === "discount") value = -Math.abs(value);
    const ownTax =
      tax !== null
        ? cents(tax)
        : gross !== null && (net !== null || expected !== null || rate)
          ? cents(gross) - value
          : rate
            ? (value * rate) / 100
            : 0;
    if (ownTax) {
      const key = rate === null ? "" : decimal(rate, 2);
      taxes.set(key, (taxes.get(key) ?? 0) + ownTax);
    }
    const given = textOf(cell(row, "category")).slice(0, 120) || section;
    const category =
      kind === "discount"
        ? "Discounts"
        : kind === "charge"
          ? "Shipping and fees"
          : given || usualCategory(name);
    lines.push({
      kind,
      description: name.slice(0, 300),
      category,
      code: textOf(cell(row, "code")).slice(0, 60) || null,
      quantity: quantity !== null && quantity > 0 ? decimal(quantity, 4) : null,
      unit_price: price === null ? null : decimal(price, 6),
      tax_rate:
        rate !== null && rate >= 0 && rate <= 100 ? decimal(rate, 2) : null,
      cents: value,
    });
    const paid = gross !== null ? cents(gross) : value + Math.round(ownTax);
    list.push({
      row: position,
      description: (name || textOf(cell(row, "supplier"))).slice(0, 300),
      day: readDay(cell(row, "day")),
      amount: paid > 0 ? written(paid) : null,
      currency: currencyOf(textOf(cell(row, "currency"))) ?? currency,
      category: given || usualCategory(name),
    });
  }
  if (!lines.length) return null;

  const before = sum();
  const implied = [...taxes].map(([rate, value]) => ({
    description: "",
    rate: rate || null,
    cents: Math.round(value),
  }));
  const taxSum = (all: { cents: number }[]) =>
    all.reduce((result, one) => result + one.cents, 0);
  if (statedTaxes.length && implied.length) {
    const stated = taxSum(statedTaxes);
    // A discount on the whole order lowers the tax of every row, and shipping
    // may be taxed at any of the rates or not at all.
    const untaxed = (kind: LineKind) =>
      lines.reduce(
        (result, line) =>
          line.kind === kind && line.tax_rate === null
            ? result + line.cents
            : result,
        0,
      );
    const items = sum(["item"]);
    const kept = items > 0 ? 1 + untaxed("discount") / items : 1;
    const charges = untaxed("charge");
    const possible = [1, kept].flatMap((share) => [
      taxSum(implied) * share,
      ...implied.map(
        ({ rate }) =>
          taxSum(implied) * share + (charges * Number(rate ?? 0)) / 100,
      ),
    ]);
    if (!possible.some((value) => near(stated, value, 2 + lines.length)))
      mismatches.push({
        row: 0,
        about: "tax",
        found: written(stated),
        expected: written(
          Math.round(
            possible.reduce((best, value) =>
              Math.abs(value - stated) < Math.abs(best - stated) ? value : best,
            ),
          ),
        ),
      });
  }
  let applied = statedTaxes.length ? statedTaxes : implied;
  // Prices may already hold the tax: then the total is what the rows say.
  if (
    total &&
    applied.length &&
    !near(before + taxSum(applied), total.cents, 2)
  )
    if (near(before, total.cents, 2)) applied = [];
  for (const tax of applied)
    if (tax.cents)
      lines.push({
        kind: "tax",
        description: tax.description.slice(0, 300),
        category: "Taxes",
        code: null,
        quantity: null,
        unit_price: null,
        tax_rate: tax.rate,
        cents: tax.cents,
      });
  // The tax of many rows is rounded in different ways, so a cent may move.
  const taxLine = lines.findLast(({ kind }) => kind === "tax");
  const gap = total ? total.cents - sum() : 0;
  if (gap && taxLine && !statedTaxes.length && Math.abs(gap) <= lines.length)
    taxLine.cents += gap;
  else if (total && !near(total.cents, sum(), 0))
    mismatches.push({
      row: total.row,
      about: "total",
      found: written(total.cents),
      expected: written(sum()),
    });

  const days = new Set(list.map((entry) => entry.day).filter(Boolean));
  return {
    sheet: grid.name,
    kind:
      columns.day !== undefined &&
      columns.quantity === undefined &&
      columns.price === undefined &&
      (days.size > 1 || list.length === 1)
        ? "list"
        : "order",
    order: {
      title: title.slice(0, 160),
      supplier: supplier.slice(0, 160),
      day: day ?? [...days][0] ?? null,
      currency,
      lines: lines.map(({ cents: value, ...line }) => ({
        ...line,
        amount: written(value),
      })),
      amount: written(sum()),
      mismatches,
      skipped,
    },
    list,
  };
}
