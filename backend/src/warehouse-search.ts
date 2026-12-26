/**
 * Search over the articles of one warehouse.
 *
 * 1. Normalize: case, accents, plurals, codes and measures in one unit.
 * 2. Understand: a barcode, a shelf or a state becomes a filter. The rest is text.
 * 3. Match every word against every field: exact, prefix, other name, then typos.
 * 4. Rank by ordered criteria, so a weak signal never beats a strong one.
 * 5. Rescue: when no article has every word, drop the least useful one and say so.
 */
export interface ArticleText {
  id: string;
  name: string;
  code: string;
  barcode: string | null;
  brand: string;
  category: string;
  supplier: string;
  aliases: string;
  note: string;
}
/** What changes with every movement. Kept apart from the text index. */
export interface ArticleStock {
  /** On the shelves and not reserved. */
  free: number;
  minimum: number;
  coming: number;
  lent: number;
  /** Movements of the last 90 days. */
  moves: number;
  places: string[];
}
export interface SearchHit {
  id: string;
  /** Pieces of the name. The odd ones match the query. */
  name: string[];
  reason: "" | "barcode" | "code" | "synonym" | "similar";
}
export interface SearchResult {
  filters: string[];
  dropped: string[];
  corrected: { typed: string; read: string }[];
  hits: SearchHit[];
}

const synonyms = [
  ["scotch", "nastro adesivo"],
  ["laptop", "notebook", "computer", "pc", "portatile"],
  ["monitor", "display", "schermo"],
  ["ciabatta", "multipresa"],
  ["biro", "penna"],
  ["cartone", "scatola", "pacco", "scatolone"],
  ["post-it", "postit", "foglietti adesivi"],
  ["pila", "batteria"],
  ["t-shirt", "tshirt", "maglia", "maglietta"],
  ["mug", "tazza"],
  ["pendrive", "chiavetta"],
  ["cartuccia", "toner"],
  ["reflex", "macchina fotografica", "fotocamera"],
  ["lente", "obiettivo"],
  ["faretto", "luce", "pannello led"],
  ["millebolle", "pluriball"],
  ["gaffer", "nastro telato"],
  ["sticker", "adesivi"],
  ["borsa", "zaino"],
  ["auricolari", "cuffie"],
  ["fascetta", "stringicavo"],
  ["thermos", "borraccia"],
  ["pennarello", "marker"],
  ["gomma", "gommapiuma"],
];
const stopWords = new Set(
  "di da del della dei delle per con il lo la i gli le un una e a in su".split(
    " ",
  ),
);
const fields = [
  "name",
  "code",
  "brand",
  "category",
  "supplier",
  "aliases",
  "note",
] as const;

const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Mark}/gu, "")
    .replace(/(\d),(\d)/g, "$1.$2");
const squash = (text: string) => plain(text).replace(/[^a-z0-9]/g, "");

const units: Record<string, [group: string, factor: number]> = {
  mm: ["mm", 1],
  cm: ["mm", 10],
  m: ["mm", 1000],
  ml: ["ml", 1],
  cl: ["ml", 10],
  l: ["ml", 1000],
  g: ["g", 1],
  kg: ["g", 1000],
};
const unitNames: Record<string, string> = {
  metri: "m",
  metro: "m",
  litri: "l",
  litro: "l",
};
const measure =
  /(?<![a-z\d.])(\d+(?:\.\d+)?)((?:\s*x\s*\d+(?:\.\d+)?)*)\s*(mm|cm|ml|cl|kg|metri|metro|litri|litro|m|l|g)\b/g;

/** Drops the vowels that Italian changes between singular and plural. */
const root = (word: string) =>
  /\d/.test(word) || word.length < 4
    ? word
    : word.replace(/[aeiou]{1,2}$/, "").replace(/([cg])h$/, "$1");

interface Token {
  word: string;
  at: number;
}
/**
 * Words with their position. "5 cm" and "50mm" become the same word, and
 * "60 x 40 cm" gives both sides. An entry of the index also keeps the bare
 * number and the joined form of "roll-up", in the same position.
 */
function tokens(text: string, forIndex = false): Token[] {
  const list: Token[] = [];
  let at = 0;
  const prepared = plain(text)
    .replace(measure, (_, first: string, more: string, unit: string) => {
      const name = unitNames[unit] ?? unit;
      const values = [first, ...more.split("x").map((value) => value.trim())];
      return ` ${values
        .filter(Boolean)
        .map((value) => value + "_" + name)
        .join(" ")} `;
    })
    .replace(/(\d)\s*x\s*(?=\d)/g, "$1 ");
  for (const part of prepared.split(/[^a-z0-9._-]+/)) {
    const bits = part
      .split("-")
      .map((bit) => bit.replace(/^\.+|\.+$/g, ""))
      .filter(Boolean);
    const start = at;
    for (const bit of bits) {
      const [, value, unit] = /^([\d.]+)_([a-z]+)$/.exec(bit) ?? [];
      if (value === undefined || unit === undefined)
        list.push({ word: bit, at });
      else {
        const [group, factor] = units[unit]!;
        list.push({ word: Math.round(Number(value) * factor) + group, at });
        if (forIndex) list.push({ word: value, at });
      }
      at++;
    }
    if (forIndex && bits.length > 1 && !/\d/.test(part))
      list.push({ word: bits.join(""), at: start });
  }
  return list;
}
const words = (text: string) => tokens(text).map(({ word }) => word);

/** Typing errors between two words, or more than the limit when there are too many. */
function typos(a: string, b: string, limit: number) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let lowest = i;
    for (let j = 1; j <= b.length; j++) {
      let value = Math.min(
        last[j]! + 1,
        row[j - 1]! + 1,
        last[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        value = Math.min(value, before[j - 2]! + 1);
      row[j] = value;
      lowest = Math.min(lowest, value);
    }
    if (lowest > limit) return limit + 1;
    before = last;
    last = row;
  }
  return last[b.length]!;
}
const allowedTypos = (word: string) =>
  /\d/.test(word) || word.length < 4 ? 0 : word.length < 8 ? 1 : 2;

const otherNames = new Map<string, string[][]>();
for (const group of synonyms)
  for (const name of group) {
    const key = words(name).map(root).join(" ");
    const others = group
      .filter((other) => other !== name)
      .map((other) => words(other).map(root));
    otherNames.set(key, [...(otherNames.get(key) ?? []), ...others]);
  }

const states: [RegExp, string, (stock: ArticleStock) => boolean][] = [
  [
    /\bda\s+(ri)?ordinare\b/,
    "Da riordinare",
    ({ free, coming, minimum }) => free + coming < minimum,
  ],
  [
    /\b(sotto\s*scorta|in\s+esaurimento|scars[oiae])\b/,
    "Sotto scorta",
    ({ free, minimum }) => free < minimum,
  ],
  [
    /\b(esaurit[oiae]|finit[oiae]|a\s+zero)\b/,
    "Esauriti",
    ({ free }) => free <= 0,
  ],
  [/\b(in\s+arrivo|ordinat[oiae])\b/, "In arrivo", ({ coming }) => coming > 0],
  [
    /\b(in\s+prestito|prestat[oiae]|consegnat[oiae])\b/,
    "In prestito",
    ({ lent }) => lent > 0,
  ],
  [/\bdisponibil[ei]\b/, "Disponibili", ({ free }) => free > 0],
];

interface Position {
  /** Position of the field in `fields`: the name counts most. */
  field: number;
  at: number;
}
/** How a word was found. A lower kind is a stronger match. */
interface Match extends Position {
  typo: number;
  kind: 0 | 1 | 2 | 3;
  root: string;
}
const prefix = 1;
const synonym = 2;
const similar = 3;
type Matches = Map<number, Match>;

export interface ArticleIndex {
  articles: ArticleText[];
  codes: string[];
  entries: Map<string, Map<number, Position>>;
  /** Roots by their first one, two and three letters. */
  heads: Map<string, string[]>;
}

export function indexArticles(articles: ArticleText[]): ArticleIndex {
  const entries: ArticleIndex["entries"] = new Map();
  articles.forEach((article, id) => {
    fields.forEach((name, field) => {
      for (const { word, at } of tokens(article[name], true)) {
        const key = root(word);
        let seen = entries.get(key);
        if (!seen) entries.set(key, (seen = new Map()));
        const known = seen.get(id);
        if (!known || known.field > field) seen.set(id, { field, at });
      }
    });
  });
  const heads: ArticleIndex["heads"] = new Map();
  for (const word of entries.keys())
    for (let length = 1; length <= Math.min(word.length, 3); length++) {
      const head = word.slice(0, length);
      const list = heads.get(head);
      if (list) list.push(word);
      else heads.set(head, [word]);
    }
  return {
    articles,
    codes: articles.map(({ code }) => squash(code)),
    entries,
    heads,
  };
}

/** The best match of one word in each article. */
function lookUp(
  { entries, heads }: ArticleIndex,
  word: string,
  unfinished: boolean,
): Matches {
  const wanted = root(word);
  const found: Matches = new Map();
  const take = (key: string, typo: number, kind: Match["kind"]) => {
    for (const [id, position] of entries.get(key) ?? []) {
      const known = found.get(id);
      const order = known
        ? typo - known.typo || kind - known.kind || position.field - known.field
        : -1;
      if (order < 0) found.set(id, { ...position, typo, kind, root: key });
    }
  };
  take(wanted, 0, 0);
  if (unfinished || wanted.length > 2)
    for (const key of heads.get(word.slice(0, 3)) ??
      heads.get(wanted.slice(0, 3)) ??
      [])
      if (key !== wanted && (key.startsWith(word) || key.startsWith(wanted)))
        take(key, 0, prefix);
  for (const other of otherNames.get(wanted) ?? [])
    if (other.length === 1) take(other[0]!, 0, synonym);
    else takeTogether(entries, found, other, synonym);
  const limit = allowedTypos(word);
  if (limit)
    for (const key of entries.keys()) {
      if (/\d/.test(key) || key.length < 3) continue;
      let distance = typos(wanted, key, limit);
      // The last word may be half written as well as wrong.
      if (
        distance > limit &&
        unfinished &&
        wanted.length > 4 &&
        key.length > wanted.length &&
        typos(wanted, key.slice(0, wanted.length), 1) <= 1
      )
        distance = 1;
      if (distance && distance <= limit) take(key, distance, similar);
    }
  return found;
}

/** Articles that have every one of these roots. */
function takeTogether(
  entries: ArticleIndex["entries"],
  found: Matches,
  roots: string[],
  kind: Match["kind"],
) {
  for (const [id, position] of entries.get(roots[0]!) ?? [])
    if (!found.has(id) && roots.every((key) => entries.get(key)?.has(id)))
      found.set(id, { ...position, typo: 0, kind, root: roots[0]! });
}

interface Term {
  typed: string;
  found: Matches;
}
/** Two words that name one thing, such as "post it", count as one. */
function readTerms(index: ArticleIndex, text: string): Term[] {
  const { entries } = index;
  const list = words(text).filter(
    (word, _, all) => !stopWords.has(word) || all.length === 1,
  );
  const terms: Term[] = [];
  for (let i = 0; i < list.length; i++) {
    const word = list[i]!;
    const next = list[i + 1];
    const pair = next && otherNames.get(root(word) + " " + root(next));
    if (next && pair) {
      const found: Matches = new Map();
      takeTogether(entries, found, [root(word), root(next)], 0);
      for (const roots of pair) takeTogether(entries, found, roots, synonym);
      terms.push({ typed: word + " " + next, found });
      i++;
    } else if (next && entries.has(root(word + next))) {
      terms.push({
        typed: word + next,
        found: lookUp(index, word + next, false),
      });
      i++;
    } else
      terms.push({
        typed: word,
        found: lookUp(index, word, i === list.length - 1),
      });
  }
  return terms;
}

type Filter = (stock: ArticleStock) => boolean;
/** Takes states and places out of the sentence. The rest is text to look for. */
function readFilters(query: string, places: Set<string>) {
  let text = plain(query).trim();
  const labels: string[] = [];
  const tests: Filter[] = [];
  for (const [pattern, label, test] of states)
    if (pattern.test(text)) {
      labels.push(label);
      tests.push(test);
      text = text.replace(pattern, " ");
    }
  const inside = (code: string) => {
    tests.push(({ places: kept }) =>
      kept.some((place) => place === code || place.startsWith(code + "-")),
    );
    return " ";
  };
  text = text
    .replace(
      /\b(?:(?:scaffale|ripiano|posto)\s+)?([a-z0-9]{1,12})-(\d{1,2})(?:-(\d{1,2}))?\b/g,
      (all, shelf: string, column: string, level?: string) => {
        const code = [
          shelf.toUpperCase(),
          column.padStart(2, "0"),
          ...(level ? [level] : []),
        ].join("-");
        if (![...places].some((place) => (place + "-").startsWith(code + "-")))
          return all;
        labels.push("Posto " + code);
        return inside(code);
      },
    )
    .replace(/\bscaffale\s+([a-z0-9]{1,12})\b/g, (_, shelf: string) => {
      labels.push("Scaffale " + shelf.toUpperCase());
      return inside(shelf.toUpperCase());
    });
  return {
    text: text.trim(),
    labels,
    keep: (stock: ArticleStock) => tests.every((test) => test(stock)),
  };
}

/** Pieces of a name. The odd ones hold a word that matched. */
function markName(name: string, roots: string[]) {
  const pieces = [""];
  for (const part of name.split(
    /(\d[\d.,]*\s*(?:mm|cm|ml|cl|kg|m|l|g)\b|\s+)/,
  )) {
    if (!part) continue;
    const marked = tokens(part, true).some(({ word }) =>
      roots.includes(root(word)),
    );
    if (marked !== (pieces.length % 2 === 0)) pieces.push("");
    pieces[pieces.length - 1] += part;
  }
  return pieces;
}

interface Ranked {
  id: number;
  matches: Match[];
  /** Compared in order. Lower comes first. */
  keys: number[];
}
export function searchArticles(
  index: ArticleIndex,
  stock: ArticleStock[],
  query: string,
): SearchResult {
  const { articles, codes } = index;
  const result: SearchResult = {
    filters: [],
    dropped: [],
    corrected: [],
    hits: [],
  };
  const places = new Set(stock.flatMap((entry) => entry.places));
  const { text, labels, keep } = readFilters(query, places);
  result.filters = labels;
  const kept = (id: number) => keep(stock[id]!);
  const hit = (
    id: number,
    reason: SearchHit["reason"],
    matches: Match[] = [],
  ): SearchHit => ({
    id: articles[id]!.id,
    name: markName(
      articles[id]!.name,
      matches.map((match) => match.root),
    ),
    reason,
  });
  const digits = text.replace(/\s/g, "");
  if (/^\d{8,14}$/.test(digits)) {
    result.hits = articles.flatMap(({ barcode }, id) =>
      barcode === digits && kept(id) ? [hit(id, "barcode")] : [],
    );
    return result;
  }
  if (!text) {
    // Only a filter: what is closest to its end comes first.
    const left = (id: number) => stock[id]!.free / (stock[id]!.minimum || 1);
    if (labels.length)
      result.hits = articles
        .map((_, id) => id)
        .filter(kept)
        .sort((a, b) => left(a) - left(b))
        .map((id) => hit(id, ""));
    return result;
  }

  const rank = (terms: Term[]): Ranked[] => {
    const [first, ...others] = terms;
    const ranked: Ranked[] = [];
    for (const id of first?.found.keys() ?? []) {
      if (!kept(id) || !others.every(({ found }) => found.has(id))) continue;
      const matches = terms.map(({ found }) => found.get(id)!);
      const inName = matches
        .filter(({ field }) => field === 0)
        .map(({ at }) => at);
      let gap = 0;
      for (let i = 1; i < inName.length; i++)
        gap += Math.min(4, Math.abs(inName[i]! - inName[i - 1]! - 1));
      const { moves, free } = stock[id]!;
      ranked.push({
        id,
        matches,
        keys: [
          matches.reduce((sum, { typo }) => sum + typo, 0),
          matches.filter(({ kind }) => kind === synonym).length,
          matches.reduce((sum, { field }) => sum + field, 0),
          matches.filter(({ kind }) => kind === prefix).length,
          gap,
          inName.length ? Math.min(...inName) : 9,
          -Math.round(Math.log2(1 + moves)),
          free > 0 ? 0 : 1,
        ],
      });
    }
    return ranked.sort((a, b) => {
      const key = a.keys.findIndex((value, i) => value !== b.keys[i]);
      return key < 0
        ? articles[a.id]!.name.localeCompare(articles[b.id]!.name, "it")
        : a.keys[key]! - b.keys[key]!;
    });
  };

  const code = squash(text);
  const byCode =
    code.length > 1 && /\d/.test(code)
      ? codes
          .map((value, id) => ({ id, value }))
          .filter(({ id, value }) => value.includes(code) && kept(id))
          .map(({ id, value }) => ({
            id,
            order: value === code ? 0 : value.startsWith(code) ? 1 : 2,
          }))
          .sort(
            (a, b) =>
              a.order - b.order || stock[b.id]!.moves - stock[a.id]!.moves,
          )
      : [];
  let terms = readTerms(index, text);
  let ranked = rank(terms);
  while (!ranked.length && !byCode.length && terms.length > 1) {
    // The word that nobody has goes first, then the most common one.
    const worth = ({ found }: Term) =>
      found.size ? Math.log(1 + articles.length / (1 + found.size)) : -1;
    const weakest = terms.reduce((a, b) => (worth(b) < worth(a) ? b : a));
    result.dropped.push(weakest.typed);
    terms = terms.filter((term) => term !== weakest);
    ranked = rank(terms);
  }
  const best = ranked[0];
  terms.forEach(({ typed }, i) => {
    const match = best?.matches[i];
    if (!best || !match?.typo) return;
    const read = words(
      fields.map((name) => articles[best.id]![name]).join(" . "),
    ).find((word) => root(word) === match.root);
    result.corrected.push({ typed, read: read ?? match.root });
  });
  // A correction is a guess. With clean matches in the list, guesses stay out.
  if (best?.keys[0] === 0) ranked = ranked.filter(({ keys }) => keys[0] === 0);
  const hits = ranked.map(({ id, keys, matches }) =>
    hit(
      id,
      keys[0]
        ? "similar"
        : matches.some(
              ({ kind, field }) =>
                kind === synonym || fields[field] === "aliases",
            )
          ? "synonym"
          : "",
      matches,
    ),
  );
  const coded = byCode.map(({ id }) => hit(id, "code"));
  // Clean words of the name win over a code that only contains the same digits.
  const namesFirst =
    best?.keys[0] === 0 && best.keys[2] === 0 && byCode[0]?.order !== 0;
  const [first, then] = namesFirst ? [hits, coded] : [coded, hits];
  const listed = new Set(first.map(({ id }) => id));
  result.hits = [...first, ...then.filter(({ id }) => !listed.has(id))];
  return result;
}
