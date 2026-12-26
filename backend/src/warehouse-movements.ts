import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import { uuid } from "./creation.js";
import { readLanguage } from "./database.js";
import { movementTexts } from "./languages.js";
import {
  changeStock,
  inWarehouse,
  readSnapshot,
  reader,
  startChange,
} from "./warehouse.js";

const pageSize = 50;
const exportLimit = 20000;
const kinds = ["in", "out", "move", "loan", "return", "correct"] as const;
const reasons = [
  "order",
  "back",
  "project",
  "person",
  "sale",
  "broken",
  "other",
] as const;
/** What a list can show. A loan and its return belong together. */
const groups: Record<string, string[]> = {
  in: ["in"],
  out: ["out"],
  moves: ["move"],
  loans: ["loan", "return"],
  corrections: ["correct"],
};

const movements = `SELECT m.id,m.seq,m.kind,m.quantity::float8 AS quantity,m.reason,m.note,m.due_on,m.occurred_at,m.reverses,
    EXISTS(SELECT FROM stock_movements r WHERE (r.workspace_id,r.reverses)=(m.workspace_id,m.id)) AS reversed,
    m.actor_id=app_user_id() AS own,stock_person($1,m.actor_id) AS actor,
    jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'shape',i.shape,'unit',i.unit,'project_id',i.project_id) AS item,
    f.code AS from_place,t.code AS to_place,p.name AS project,o.number AS order_number,o.supplier,
    CASE WHEN m.kind='return' THEN (SELECT stock_person($1,l.person_id) FROM stock_movements l
      WHERE (l.workspace_id,l.id)=(m.workspace_id,m.loan_id)) WHEN m.person_id IS NOT NULL THEN stock_person($1,m.person_id) END AS person
  FROM stock_movements m JOIN stock_items i ON (i.workspace_id,i.id)=(m.workspace_id,m.item_id)
  LEFT JOIN stock_places f ON (f.workspace_id,f.id)=(m.workspace_id,m.from_place)
  LEFT JOIN stock_places t ON (t.workspace_id,t.id)=(m.workspace_id,m.to_place)
  LEFT JOIN projects p ON (p.workspace_id,p.id)=(m.workspace_id,m.project_id)
  LEFT JOIN stock_orders o ON (o.workspace_id,o.id)=(m.workspace_id,m.order_id)
  WHERE m.workspace_id=$1 AND ($2::text[] IS NULL OR m.kind=ANY($2)) AND ($3::uuid IS NULL OR m.item_id=$3)
    AND ($4::uuid IS NULL OR m.actor_id=$4) AND ($5::int IS NULL OR m.occurred_at>=current_date-$5::int)
    AND ($6::bigint IS NULL OR m.seq<$6) ORDER BY m.seq DESC LIMIT $7`;

interface MovementRow {
  id: string;
  seq: string;
  kind: string;
  quantity: number;
  reason: string;
  note: string;
  occurred_at: Date;
  actor: { name: string };
  person: { name: string } | null;
  item: { name: string; code: string; unit: string };
  from_place: string | null;
  to_place: string | null;
  project: string | null;
}

function readFilters(query: Record<string, unknown>) {
  const { kind = "all", article, person, days, before } = query;
  const id = (value: unknown) => {
    if (value === undefined || value === "") return null;
    if (typeof value !== "string" || !uuid.test(value))
      throw new BadRequestException();
    return value;
  };
  const count = (value: unknown, limit: number) => {
    if (value === undefined || value === "") return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > limit)
      throw new BadRequestException();
    return number;
  };
  if (typeof kind !== "string" || (kind !== "all" && !(kind in groups)))
    throw new BadRequestException();
  return [
    groups[kind] ?? null,
    id(article),
    id(person),
    count(days, 3660),
    count(before, Number.MAX_SAFE_INTEGER),
  ] as const;
}
const readMovements = async (
  db: PoolClient,
  workspace: string,
  filters: ReturnType<typeof readFilters>,
  limit: number,
) =>
  (await db.query<MovementRow>(movements, [workspace, ...filters, limit])).rows;

/** Spreadsheets run a cell that starts like a formula. */
const cell = (value: string | number | null) => {
  const text = String(value ?? "");
  const safe =
    typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return `"${safe.replaceAll('"', '""')}"`;
};
@Controller("workspaces/:workspace/warehouse")
export class WarehouseMovementsController {
  @Get("movements") list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query() query: Record<string, unknown>,
  ) {
    const filters = readFilters(query);
    return inWarehouse(req, workspace, "read", async ({ db }) => {
      const rows = await readMovements(db, workspace, filters, pageSize + 1);
      const items = rows.slice(0, pageSize);
      return {
        items,
        next: rows.length > pageSize ? items.at(-1)!.seq : null,
      };
    });
  }

  @Get("movements.csv")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Cache-Control", "no-store")
  export(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query() query: Record<string, unknown>,
  ) {
    const filters = readFilters(query);
    return inWarehouse(req, workspace, "read", async ({ db, user }) => {
      const language = await readLanguage(db, user);
      const { file, heads, kinds } = movementTexts[language];
      const rows = await readMovements(db, workspace, filters, exportLimit);
      // Spreadsheets expect a semicolon wherever the comma keeps decimals.
      const separator = language === "en" ? "," : ";";
      const quantity = (value: number) =>
        language === "en" ? value : String(value).replace(".", ",");
      const lines = [
        heads,
        ...rows.map((row) => [
          row.occurred_at.toISOString(),
          kinds[row.kind as keyof typeof kinds],
          row.item.code,
          row.item.name,
          quantity(row.quantity),
          row.item.unit,
          row.from_place,
          row.to_place,
          row.person?.name ?? null,
          row.project,
          row.actor.name,
          row.note,
        ]),
      ];
      res.attachment(file + ".csv");
      return (
        "\uFEFF" +
        lines.map((line) => line.map(cell).join(separator)).join("\r\n") +
        "\r\n"
      );
    });
  }

  @Post("movements") record(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const movement = {
      item: body.required("item_id", body.id("item_id")),
      kind: body.choice("kind", kinds),
      quantity: body.quantity("quantity"),
      from: body.id("from_place"),
      to: body.id("to_place"),
      person: body.id("person_id"),
      project: body.id("project_id"),
      loan: body.id("loan_id"),
      reason: body.get("reason") ? body.choice("reason", reasons) : "other",
      note: body.text("note", 500),
      due: body.day("due_on"),
    };
    return changeStock(
      req,
      workspace,
      movement.kind === "correct" ? "manage" : "move",
      ["movement", movement],
      async ({ db, user }, id) => {
        await db.query(
          `INSERT INTO stock_movements(workspace_id,id,item_id,kind,quantity,from_place,to_place,person_id,project_id,loan_id,reason,note,due_on,actor_id)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            workspace,
            id,
            movement.item,
            movement.kind,
            movement.quantity,
            movement.from,
            movement.to,
            movement.person,
            movement.project,
            movement.loan,
            movement.reason,
            movement.note,
            movement.due,
            user,
          ],
        );
        return { id };
      },
    );
  }

  /** A mistake stays in the register next to the movement that undoes it. */
  @Post("movements/:id/reverse") reverse(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) movement: string,
  ) {
    return changeStock(
      req,
      workspace,
      "move",
      ["reverse", movement],
      async ({ db, user, level }, id) => {
        // People undo what they recorded. A manager undoes anything.
        const { rowCount } = await db.query(
          `INSERT INTO stock_movements(workspace_id,id,item_id,kind,quantity,from_place,to_place,project_id,order_id,reason,reverses,actor_id)
           SELECT workspace_id,$3,item_id,CASE kind WHEN 'in' THEN 'out' WHEN 'out' THEN 'in' ELSE kind END,
             quantity,to_place,from_place,project_id,order_id,reason,id,$4
           FROM stock_movements WHERE workspace_id=$1 AND id=$2 AND kind IN ('in','out','move','correct')
             AND (actor_id=$4 OR $5)`,
          [workspace, movement, id, user, level === "manage"],
        );
        if (!rowCount) throw new NotFoundException();
        return { id };
      },
    );
  }

  @Post("reservations") reserve(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: unknown,
  ) {
    const body = reader(input);
    const project = body.required("project_id", body.id("project_id"));
    const until = body.required("until_on", body.day("until_on"));
    const lines = body.list("lines", 100).map((line) => ({
      item: line.required("item_id", line.id("item_id")),
      quantity: line.quantity("quantity"),
    }));
    if (new Set(lines.map(({ item }) => item)).size !== lines.length)
      throw new BadRequestException();
    return changeStock(
      req,
      workspace,
      "move",
      ["reservation", project, until, lines],
      async (warehouse, id) => {
        const { db, user } = warehouse;
        const { articles, numbers } = await readSnapshot(warehouse);
        for (const { item, quantity } of lines) {
          const at = articles.findIndex((article) => article.id === item);
          if (at < 0 || numbers[at]!.free < quantity)
            throw new UnprocessableEntityException();
        }
        const { rowCount } = await db.query(
          `INSERT INTO stock_reservations(workspace_id,id,item_id,project_id,quantity,until_on,created_by)
           SELECT $1,gen_random_uuid(),line.item,$2,line.quantity,$3::date,$4
           FROM unnest($5::uuid[],$6::numeric[]) AS line(item,quantity) WHERE $3::date>=current_date`,
          [
            workspace,
            project,
            until,
            user,
            lines.map(({ item }) => item),
            lines.map(({ quantity }) => quantity),
          ],
        );
        if (!rowCount) throw new BadRequestException();
        return { id };
      },
    );
  }

  @Delete("reservations/:id") release(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWarehouse(req, workspace, "move", async (warehouse) => {
      await startChange(warehouse);
      const { rowCount } = await warehouse.db.query(
        "UPDATE stock_reservations SET released_at=coalesce(released_at,now()) WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!rowCount) throw new NotFoundException();
      return { released: true };
    });
  }
}
