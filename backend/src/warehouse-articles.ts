import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import { randomInt, randomUUID } from "node:crypto";
import type { Request } from "express";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";
import { searchArticles } from "./warehouse-search.js";
import {
  changeStock,
  inWarehouse,
  isLevel,
  readSnapshot,
  reader,
  reorderProposals,
  startChange,
  summary,
  type Warehouse,
} from "./warehouse.js";

const pageSize = 50;
const importLimit = 1000;

/** An EAN-13 in the range that shops leave to internal use. */
function internalBarcode() {
  const digits = "2" + String(randomInt(1e11)).padStart(11, "0");
  const sum = [...digits].reduce(
    (total, digit, i) => total + Number(digit) * (i % 2 ? 3 : 1),
    0,
  );
  return digits + ((10 - (sum % 10)) % 10);
}

type Reader = ReturnType<typeof reader>;
function articleFields(body: Reader) {
  const code = body.text("code", 40).toUpperCase();
  const barcode = body.text("barcode", 14);
  const shape = body.text("shape", 24) || "box";
  if (
    (code && !/^[A-Z0-9][A-Z0-9._/-]*$/.test(code)) ||
    (barcode && !/^\d{8,14}$/.test(barcode)) ||
    !/^[a-z][a-z0-9-]*$/.test(shape)
  )
    throw new BadRequestException();
  return {
    name: body.required("name", body.text("name", 160)),
    code,
    barcode,
    shape,
    project_id: body.id("project_id"),
    category: body.text("category", 80),
    brand: body.text("brand", 80),
    unit: body.text("unit", 20) || "pezzi",
    note: body.text("note", 1000),
    aliases: body.text("aliases", 300),
    place_id: body.id("place_id"),
    minimum: body.number("minimum", 0, 1e9),
  };
}
type ArticleFields = ReturnType<typeof articleFields>;

const offerFields = (body: Reader) => ({
  supplier: body.required("supplier", body.text("supplier", 120)),
  unit_cost: body.number("unit_cost", 0, 1e7),
  lead_days: body.integer("lead_days", 0, 365) ?? 7,
  lot: body.number("lot", 0.001, 1e9),
});
type OfferFields = ReturnType<typeof offerFields>;

/** The next free number after the first letters of the category. */
async function nextCode({ db, workspace }: Warehouse, category: string) {
  const letters = category
    .normalize("NFD")
    .replace(/[^a-z]/gi, "")
    .slice(0, 3)
    .toUpperCase();
  const start = (letters.length === 3 ? letters : "ART") + "-";
  const { rows } = await db.query<{ last: number | null }>(
    "SELECT max(substr(code,5)::int) AS last FROM stock_items WHERE workspace_id=$1 AND code ~ ('^'||$2||'[0-9]{4,8}$')",
    [workspace, start],
  );
  return start + String((rows[0]?.last ?? 0) + 1).padStart(4, "0");
}

async function insertArticle(
  warehouse: Warehouse,
  id: string,
  article: ArticleFields,
) {
  const { db, workspace, user } = warehouse;
  const code = article.code || (await nextCode(warehouse, article.category));
  await db.query(
    `INSERT INTO stock_items(workspace_id,id,name,code,barcode,shape,project_id,category,brand,unit,note,aliases,place_id,min_quantity,created_by)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      workspace,
      id,
      article.name,
      code,
      article.barcode || internalBarcode(),
      article.shape,
      article.project_id,
      article.category,
      article.brand,
      article.unit,
      article.note,
      article.aliases,
      article.place_id,
      article.minimum,
      user,
    ],
  );
  return code;
}

const saveOffer = (
  { db, workspace }: Warehouse,
  item: string,
  offer: OfferFields,
) =>
  db.query(
    `INSERT INTO stock_offers(workspace_id,id,item_id,supplier,unit_cost,lead_days,lot_quantity,preferred)
     VALUES($1,gen_random_uuid(),$2,$3,$4,$5,$6,NOT EXISTS(
       SELECT FROM stock_offers o WHERE (o.workspace_id,o.item_id)=($1,$2) AND o.preferred))
     ON CONFLICT(workspace_id,item_id,supplier) DO UPDATE
       SET unit_cost=excluded.unit_cost,lead_days=excluded.lead_days,lot_quantity=excluded.lot_quantity`,
    [
      workspace,
      item,
      offer.supplier,
      offer.unit_cost,
      offer.lead_days,
      offer.lot,
    ],
  );

const openingStock = (
  { db, workspace, user }: Warehouse,
  item: string,
  place: string,
  quantity: number,
  reason: "import" | "other",
) =>
  db.query(
    `INSERT INTO stock_movements(workspace_id,id,item_id,kind,quantity,to_place,reason,actor_id)
     VALUES($1,gen_random_uuid(),$2,'in',$3,$4,$5,$6)`,
    [workspace, item, quantity, place, reason, user],
  );

@Controller("workspaces/:workspace/warehouse")
export class WarehouseController {
  @Get() overview(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWarehouse(req, workspace, "read", async (warehouse) => {
      const { db, level } = warehouse;
      const snapshot = await readSnapshot(warehouse);
      const { rows } = await db.query<{
        places: number;
        occupied: number;
        shelves: string[];
        role_admin: boolean;
        reviews: number;
        arriving: number;
        moved: number;
      }>(
        `SELECT count(*)::int AS places,
           count(*) FILTER (WHERE EXISTS(SELECT FROM stock_balances b
             WHERE (b.workspace_id,b.place_id)=(p.workspace_id,p.id) AND b.quantity>0))::int AS occupied,
           coalesce(array_agg(DISTINCT p.shelf ORDER BY p.shelf),'{}') AS shelves,
           stock_role_admin($1) AS role_admin,
           (SELECT count(*)::int FROM stock_counts c WHERE c.workspace_id=$1 AND c.status='review') AS reviews,
           (SELECT count(*)::int FROM stock_orders o WHERE o.workspace_id=$1 AND o.closed_at IS NULL) AS arriving,
           (SELECT count(*)::int FROM stock_movements m WHERE m.workspace_id=$1 AND m.occurred_at>now()-interval '7 days') AS moved
         FROM stock_places p WHERE p.workspace_id=$1`,
        [workspace],
      );
      const proposals = reorderProposals(snapshot);
      const used = (key: "category" | "supplier" | "unit") =>
        [...new Set(snapshot.articles.map((article) => article[key]))]
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b, "en"));
      const { reviews, arriving, ...counts } = rows[0]!;
      return {
        level,
        ...counts,
        articles: snapshot.articles.length,
        categories: used("category"),
        suppliers: used("supplier"),
        units: used("unit"),
        reviews: level === "manage" ? reviews : 0,
        // Orders belong to the people who work in the warehouse.
        arriving: level === "read" ? 0 : arriving,
        reorder:
          level === "manage"
            ? {
                articles: proposals.reduce(
                  (sum, { lines }) => sum + lines.length,
                  0,
                ),
                suppliers: proposals.filter(({ supplier }) => supplier).length,
              }
            : null,
      };
    });
  }

  @Get("articles") list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("q") input: unknown = "",
    @Query("after") after: unknown = "0",
  ) {
    const offset = Number(after);
    if (
      typeof input !== "string" ||
      input.length > 160 ||
      /[\0\p{Surrogate}]/u.test(input) ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 1e6
    )
      throw new BadRequestException();
    const query = input.trim();
    return inWarehouse(req, workspace, "read", async (warehouse) => {
      const snapshot = await readSnapshot(warehouse);
      const { articles, index, numbers } = snapshot;
      const position = new Map(articles.map(({ id }, i) => [id, i]));
      const found = query ? searchArticles(index, numbers, query) : null;
      const ordered: { at: number; name?: string[]; reason?: string }[] = found
        ? found.hits.map(({ id, name, reason }) => ({
            at: position.get(id)!,
            name,
            reason,
          }))
        : articles
            .map((_, at) => ({ at }))
            .sort(
              (a, b) =>
                numbers[b.at]!.moves - numbers[a.at]!.moves ||
                articles[a.at]!.name.localeCompare(articles[b.at]!.name, "en"),
            );
      return {
        total: ordered.length,
        filters: found?.filters ?? [],
        dropped: found?.dropped ?? [],
        corrected: found?.corrected ?? [],
        items: ordered
          .slice(offset, offset + pageSize)
          .map(({ at, name, reason }) => ({
            ...summary(snapshot, at),
            ...(name && { marks: name }),
            ...(reason && { reason }),
          })),
        next:
          ordered.length > offset + pageSize ? String(offset + pageSize) : null,
      };
    });
  }

  @Post("articles") create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const article = articleFields(body);
    const quantity = body.number("quantity", 0, 1e9) ?? 0;
    const offer = body.get("offer")
      ? offerFields(reader(body.get("offer")))
      : null;
    if (quantity && !article.place_id)
      throw new BadRequestException("place_id");
    return changeStock(
      req,
      workspace,
      "manage",
      ["article", article, quantity, offer],
      async (warehouse, id) => {
        await insertArticle(warehouse, id, article);
        if (offer) await saveOffer(warehouse, id, offer);
        if (quantity)
          await openingStock(
            warehouse,
            id,
            article.place_id!,
            quantity,
            "other",
          );
        return { id };
      },
      { catalogue: true },
    );
  }

  @Get("articles/:id") article(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWarehouse(req, workspace, "read", async (warehouse) => {
      const { db, level } = warehouse;
      const { rows } = await db.query<{ archived: boolean }>(
        `SELECT i.id,i.name,i.code,i.barcode,i.shape,i.project_id,i.category,i.brand,i.unit,i.note,i.aliases,i.place_id,
           i.min_quantity::float8 AS minimum,i.version,i.archived_at IS NOT NULL AS archived,
           coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'code',p.code,'quantity',b.quantity) ORDER BY b.quantity DESC,p.code)
             FROM stock_balances b JOIN stock_places p ON (p.workspace_id,p.id)=(b.workspace_id,b.place_id)
             WHERE (b.workspace_id,b.item_id)=(i.workspace_id,i.id) AND b.quantity>0),'[]') AS places,
           coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'project_id',r.project_id,'project',p.name,
               'quantity',r.quantity-r.taken,'until_on',r.until_on) ORDER BY r.until_on,r.id)
             FROM stock_reservations r JOIN projects p ON (p.workspace_id,p.id)=(r.workspace_id,r.project_id)
             WHERE (r.workspace_id,r.item_id)=(i.workspace_id,i.id) AND r.released_at IS NULL
               AND r.until_on>=current_date AND r.taken<r.quantity),'[]') AS reservations,
           coalesce((SELECT jsonb_agg(l ORDER BY l.due_on NULLS LAST,l.since) FROM (
             SELECT m.id,m.person_id,stock_person($1,m.person_id) AS person,m.due_on,m.occurred_at AS since,m.note,
               m.quantity-coalesce((SELECT sum(b.quantity) FROM stock_movements b
                 WHERE (b.workspace_id,b.loan_id)=(m.workspace_id,m.id)),0) AS quantity
             FROM stock_movements m WHERE (m.workspace_id,m.item_id)=(i.workspace_id,i.id) AND m.kind='loan'
           ) l WHERE l.quantity>0),'[]') AS loans,
           coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'number',o.number,'supplier',o.supplier,
               'expected_on',o.expected_on,'quantity',greatest(l.quantity-l.received,0)) ORDER BY o.number)
             FROM stock_order_lines l JOIN stock_orders o ON (o.workspace_id,o.id)=(l.workspace_id,l.order_id)
             WHERE (l.workspace_id,l.item_id)=(i.workspace_id,i.id) AND o.closed_at IS NULL AND l.received<l.quantity),'[]') AS orders,
           coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.id,'supplier',o.supplier,'lead_days',o.lead_days,
               'preferred',o.preferred)||CASE WHEN $3 THEN jsonb_build_object('unit_cost',o.unit_cost,'lot',o.lot_quantity)
               ELSE '{}' END ORDER BY o.preferred DESC,o.supplier)
             FROM stock_offers o WHERE (o.workspace_id,o.item_id)=(i.workspace_id,i.id)),'[]') AS offers
         FROM stock_items i WHERE i.workspace_id=$1 AND i.id=$2`,
        // Only who works in the warehouse sees what things cost.
        [workspace, id, level !== "read"],
      );
      const found = rows[0];
      if (!found) throw new NotFoundException();
      if (found.archived) return { ...found, stock: null };
      const snapshot = await readSnapshot(warehouse);
      const at = snapshot.articles.findIndex((article) => article.id === id);
      const { perDay, reserve, lead, lot } = snapshot.numbers[at]!;
      return {
        ...found,
        stock: {
          ...summary(snapshot, at),
          per_day: perDay,
          reserve,
          lead,
          lot,
        },
      };
    });
  }

  @Put("articles/:id") change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const article = articleFields(body);
    const version = body.required("version", body.integer("version", 1, 2e9));
    body.required("code", article.code);
    return inWarehouse(req, workspace, "manage", async (warehouse) => {
      await startChange(warehouse, true);
      const { rowCount } = await warehouse.db.query(
        `UPDATE stock_items SET name=$4,code=$5,barcode=$6,shape=$7,project_id=$8,category=$9,brand=$10,unit=$11,
           note=$12,aliases=$13,place_id=$14,min_quantity=$15,version=version+1
         WHERE workspace_id=$1 AND id=$2 AND version=$3 AND archived_at IS NULL`,
        [
          workspace,
          id,
          version,
          article.name,
          article.code,
          article.barcode || null,
          article.shape,
          article.project_id,
          article.category,
          article.brand,
          article.unit,
          article.note,
          article.aliases,
          article.place_id,
          article.minimum,
        ],
      );
      if (!rowCount) throw new ConflictException();
      return { version: version + 1 };
    });
  }

  /** Its history stays. An article with pieces somewhere cannot leave. */
  @Put("articles/:id/archived") archive(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const version = body.required("version", body.integer("version", 1, 2e9));
    const archived = body.get("archived");
    if (typeof archived !== "boolean") throw new BadRequestException();
    return inWarehouse(req, workspace, "manage", async (warehouse) => {
      const { db } = warehouse;
      await startChange(warehouse, true);
      if (archived) {
        const { rows } = await db.query<{ busy: boolean }>(
          `SELECT EXISTS(SELECT FROM stock_balances WHERE workspace_id=$1 AND item_id=$2 AND quantity>0)
             OR (SELECT coalesce(sum(CASE kind WHEN 'loan' THEN quantity ELSE -quantity END),0)>0 FROM stock_movements
               WHERE workspace_id=$1 AND item_id=$2 AND kind IN ('loan','return')) AS busy`,
          [workspace, id],
        );
        if (rows[0]!.busy) throw new UnprocessableEntityException();
      }
      const { rowCount } = await db.query(
        `UPDATE stock_items SET archived_at=CASE WHEN $4 THEN now() END,version=version+1
         WHERE workspace_id=$1 AND id=$2 AND version=$3`,
        [workspace, id, version, archived],
      );
      if (!rowCount) throw new ConflictException();
      return { version: version + 1 };
    });
  }

  @Put("articles/:id/offers") offer(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const offer = offerFields(reader(input));
    return inWarehouse(req, workspace, "manage", async (warehouse) => {
      await startChange(warehouse, true);
      await saveOffer(warehouse, id, offer);
      return { saved: true };
    });
  }

  @Put("articles/:id/offers/:offer/preferred") prefer(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("offer", ParseUUIDPipe) offer: string,
  ) {
    return inWarehouse(req, workspace, "manage", async (warehouse) => {
      const { db } = warehouse;
      await startChange(warehouse, true);
      await db.query(
        "UPDATE stock_offers SET preferred=false WHERE workspace_id=$1 AND item_id=$2 AND preferred",
        [workspace, id],
      );
      const { rowCount } = await db.query(
        "UPDATE stock_offers SET preferred=true WHERE workspace_id=$1 AND item_id=$2 AND id=$3",
        [workspace, id, offer],
      );
      if (!rowCount) throw new NotFoundException();
      return { saved: true };
    });
  }

  @Delete("articles/:id/offers/:offer") removeOffer(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("offer", ParseUUIDPipe) offer: string,
  ) {
    return inWarehouse(req, workspace, "manage", async (warehouse) => {
      await startChange(warehouse, true);
      await warehouse.db.query(
        "DELETE FROM stock_offers WHERE workspace_id=$1 AND item_id=$2 AND id=$3",
        [workspace, id, offer],
      );
      return { removed: true };
    });
  }

  @Get("places") places(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWarehouse(req, workspace, "read", async ({ db }) => {
      const { rows } = await db.query(
        `SELECT p.id,p.code,p.shelf,coalesce(jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'code',i.code,
             'shape',i.shape,'unit',i.unit,'project_id',i.project_id,'quantity',b.quantity) ORDER BY i.name)
           FILTER (WHERE i.id IS NOT NULL),'[]') AS items
         FROM stock_places p
         LEFT JOIN stock_balances b ON (b.workspace_id,b.place_id)=(p.workspace_id,p.id) AND b.quantity>0
         LEFT JOIN stock_items i ON (i.workspace_id,i.id)=(b.workspace_id,b.item_id)
         WHERE p.workspace_id=$1 GROUP BY p.workspace_id,p.id ORDER BY p.code`,
        [workspace],
      );
      return { places: rows };
    });
  }

  @Post("places") createPlaces(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const shelf = body.text("shelf", 12).toUpperCase();
    const columns = body.integer("columns", 0, 40) ?? 0;
    const shelves = body.integer("levels", 1, 20) ?? 1;
    if (!/^[A-Z0-9]{1,12}$/.test(shelf)) throw new BadRequestException("shelf");
    // Without columns it is one place, such as a van or a room.
    const codes = columns
      ? Array.from({ length: columns }, (_, column) =>
          Array.from(
            { length: shelves },
            (__, level) =>
              `${shelf}-${String(column + 1).padStart(2, "0")}-${level + 1}`,
          ),
        ).flat()
      : [shelf];
    return changeStock(
      req,
      workspace,
      "manage",
      ["places", codes],
      async ({ db }, id) => {
        const { rowCount } = await db.query(
          `INSERT INTO stock_places(workspace_id,id,code) SELECT $1,gen_random_uuid(),unnest($2::text[])
           ON CONFLICT(workspace_id,code) DO NOTHING`,
          [workspace, codes],
        );
        if (!rowCount) throw new ConflictException();
        return { id, created: rowCount };
      },
    );
  }

  @Delete("places/:id") removePlace(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWarehouse(req, workspace, "manage", async (warehouse) => {
      await startChange(warehouse);
      // A place that a movement names stays, and the reference says so.
      const { rowCount } = await warehouse.db.query(
        "DELETE FROM stock_places WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!rowCount) throw new NotFoundException();
      return { removed: true };
    });
  }

  /** Reads every row first. Nothing is written until the whole sheet is right. */
  @Post("import") importRows(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const rows = body.get("rows");
    if (!Array.isArray(rows) || !rows.length || rows.length > importLimit)
      throw new BadRequestException("rows");
    const problems: { row: number; field: string }[] = [];
    const parsed = rows.flatMap((row: unknown, at) => {
      try {
        const line = reader(row);
        const place = line.text("place", 20).toUpperCase();
        if (place && !/^[A-Z0-9]{1,12}(-\d{2}(-\d{1,2})?)?$/.test(place))
          throw new BadRequestException("place");
        const quantity = line.number("quantity", 0, 1e9) ?? 0;
        if (quantity && !place) throw new BadRequestException("place");
        return [
          {
            at,
            place,
            quantity,
            article: articleFields(line),
            offer: line.text("supplier", 120) ? offerFields(line) : null,
          },
        ];
      } catch (error) {
        if (!(error instanceof BadRequestException)) throw error;
        problems.push({ row: at, field: error.message });
        return [];
      }
    });
    for (const key of ["code", "barcode"] as const) {
      const seen = new Set<string>();
      for (const { at, article } of parsed) {
        const value = article[key];
        if (value && seen.has(value)) problems.push({ row: at, field: key });
        seen.add(value);
      }
    }
    const apply = body.get("apply") === true;
    const check = async ({ db }: Warehouse) => {
      const { rows: taken } = await db.query<{
        code: string;
        barcode: string | null;
      }>(
        "SELECT code,barcode FROM stock_items WHERE workspace_id=$1 AND (code=ANY($2) OR barcode=ANY($3))",
        [
          workspace,
          parsed.map(({ article }) => article.code),
          parsed.map(({ article }) => article.barcode),
        ],
      );
      for (const { at, article } of parsed)
        for (const key of ["code", "barcode"] as const)
          if (article[key] && taken.some((one) => one[key] === article[key]))
            problems.push({ row: at, field: key });
      return problems;
    };
    if (!apply)
      return inWarehouse(req, workspace, "manage", async (warehouse) => ({
        ready: parsed.length,
        problems: await check(warehouse),
      }));
    return changeStock(
      req,
      workspace,
      "manage",
      ["import", rows],
      async (warehouse, id) => {
        if ((await check(warehouse)).length)
          throw new UnprocessableEntityException();
        const { db } = warehouse;
        await db.query(
          `INSERT INTO stock_places(workspace_id,id,code) SELECT $1,gen_random_uuid(),code
           FROM (SELECT DISTINCT unnest($2::text[]) AS code) wanted WHERE code<>'' ON CONFLICT DO NOTHING`,
          [workspace, parsed.map(({ place }) => place)],
        );
        const { rows: places } = await db.query<{ id: string; code: string }>(
          "SELECT id,code FROM stock_places WHERE workspace_id=$1",
          [workspace],
        );
        const known = new Map(places.map((place) => [place.code, place.id]));
        for (const { article, place, quantity, offer } of parsed) {
          const item = randomUUID();
          const place_id = known.get(place) ?? null;
          await insertArticle(warehouse, item, { ...article, place_id });
          if (offer) await saveOffer(warehouse, item, offer);
          if (quantity && place_id)
            await openingStock(warehouse, item, place_id, quantity, "import");
        }
        return { id, created: parsed.length };
      },
      { catalogue: true },
    );
  }

  /** To whom something can be handed. */
  @Get("people") people(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWarehouse(req, workspace, "move", async ({ db }) => {
      const { rows } = await db.query<{ people: unknown[] }>(
        "SELECT read_stock_people($1) AS people",
        [workspace],
      );
      return { people: rows[0]!.people };
    });
  }

  @Get("roles") roles(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWarehouse(req, workspace, "read", async ({ db, user }) => {
      const { rows } = await db.query("SELECT * FROM read_stock_roles($1)", [
        workspace,
      ]);
      return { people: rows.map((row) => ({ ...row, own: row.id === user })) };
    });
  }

  @Put("roles/:member") role(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("member", ParseUUIDPipe) member: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const level = body.get("level");
    const revision = body.required(
      "revision",
      body.integer("revision", 0, 2e9),
    );
    if (!isLevel(level)) throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "warehouse",
      async (db) => {
        const { rows } = await db
          .query<{ revision: number }>(
            "SELECT change_stock_role($1,$2,$3,$4) AS revision",
            [workspace, member, level, revision],
          )
          .catch((error: { code?: string }) => {
            if (error.code === "42501" || error.code === "PT404")
              throw new NotFoundException();
            if (error.code === "PT409") throw new ConflictException();
            throw error;
          });
        return { level, revision: rows[0]!.revision };
      },
      { changeAccess: true },
    );
  }
}
