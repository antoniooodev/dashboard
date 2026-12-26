import type { Overview } from "../../model";
import { isShape, type Shape } from "../shapes";
import type { PersonSummary } from "../person";
import { useResource, useWorkspace } from "../workspace";

export type Level = NonNullable<Overview["warehouseLevel"]>;

/** What names an article anywhere: in lists, orders, counts and movements. */
export interface ArticleName {
  id: string;
  name: string;
  code: string;
  shape: string;
  unit: string;
  project_id: string | null;
}
export interface Article extends ArticleName {
  barcode: string | null;
  place: string | null;
  hand: number;
  held: number;
  free: number;
  lent: number;
  coming: number;
  minimum: number;
}
export interface FoundArticle extends Article {
  /** Pieces of the name. The odd ones match the query. */
  marks?: string[];
  reason?: "barcode" | "code" | "synonym" | "similar";
}
export interface ArticlePage {
  total: number;
  filters: string[];
  dropped: string[];
  corrected: { typed: string; read: string }[];
  items: FoundArticle[];
  next: string | null;
}
export interface Offer {
  id: string;
  supplier: string;
  lead_days: number;
  preferred: boolean;
  /** Only who works in the warehouse sees costs. */
  unit_cost?: number | null;
  lot?: number | null;
}
export interface Loan {
  id: string;
  person_id: string;
  person: PersonSummary | null;
  quantity: number;
  due_on: string | null;
  since: string;
  note: string;
}
export interface ArticleDetail extends ArticleName {
  barcode: string | null;
  category: string;
  brand: string;
  note: string;
  aliases: string;
  place_id: string | null;
  minimum: number | null;
  version: number;
  archived: boolean;
  places: { id: string; code: string; quantity: number }[];
  reservations: {
    id: string;
    project_id: string;
    project: string;
    quantity: number;
    until_on: string;
  }[];
  loans: Loan[];
  orders: {
    id: string;
    number: number;
    supplier: string;
    expected_on: string | null;
    quantity: number;
  }[];
  offers: Offer[];
  /** Null once the article is archived. */
  stock:
    | (Article & {
        per_day: number;
        reserve: number;
        lead: number;
        lot: number | null;
      })
    | null;
}
export interface Place {
  id: string;
  code: string;
  shelf: string;
  items: (ArticleName & { quantity: number })[];
}
export interface WarehouseOverview {
  places: number;
  occupied: number;
  shelves: string[];
  role_admin: boolean;
  articles: number;
  categories: string[];
  suppliers: string[];
  units: string[];
  reviews: number;
  reorder: { articles: number; suppliers: number } | null;
}
export type MovementKind =
  "in" | "out" | "move" | "loan" | "return" | "correct";
export interface Movement {
  id: string;
  seq: string;
  kind: MovementKind;
  quantity: number;
  reason: string;
  note: string;
  due_on: string | null;
  occurred_at: string;
  reverses: string | null;
  reversed: boolean;
  own: boolean;
  actor: PersonSummary | null;
  person: PersonSummary | null;
  item: ArticleName;
  from_place: string | null;
  to_place: string | null;
  project: string | null;
  order_number: number | null;
  supplier: string | null;
}
export interface OrderLine {
  item: ArticleName & { place_id: string | null };
  quantity: number;
  received: number;
  unit_cost: number | null;
}
export interface Order {
  id: string;
  number: number;
  supplier: string;
  expected_on: string | null;
  created_at: string;
  closed_at: string | null;
  lines: OrderLine[];
}
export interface Proposal {
  supplier: string;
  lines: {
    item: Article;
    quantity: number;
    lead: number;
    days: number | null;
    unit_cost: number | null;
  }[];
}
export interface Orders {
  orders: Order[];
  proposals: Proposal[];
}
export interface Shelf {
  shelf: string;
  /** A van or a room is one place, not a shelf with positions. */
  rack: boolean;
  places: number;
  articles: number;
  busy: boolean;
  counted_at: string | null;
  counted_by: string | null;
  due_on: string;
  running: {
    id: string;
    status: "open" | "review";
    by: PersonSummary | null;
    counted: number;
  } | null;
}
export interface Review {
  id: string;
  shelf: string;
  rack: boolean;
  by: PersonSummary | null;
  value: number | null;
  lines: {
    item: ArticleName;
    place: string;
    expected: number;
    counted: number;
  }[];
}
export interface Counts {
  shelves: Shelf[];
  reviews: Review[];
}

export const useWarehousePath = () =>
  `workspaces/${useWorkspace().id}/warehouse`;
/** Reads one resource of the warehouse. No path reads nothing. */
export function useStock<T>(path: string | null) {
  const base = useWarehousePath();
  return useResource<T>(
    path === null ? null : base + path,
    useWorkspace().revision,
  );
}
/** The rights of the reader. The server decides again on every request. */
export function useRights() {
  const { warehouseLevel } = useWorkspace().overview;
  return {
    moves: warehouseLevel === "move" || warehouseLevel === "manage",
    manages: warehouseLevel === "manage",
  };
}

/** The picture of an article, in the color of its project when it has one. */
export const articleShape = ({ shape }: { shape: string }): Shape =>
  isShape(shape) ? shape : "box";
export function useLook() {
  const { projects } = useWorkspace();
  return (item: Pick<ArticleName, "shape" | "project_id">) => {
    const project = projects.get(item.project_id ?? "");
    return project && { color: project.color, shape: articleShape(item) };
  };
}

const numbers = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 3 });
export const amount = (value: number) => numbers.format(value);
export const euro = (value: number) =>
  value
    .toLocaleString("it-IT", { style: "currency", currency: "EUR" })
    .replace("-", "−");
/** Reads a quantity as people write it, with a comma or a point. */
export function readNumber(text: string) {
  const plain = text.replace(/\s/g, "").replace(",", ".");
  return /^\d+(\.\d{1,3})?$/.test(plain) ? Number(plain) : null;
}
export const typed = (value: number | null | undefined) =>
  value === null || value === undefined ? "" : String(value).replace(".", ",");

const singular: Record<string, string> = {
  pezzi: "pezzo",
  scatole: "scatola",
  confezioni: "confezione",
  metri: "metro",
  rotoli: "rotolo",
  fogli: "foglio",
  paia: "paio",
  litri: "litro",
};
export const shelfName = (shelf: string, rack: boolean) =>
  rack ? "Scaffale " + shelf : shelf;
export const ofShelf = (shelf: string, rack: boolean) =>
  rack ? "dello scaffale " + shelf : "di " + shelf;
export const measure = (value: number, unit: string) =>
  `${amount(value)} ${value === 1 ? (singular[unit] ?? unit) : unit}`;
export const plural = (count: number, one: string, many: string) =>
  `${amount(count)} ${count === 1 ? one : many}`;

/** What the reader has to know first about the stock of an article. */
export function stateOf({ free, coming, minimum, lent }: Article) {
  const arriving = coming > 0 ? `, ${amount(coming)} in arrivo` : "";
  if (free <= 0) return "Finito" + arriving;
  if (free < minimum) return "Sotto scorta" + arriving;
  return lent > 0 ? `${amount(lent)} in prestito` : "Va bene";
}

export const kindLabels: Record<MovementKind, string> = {
  in: "Entrata",
  out: "Uscita",
  move: "Spostamento",
  loan: "Prestito",
  return: "Rientro",
  correct: "Correzione",
};
const reasonLabels: Record<string, string> = {
  back: "Reso",
  sale: "Vendita",
  broken: "Rotto",
  import: "Importazione",
  count: "Conta",
};
/** Why something moved, in a few words. */
export function motive(movement: Movement) {
  const { reverses, order_number, supplier, project, person, kind, reason } =
    movement;
  if (reverses) return "Annulla un movimento";
  if (order_number !== null) return `Ordine ${order_number}, ${supplier}`;
  if (project) return project;
  if (person) return (kind === "return" ? "Da " : "A ") + person.name;
  if (kind === "move" && movement.from_place)
    return "Da " + movement.from_place;
  return reasonLabels[reason] ?? "";
}
/** The quantity with its direction. Something that only moves has none. */
export function change({ kind, quantity, to_place, from_place }: Movement) {
  if (kind === "move") return amount(quantity);
  return (to_place && !from_place ? "+" : "−") + amount(quantity);
}
export const movementPlace = ({ to_place, from_place }: Movement) =>
  to_place ?? from_place ?? "";

export const articleSheet = (id: string, tab = "") =>
  "article:" + id + (tab && "/" + tab);
/** "in", "out", "move", "loan" or "return", then the article and a place or loan. */
export const stockSheet = (kind: string, item = "", from = "") =>
  `stock:${kind}/${item}${from && "/" + from}`;
