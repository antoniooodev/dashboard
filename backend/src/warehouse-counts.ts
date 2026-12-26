import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import {
  changeStock,
  inWarehouse,
  reader,
  startChange,
  type Warehouse,
} from "./warehouse.js";

/** What a shelf should hold: pieces that are there, and articles whose place it is. */
const expectedLines = `SELECT DISTINCT b.item_id,b.place_id FROM stock_balances b
    JOIN stock_places p ON (p.workspace_id,p.id)=(b.workspace_id,b.place_id)
    WHERE b.workspace_id=$1 AND p.shelf=$2 AND b.quantity>0
  UNION SELECT i.id,i.place_id FROM stock_items i JOIN stock_places p ON (p.workspace_id,p.id)=(i.workspace_id,i.place_id)
    WHERE i.workspace_id=$1 AND p.shelf=$2 AND i.archived_at IS NULL`;
const item = `jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'barcode',i.barcode,'shape',i.shape,'unit',i.unit,'project_id',i.project_id)`;

/** A van or a room is one place and has no positions. */
const rack = `EXISTS(SELECT FROM stock_places p WHERE (p.workspace_id,p.shelf)=(c.workspace_id,c.shelf) AND p.code<>p.shelf)`;

interface Count {
  shelf: string;
  rack: boolean;
  status: string;
  created_by: string;
}
async function readCount({ db, workspace }: Warehouse, id: string) {
  const { rows } = await db.query<Count>(
    `SELECT c.shelf,${rack} AS rack,c.status,c.created_by FROM stock_counts c WHERE c.workspace_id=$1 AND c.id=$2`,
    [workspace, id],
  );
  if (!rows[0]) throw new NotFoundException();
  return rows[0];
}
/** Differences reach the shelves as corrections, so a count never erases a movement made meanwhile. */
const applyDifferences = ({ db, workspace, user }: Warehouse, count: string) =>
  db.query(
    `INSERT INTO stock_movements(workspace_id,id,item_id,kind,quantity,from_place,to_place,count_id,reason,actor_id)
     SELECT workspace_id,gen_random_uuid(),item_id,'correct',abs(counted-expected),
       CASE WHEN counted<expected THEN place_id END,CASE WHEN counted>expected THEN place_id END,count_id,'count',$3
     FROM stock_count_lines WHERE workspace_id=$1 AND count_id=$2 AND counted<>expected`,
    [workspace, count, user],
  );
const close = (
  { db, workspace, user }: Warehouse,
  count: string,
  status: string,
) =>
  db.query(
    "UPDATE stock_counts SET status=$3,closed_by=$4,closed_at=now() WHERE workspace_id=$1 AND id=$2",
    [workspace, count, status, user],
  );

@Controller("workspaces/:workspace/warehouse/counts")
export class WarehouseCountsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWarehouse(req, workspace, "move", async ({ db, level }) => {
      const { rows: shelves } = await db.query(
        `SELECT s.shelf,s.rack,s.places,busy.articles,busy.busy,last.closed_at AS counted_at,last.name AS counted_by,
           -- What moves a lot is counted every month, the rest every three.
           (coalesce(last.closed_at,now())+CASE WHEN last.closed_at IS NULL THEN interval '0' WHEN busy.busy THEN interval '30 days'
             ELSE interval '90 days' END)::date AS due_on,
           CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('id',r.id,'status',r.status,'by',stock_person($1,r.created_by),
             'counted',(SELECT count(*) FROM stock_count_lines l WHERE (l.workspace_id,l.count_id)=($1,r.id))) END AS running
         FROM (SELECT shelf,bool_or(code<>shelf) AS rack,count(*)::int AS places FROM stock_places WHERE workspace_id=$1 GROUP BY shelf) s
         LEFT JOIN LATERAL (
           SELECT (SELECT count(DISTINCT b.item_id)::int FROM stock_balances b JOIN stock_places p
               ON (p.workspace_id,p.id)=(b.workspace_id,b.place_id) WHERE b.workspace_id=$1 AND p.shelf=s.shelf AND b.quantity>0) AS articles,
             (SELECT count(*)>=20 FROM stock_movements m JOIN stock_places p ON p.workspace_id=m.workspace_id
               AND p.id IN (m.from_place,m.to_place) WHERE m.workspace_id=$1 AND p.shelf=s.shelf
               AND m.occurred_at>now()-interval '30 days') AS busy
         ) busy ON true
         LEFT JOIN LATERAL (
           SELECT c.closed_at,stock_person($1,c.created_by)->>'name' AS name FROM stock_counts c
           WHERE c.workspace_id=$1 AND c.shelf=s.shelf AND c.status='applied' ORDER BY c.closed_at DESC LIMIT 1
         ) last ON true
         LEFT JOIN stock_counts r ON r.workspace_id=$1 AND r.shelf=s.shelf AND r.status IN ('open','review')
         ORDER BY s.shelf`,
        [workspace],
      );
      if (level !== "manage") return { shelves, reviews: [] };
      const { rows: reviews } = await db.query(
        `SELECT c.id,c.shelf,${rack} AS rack,stock_person($1,c.created_by) AS by,
           jsonb_agg(jsonb_build_object('item',${item},'place',p.code,'expected',l.expected,'counted',l.counted) ORDER BY p.code,i.name) AS lines,
           round(sum((l.counted-l.expected)*o.unit_cost),2)::float8 AS value
         FROM stock_counts c JOIN stock_count_lines l ON (l.workspace_id,l.count_id)=(c.workspace_id,c.id) AND l.counted<>l.expected
         JOIN stock_items i ON (i.workspace_id,i.id)=(l.workspace_id,l.item_id)
         JOIN stock_places p ON (p.workspace_id,p.id)=(l.workspace_id,l.place_id)
         LEFT JOIN stock_offers o ON (o.workspace_id,o.item_id)=(l.workspace_id,l.item_id) AND o.preferred
         WHERE c.workspace_id=$1 AND c.status='review' GROUP BY c.workspace_id,c.id,c.shelf,c.created_by,c.created_at ORDER BY c.created_at`,
        [workspace],
      );
      return { shelves, reviews };
    });
  }

  @Post() start(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const shelf = body.required("shelf", body.text("shelf", 12));
    return changeStock(
      req,
      workspace,
      "move",
      ["count", shelf],
      async ({ db, user }, id) => {
        const { rowCount } = await db.query(
          `INSERT INTO stock_counts(workspace_id,id,shelf,created_by) SELECT $1,$2,$3,$4
           WHERE EXISTS(SELECT FROM stock_places WHERE workspace_id=$1 AND shelf=$3)`,
          [workspace, id, shelf, user],
        );
        if (!rowCount) throw new NotFoundException();
        return { id };
      },
    );
  }

  /** The balance stays out of the answer, so that it does not guide the count. */
  @Get(":id") read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWarehouse(req, workspace, "move", async (warehouse) => {
      const { shelf, rack, status, created_by } = await readCount(
        warehouse,
        id,
      );
      const { rows: lines } = await warehouse.db.query(
        `SELECT ${item} AS item,p.id AS place_id,p.code AS place,l.counted::float8 AS counted
         FROM (${expectedLines} UNION SELECT item_id,place_id FROM stock_count_lines WHERE workspace_id=$1 AND count_id=$3) wanted
         JOIN stock_items i ON i.workspace_id=$1 AND i.id=wanted.item_id
         JOIN stock_places p ON p.workspace_id=$1 AND p.id=wanted.place_id
         LEFT JOIN stock_count_lines l ON (l.workspace_id,l.count_id,l.item_id,l.place_id)=($1,$3,i.id,p.id)
         ORDER BY p.code,i.name`,
        [workspace, shelf, id],
      );
      return {
        id,
        shelf,
        rack,
        status,
        own: created_by === warehouse.user,
        lines,
      };
    });
  }

  @Put(":id/lines") line(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const article = body.required("item_id", body.id("item_id"));
    const place = body.required("place_id", body.id("place_id"));
    const counted = body.required("counted", body.number("counted", 0, 1e9));
    return inWarehouse(req, workspace, "move", async (warehouse) => {
      const { db, user } = warehouse;
      // The balance must not move between the reading and the line.
      await startChange(warehouse);
      const { shelf, status } = await readCount(warehouse, id);
      if (status !== "open") throw new ConflictException();
      const { rowCount } = await db.query(
        `INSERT INTO stock_count_lines(workspace_id,count_id,item_id,place_id,expected,counted,counted_by)
         SELECT $1,$2,$3,p.id,coalesce((SELECT b.quantity FROM stock_balances b
           WHERE (b.workspace_id,b.item_id,b.place_id)=($1,$3,p.id)),0),$5,$6
         FROM stock_places p WHERE p.workspace_id=$1 AND p.id=$4 AND p.shelf=$7
         ON CONFLICT(workspace_id,count_id,item_id,place_id) DO UPDATE
           SET expected=excluded.expected,counted=excluded.counted,counted_by=excluded.counted_by,counted_at=now()`,
        [workspace, id, article, place, counted, user, shelf],
      );
      if (!rowCount) throw new BadRequestException();
      return { counted };
    });
  }

  @Post(":id/submit") submit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWarehouse(req, workspace, "move", async (warehouse) => {
      const { db } = warehouse;
      await startChange(warehouse);
      const { shelf, status } = await readCount(warehouse, id);
      if (status !== "open") throw new ConflictException();
      const { rows } = await db.query<{ missing: number; different: number }>(
        `SELECT (SELECT count(*)::int FROM (${expectedLines}) e WHERE NOT EXISTS(SELECT FROM stock_count_lines l
             WHERE (l.workspace_id,l.count_id,l.item_id,l.place_id)=($1,$3,e.item_id,e.place_id))) AS missing,
           (SELECT count(*)::int FROM stock_count_lines WHERE workspace_id=$1 AND count_id=$3 AND counted<>expected) AS different`,
        [workspace, shelf, id],
      );
      const { missing, different } = rows[0]!;
      if (missing) throw new BadRequestException("lines");
      if (different)
        await db.query(
          "UPDATE stock_counts SET status='review' WHERE workspace_id=$1 AND id=$2",
          [workspace, id],
        );
      else await close(warehouse, id, "applied");
      return { different };
    });
  }

  @Post(":id/decision") decide(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const decision = reader(input).choice("decision", [
      "apply",
      "recount",
    ] as const);
    return inWarehouse(req, workspace, "manage", async (warehouse) => {
      const { db } = warehouse;
      await startChange(warehouse);
      const { status } = await readCount(warehouse, id);
      if (status !== "review") throw new ConflictException();
      if (decision === "apply") {
        await applyDifferences(warehouse, id);
        await close(warehouse, id, "applied");
      } else {
        // Only what did not match has to be counted again.
        await db.query(
          "DELETE FROM stock_count_lines WHERE workspace_id=$1 AND count_id=$2 AND counted<>expected",
          [workspace, id],
        );
        await db.query(
          "UPDATE stock_counts SET status='open' WHERE workspace_id=$1 AND id=$2",
          [workspace, id],
        );
      }
      return { decision };
    });
  }

  @Post(":id/cancel") cancel(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWarehouse(req, workspace, "move", async (warehouse) => {
      await startChange(warehouse);
      const { status, created_by } = await readCount(warehouse, id);
      if (created_by !== warehouse.user && warehouse.level !== "manage")
        throw new NotFoundException();
      if (status !== "open" && status !== "review")
        throw new ConflictException();
      await close(warehouse, id, "cancelled");
      return { cancelled: true };
    });
  }
}
