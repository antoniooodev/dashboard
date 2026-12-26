/** Reads the sheets that people export from other programs. */
export interface Table {
  heads: string[];
  rows: string[][];
}

/** The separator that splits the first line into the most columns. */
function separatorOf(text: string) {
  const line = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, "");
  return [";", "\t", ","].reduce((best, one) =>
    line.split(one).length > line.split(best).length ? one : best,
  );
}
export function parseCsv(input: string): Table {
  const text = input.replace(/^\uFEFF/, "");
  const separator = separatorOf(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    row = [];
    cell = "";
  };
  for (let at = 0; at < text.length; at++) {
    const letter = text[at];
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[at + 1] === '"') {
        cell += '"';
        at++;
      } else quoted = false;
    } else if (letter === '"' && !cell.trim()) {
      cell = "";
      quoted = true;
    } else if (letter === separator) {
      row.push(cell.trim());
      cell = "";
    } else if (letter === "\n") endRow();
    else if (letter !== "\r") cell += letter;
  }
  endRow();
  const [heads = [], ...body] = rows;
  return { heads, rows: body };
}

/** Spreadsheets on Windows still save files that are not UTF-8. */
export function decode(content: ArrayBuffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return new TextDecoder("windows-1252").decode(content);
  }
}

/** "1.234,5", "1,234.5" and "12,5" are numbers. "dodici" is not. */
export function parseNumber(text: string) {
  const plain = text.replace(/[\s€]/g, "");
  if (!plain) return null;
  const decimal = Math.max(plain.lastIndexOf(","), plain.lastIndexOf("."));
  const mark = plain[decimal];
  const others = mark === "," ? "." : ",";
  // Italian sheets group thousands with points and keep the comma for decimals.
  const grouped =
    !plain.includes(others) &&
    (/^[1-9]\d{0,2}(\.\d{3})+$/.test(plain) ||
      /^[1-9]\d{0,2}(,\d{3}){2,}$/.test(plain));
  const value =
    decimal < 0
      ? plain
      : grouped
        ? plain.replaceAll(mark, "")
        : plain.replaceAll(others, "").replace(mark, ".");
  return /^\d+(\.\d+)?$/.test(value)
    ? Math.round(Number(value) * 1000) / 1000
    : NaN;
}

export const columns = {
  name: "Articolo",
  code: "Codice",
  barcode: "Codice a barre",
  quantity: "Quantità",
  unit: "Unità",
  place: "Posto",
  category: "Categoria",
  brand: "Marca",
  minimum: "Scorta minima",
  supplier: "Fornitore",
  unit_cost: "Costo",
  note: "Nota",
} as const;
export type Column = keyof typeof columns;
const guesses: Record<Column, RegExp> = {
  name: /^(nome|articolo|descrizione|prodotto|name|description|item)/,
  code: /^(cod(ice)?\.?( (articolo|interno))?|sku|rif(erimento)?\.?)$/,
  barcode: /(barre|ean|barcode|gtin|upc)/,
  quantity: /^(q\.?t|quantit|giac|esistenz|stock|pezzi|disponibil)/,
  unit: /^(unit|um$|u\.m|misura)/,
  place: /^(posto|posizione|ubicazione|scaffale|location)/,
  category: /^(categoria|gruppo|reparto|category|tipo)/,
  brand: /^(marca|marchio|brand|produttore)/,
  minimum: /(minim|sottoscorta|riordino)/,
  supplier: /^(fornitore|supplier|vendor)/,
  unit_cost: /^(costo|prezzo|cost|price)/,
  note: /^(note|nota|osservazioni|commenti)/,
};
const plain = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").trim();
/** The column of the sheet that each field probably comes from. */
export function guessColumns(heads: string[]) {
  const names = heads.map(plain);
  const taken = new Set<number>();
  const found: Partial<Record<Column, number>> = {};
  // The barcode comes before the code, which it would otherwise lose.
  for (const column of [
    "barcode",
    "minimum",
    ...Object.keys(columns),
  ] as Column[]) {
    if (column in found) continue;
    const at = names.findIndex(
      (name, index) => !taken.has(index) && guesses[column].test(name),
    );
    if (at < 0) continue;
    taken.add(at);
    found[column] = at;
  }
  return found;
}

export type ImportRow = Partial<Record<Column, string | number>>;
export interface RowProblem {
  /** Position among the rows of the sheet, from zero. */
  row: number;
  field: string;
}
const numeric = new Set<Column>(["quantity", "minimum", "unit_cost"]);
export function readRows(
  { rows }: Table,
  chosen: Partial<Record<Column, number>>,
) {
  const problems: RowProblem[] = [];
  const read = rows.map((cells, row) => {
    const result: ImportRow = {};
    for (const [column, at] of Object.entries(chosen) as [Column, number][]) {
      const text = cells[at] ?? "";
      if (!text) continue;
      if (!numeric.has(column)) {
        result[column] = text;
        continue;
      }
      const value = parseNumber(text);
      if (value === null) continue;
      if (Number.isNaN(value)) problems.push({ row, field: column });
      else result[column] = value;
    }
    return result;
  });
  return { rows: read, problems };
}
