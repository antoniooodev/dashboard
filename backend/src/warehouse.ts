import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { reserveCreation, uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";
import {
  indexArticles,
  type ArticleIndex,
  type ArticleStock,
} from "./warehouse-search.js";

const levels = ["read", "move", "manage"] as const;
export type Level = (typeof levels)[number];
export const isLevel = (value: unknown): value is Level =>
  levels.some((level) => level === value);

export interface Warehouse {
  db: PoolClient;
  workspace: string;
  user: string;
  level: Level;
  /** Set once this request writes. What it reads is not yet true for others. */
  writing?: boolean;
}

function databaseError(error: unknown): never {
  if (error instanceof HttpException || !(error instanceof Error)) throw error;
  const code = "code" in error ? error.code : undefined;
  if (code === "42501") throw new ForbiddenException();
  if (code === "PT400" || code === "23514" || code === "22003")
    throw new BadRequestException("Invalid warehouse data");
  if (code === "PT404") throw new NotFoundException();
  if (code === "PT409" || code === "23505")
    throw new ConflictException("Warehouse data changed");
  // A reference to something that is not in this workspace.
  if (code === "PT422" || code === "23503")
    throw new UnprocessableEntityException("Not possible with this stock");
  throw error;
}

/** Runs with the caller's level. The row policies check it again. */
export function inWarehouse<T>(
  req: Request,
  workspace: string,
  needed: Level,
  action: (warehouse: Warehouse) => Promise<T>,
) {
  return inWorkspace(session(req), workspace, "warehouse", async (db, user) => {
    const { rows } = await db.query<{ level: Level | null }>(
      "SELECT stock_level($1) AS level",
      [workspace],
    );
    const level = rows[0]?.level;
    if (!level || levels.indexOf(level) < levels.indexOf(needed))
      throw new ForbiddenException();
    return action({ db, workspace, user, level }).catch(databaseError);
  });
}

/**
 * A change that must happen once, even when its answer gets lost and the
 * request comes back. Writers of one workspace take turns.
 */
export function changeStock<T>(
  req: Request,
  workspace: string,
  needed: Level,
  fields: unknown[],
  action: (warehouse: Warehouse, id: string) => Promise<T>,
  { catalogue = false } = {},
): Promise<T | { id: string }> {
  const key = req.get("idempotency-key");
  if (!key) throw new BadRequestException("An idempotency key is required");
  return inWarehouse(req, workspace, needed, async (warehouse) => {
    const { db, user } = warehouse;
    await startChange(warehouse, catalogue);
    const { id, replay } = await reserveCreation(
      db,
      workspace,
      user,
      "warehouse",
      key,
      fields.map((value) => JSON.stringify(value) ?? ""),
    );
    return replay ? { id } : action(warehouse, id);
  });
}
export function startChange(warehouse: Warehouse, catalogue = false) {
  warehouse.writing = true;
  return warehouse.db.query("SELECT start_stock_change($1,$2)", [
    warehouse.workspace,
    catalogue,
  ]);
}

/** Reads one body without trusting any of its values. */
export function reader(body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new BadRequestException();
  const get = (key: string): unknown => Reflect.get(body, key);
  const missing = (value: unknown) =>
    value === undefined || value === null || value === "";
  const text = (key: string, limit: number) => {
    const value = missing(get(key)) ? "" : get(key);
    if (typeof value !== "string" || /[\0\p{Surrogate}]/u.test(value))
      throw new BadRequestException(key);
    const trimmed = value.trim();
    if (trimmed.length > limit) throw new BadRequestException(key);
    return trimmed;
  };
  const number = (key: string, minimum: number, maximum: number) => {
    const value = get(key);
    if (missing(value)) return null;
    if (
      typeof value !== "number" ||
      !(value >= minimum && value <= maximum) ||
      Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6
    )
      throw new BadRequestException(key);
    return value;
  };
  const id = (key: string) => {
    const value = get(key);
    if (missing(value)) return null;
    if (typeof value !== "string" || !uuid.test(value))
      throw new BadRequestException(key);
    return value.toLowerCase();
  };
  return {
    get,
    text,
    id,
    number,
    required<T>(key: string, value: T | null) {
      if (value === null || value === "") throw new BadRequestException(key);
      return value;
    },
    quantity: (key: string) => {
      const value = number(key, 0.001, 1e9);
      if (value === null) throw new BadRequestException(key);
      return value;
    },
    integer(key: string, minimum: number, maximum: number) {
      const value = number(key, minimum, maximum);
      if (value !== null && !Number.isInteger(value))
        throw new BadRequestException(key);
      return value;
    },
    day(key: string) {
      const value = text(key, 10);
      if (!value) return null;
      if (
        !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value
      )
        throw new BadRequestException(key);
      return value;
    },
    choice<T extends string>(key: string, values: readonly T[]) {
      const value = values.find((one) => one === get(key));
      if (!value) throw new BadRequestException(key);
      return value;
    },
    list(key: string, limit: number) {
      const value = get(key);
      if (!Array.isArray(value) || !value.length || value.length > limit)
        throw new BadRequestException(key);
      return value.map(reader);
    },
  };
}

interface ArticleRow {
  id: string;
  name: string;
  code: string;
  barcode: string | null;
  shape: string;
  unit: string;
  project_id: string | null;
  category: string;
  brand: string;
  aliases: string;
  note: string;
  supplier: string;
  suppliers: string;
}
interface NumbersRow {
  id: string;
  home: string | null;
  places: string[] | null;
  fixed: number | null;
  hand: number;
  held: number;
  lent: number;
  coming: number;
  moves: number;
  used: number;
  squares: number;
  days: number;
  lead: number | null;
  lot: number | null;
}
export interface StockNumbers extends ArticleStock {
  hand: number;
  held: number;
  /** Null when the warehouse works the minimum out. */
  fixed: number | null;
  perDay: number;
  /** Kept against a busy week while an order travels. */
  reserve: number;
  lead: number;
  lot: number | null;
}
interface Snapshot {
  catalogue: string;
  stamp: string;
  articles: ArticleRow[];
  index: ArticleIndex;
  numbers: StockNumbers[];
}
const articlesQuery = `SELECT i.id,i.name,i.code,i.barcode,i.shape,i.unit,i.project_id,i.category,i.brand,i.aliases,i.note,
    coalesce((SELECT o.supplier FROM stock_offers o WHERE (o.workspace_id,o.item_id)=(i.workspace_id,i.id) AND o.preferred),'') AS supplier,
    coalesce((SELECT string_agg(o.supplier,' . ' ORDER BY o.preferred DESC,o.supplier) FROM stock_offers o
      WHERE (o.workspace_id,o.item_id)=(i.workspace_id,i.id)),'') AS suppliers
  FROM stock_items i WHERE i.workspace_id=$1 AND i.archived_at IS NULL ORDER BY i.id`;
/** Pieces used come from exits that nobody took back. Loans are not use. */
const numbersQuery = `WITH recent AS (
    SELECT m.item_id,m.occurred_at::date AS day,
      CASE WHEN m.kind='out' AND m.reverses IS NULL AND NOT EXISTS (
        SELECT FROM stock_movements r WHERE (r.workspace_id,r.reverses)=(m.workspace_id,m.id)
      ) THEN m.quantity ELSE 0 END AS used
    FROM stock_movements m WHERE m.workspace_id=$1 AND m.occurred_at>now()-interval '90 days'
  ), daily AS (
    SELECT item_id,day,count(*) AS moves,sum(used) AS used FROM recent GROUP BY item_id,day
  ), activity AS (
    SELECT item_id,sum(moves)::int AS moves,sum(used)::float8 AS used,sum(used*used)::float8 AS squares FROM daily GROUP BY item_id
  ), kept AS (
    SELECT b.item_id,sum(b.quantity)::float8 AS hand,array_agg(p.code ORDER BY b.quantity DESC,p.code) AS places
    FROM stock_balances b JOIN stock_places p ON (p.workspace_id,p.id)=(b.workspace_id,b.place_id)
    WHERE b.workspace_id=$1 AND b.quantity>0 GROUP BY b.item_id
  ), reserved AS (
    SELECT item_id,sum(quantity-taken)::float8 AS held FROM stock_reservations
    WHERE workspace_id=$1 AND released_at IS NULL AND until_on>=current_date GROUP BY item_id
  ), loans AS (
    SELECT item_id,sum(CASE kind WHEN 'loan' THEN quantity ELSE -quantity END)::float8 AS lent
    FROM stock_movements WHERE workspace_id=$1 AND kind IN ('loan','return') GROUP BY item_id
  ), arriving AS (
    SELECT l.item_id,sum(greatest(l.quantity-l.received,0))::float8 AS coming FROM stock_order_lines l
    JOIN stock_orders o ON (o.workspace_id,o.id)=(l.workspace_id,l.order_id)
    WHERE l.workspace_id=$1 AND o.closed_at IS NULL GROUP BY l.item_id
  )
  SELECT i.id,h.code AS home,k.places,i.min_quantity::float8 AS fixed,coalesce(k.hand,0) AS hand,coalesce(r.held,0) AS held,
    coalesce(l.lent,0) AS lent,coalesce(a.coming,0) AS coming,coalesce(u.moves,0) AS moves,coalesce(u.used,0) AS used,
    coalesce(u.squares,0) AS squares,least(90,greatest(14,current_date-i.created_at::date+1)) AS days,
    o.lead_days AS lead,o.lot_quantity::float8 AS lot
  FROM stock_items i
  LEFT JOIN stock_places h ON (h.workspace_id,h.id)=(i.workspace_id,i.place_id)
  LEFT JOIN stock_offers o ON (o.workspace_id,o.item_id)=(i.workspace_id,i.id) AND o.preferred
  LEFT JOIN activity u ON u.item_id=i.id LEFT JOIN kept k ON k.item_id=i.id
  LEFT JOIN reserved r ON r.item_id=i.id LEFT JOIN loans l ON l.item_id=i.id
  LEFT JOIN arriving a ON a.item_id=i.id
  WHERE i.workspace_id=$1 AND i.archived_at IS NULL ORDER BY i.id`;

const usualLead = 7;
/** Nineteen weeks out of twenty go by without running out. */
const confidence = 1.65;
const tidy = (value: number) => Math.round(value * 1000) / 1000;

function toNumbers(row: NumbersRow): StockNumbers {
  const lead = row.lead ?? usualLead;
  const perDay = row.used / row.days;
  const spread = Math.sqrt(
    Math.max(0, row.squares / row.days - perDay * perDay),
  );
  const reserve = Math.ceil(confidence * spread * Math.sqrt(lead));
  return {
    hand: row.hand,
    held: row.held,
    free: tidy(row.hand - row.held),
    lent: row.lent,
    coming: row.coming,
    moves: row.moves,
    places: [
      ...new Set([...(row.home ? [row.home] : []), ...(row.places ?? [])]),
    ],
    fixed: row.fixed,
    minimum: row.fixed ?? Math.ceil(perDay * lead) + reserve,
    perDay: tidy(perDay),
    reserve,
    lead,
    lot: row.lot,
  };
}

// Every member who reaches the module may read these, so one copy serves them
// all. Another workspace never shares it, and any change makes it stale.
const snapshots = new Map<string, Snapshot>();
const snapshotLimit = 32;

export async function readSnapshot({
  db,
  workspace,
  writing,
}: Pick<Warehouse, "db" | "workspace" | "writing">): Promise<Snapshot> {
  // Reservations end and use changes with the day, not only with a movement.
  const { rows } = await db.query<{ stamp: string; catalogue: string }>(
    `SELECT coalesce(s.revision,0)||'/'||current_date AS stamp,coalesce(s.catalogue_revision,0)::text AS catalogue
     FROM (VALUES(1)) one LEFT JOIN stock_state s ON s.workspace_id=$1`,
    [workspace],
  );
  const { stamp, catalogue } = rows[0]!;
  const known = writing ? undefined : snapshots.get(workspace);
  if (known?.stamp === stamp) {
    // The least recently used copy leaves first.
    snapshots.delete(workspace);
    snapshots.set(workspace, known);
    return known;
  }
  const current = known?.catalogue === catalogue ? known : undefined;
  const articles =
    current?.articles ??
    (await db.query<ArticleRow>(articlesQuery, [workspace])).rows;
  const numbers = (await db.query<NumbersRow>(numbersQuery, [workspace])).rows;
  if (articles.some(({ id }, i) => id !== numbers[i]?.id))
    // Somebody added an article between the two reads. The next one agrees.
    throw new ConflictException("Warehouse data changed");
  const next: Snapshot = {
    stamp,
    catalogue,
    articles,
    index:
      current?.index ??
      indexArticles(
        articles.map(({ suppliers, ...article }) => ({
          ...article,
          supplier: suppliers,
        })),
      ),
    numbers: numbers.map(toNumbers),
  };
  if (writing) return next;
  snapshots.delete(workspace);
  snapshots.set(workspace, next);
  const [oldest] = snapshots.keys();
  if (snapshots.size > snapshotLimit && oldest) snapshots.delete(oldest);
  return next;
}

/** What a list shows of one article. Costs are not part of it. */
export function summary({ articles, numbers }: Snapshot, position: number) {
  const { id, name, code, barcode, shape, unit, project_id } =
    articles[position]!;
  const { hand, held, free, lent, coming, minimum, places, moves } =
    numbers[position]!;
  return {
    id,
    name,
    code,
    barcode,
    shape,
    unit,
    project_id,
    place: places[0] ?? null,
    hand,
    held,
    free,
    lent,
    coming,
    minimum,
    moves,
  };
}
export type ArticleSummary = ReturnType<typeof summary>;

/** Articles that will run out before an order can arrive, by supplier. */
export function reorderProposals(snapshot: Snapshot) {
  const suppliers = new Map<
    string,
    {
      item: ArticleSummary;
      quantity: number;
      lead: number;
      days: number | null;
    }[]
  >();
  snapshot.numbers.forEach((entry, position) => {
    const missing = entry.minimum - entry.free - entry.coming;
    if (missing <= 0) return;
    const lot = entry.lot ?? Math.max(entry.minimum, 1);
    const { supplier } = snapshot.articles[position]!;
    const lines = suppliers.get(supplier) ?? [];
    lines.push({
      item: summary(snapshot, position),
      quantity: tidy(Math.ceil(missing / lot) * lot),
      lead: entry.lead,
      days: entry.perDay ? Math.floor(entry.free / entry.perDay) : null,
    });
    suppliers.set(supplier, lines);
  });
  return [...suppliers]
    .map(([supplier, lines]) => ({
      supplier,
      lines: lines.sort((a, b) => a.item.name.localeCompare(b.item.name, "en")),
    }))
    .sort(
      (a, b) =>
        // Articles without a supplier wait at the end.
        Number(!a.supplier) - Number(!b.supplier) ||
        a.supplier.localeCompare(b.supplier, "en"),
    );
}
