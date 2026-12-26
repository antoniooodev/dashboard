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
  Req,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import {
  changeStock,
  inWarehouse,
  readSnapshot,
  reader,
  reorderProposals,
  startChange,
} from "./warehouse.js";

const recentOrders = 10;

@Controller("workspaces/:workspace/warehouse/orders")
export class WarehouseOrdersController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWarehouse(req, workspace, "move", async (warehouse) => {
      const { db, level } = warehouse;
      const { rows: orders } = await db.query(
        `WITH listed AS (
           (SELECT * FROM stock_orders WHERE workspace_id=$1 AND closed_at IS NULL)
           UNION ALL
           (SELECT * FROM stock_orders WHERE workspace_id=$1 AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT $2)
         )
         SELECT o.id,o.number,o.supplier,o.expected_on,o.created_at,o.closed_at,
           jsonb_agg(jsonb_build_object('item',jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'shape',i.shape,
             'unit',i.unit,'project_id',i.project_id,'place_id',i.place_id),'quantity',l.quantity,'received',l.received,
             'unit_cost',l.unit_cost) ORDER BY i.name) AS lines
         FROM listed o JOIN stock_order_lines l ON (l.workspace_id,l.order_id)=(o.workspace_id,o.id)
         JOIN stock_items i ON (i.workspace_id,i.id)=(l.workspace_id,l.item_id)
         GROUP BY o.id,o.number,o.supplier,o.expected_on,o.created_at,o.closed_at
         ORDER BY o.closed_at DESC NULLS FIRST,o.expected_on NULLS LAST,o.number`,
        [workspace, recentOrders],
      );
      if (level !== "manage") return { orders, proposals: [] };
      const proposals = reorderProposals(await readSnapshot(warehouse));
      const { rows: costs } = await db.query<{
        item_id: string;
        unit_cost: number | null;
      }>(
        "SELECT item_id,unit_cost::float8 AS unit_cost FROM stock_offers WHERE workspace_id=$1 AND preferred AND item_id=ANY($2)",
        [
          workspace,
          proposals.flatMap(({ lines }) => lines.map(({ item }) => item.id)),
        ],
      );
      const cost = new Map(
        costs.map(({ item_id, unit_cost }) => [item_id, unit_cost]),
      );
      return {
        orders,
        proposals: proposals.map(({ supplier, lines }) => ({
          supplier,
          lines: lines.map((line) => ({
            ...line,
            unit_cost: cost.get(line.item.id) ?? null,
          })),
        })),
      };
    });
  }

  /** One order for each supplier. All of them are created, or none. */
  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: unknown,
  ) {
    const orders = reader(input)
      .list("orders", 50)
      .map((order) => ({
        supplier: order.required("supplier", order.text("supplier", 120)),
        expected: order.day("expected_on"),
        lines: order.list("lines", 200).map((line) => ({
          item: line.required("item_id", line.id("item_id")),
          quantity: line.quantity("quantity"),
        })),
      }));
    return changeStock(
      req,
      workspace,
      "manage",
      ["orders", orders],
      async ({ db, user }, id) => {
        const created: number[] = [];
        for (const [at, { supplier, expected, lines }] of orders.entries()) {
          const order = at ? randomUUID() : id;
          const items = lines.map(({ item }) => item);
          const { rows } = await db.query<{ number: number }>(
            // Without a day of its own the slowest article decides.
            `INSERT INTO stock_orders(workspace_id,id,number,supplier,expected_on,created_by)
             SELECT $1,$2,coalesce((SELECT max(number) FROM stock_orders WHERE workspace_id=$1),0)+1,$3,
               coalesce($4::date,current_date+(SELECT max(lead_days) FROM stock_offers
                 WHERE workspace_id=$1 AND item_id=ANY($5) AND lower(supplier)=lower($3))),$6
             RETURNING number`,
            [workspace, order, supplier, expected, items, user],
          );
          await db.query(
            `INSERT INTO stock_order_lines(workspace_id,order_id,item_id,quantity,unit_cost)
             SELECT $1,$2,line.item,line.quantity,(SELECT o.unit_cost FROM stock_offers o
               WHERE o.workspace_id=$1 AND o.item_id=line.item AND lower(o.supplier)=lower($5))
             FROM unnest($3::uuid[],$4::numeric[]) AS line(item,quantity)`,
            [
              workspace,
              order,
              items,
              lines.map(({ quantity }) => quantity),
              supplier,
            ],
          );
          created.push(rows[0]!.number);
        }
        return { id, numbers: created };
      },
    );
  }

  /** Records what arrived. The order closes by itself with its last piece. */
  @Post(":id/arrivals") arrive(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) order: string,
    @Body() input: unknown,
  ) {
    const lines = reader(input)
      .list("lines", 200)
      .map((line) => ({
        item: line.required("item_id", line.id("item_id")),
        place: line.required("place_id", line.id("place_id")),
        quantity: line.quantity("quantity"),
      }));
    return changeStock(
      req,
      workspace,
      "move",
      ["arrival", order, lines],
      async ({ db, user }, id) => {
        const { rows } = await db.query<{ open: boolean }>(
          "SELECT closed_at IS NULL AS open FROM stock_orders WHERE workspace_id=$1 AND id=$2",
          [workspace, order],
        );
        if (!rows[0]) throw new NotFoundException();
        if (!rows[0].open) throw new ConflictException();
        await db.query(
          `INSERT INTO stock_movements(workspace_id,id,item_id,kind,quantity,to_place,order_id,reason,actor_id)
           SELECT $1,gen_random_uuid(),line.item,'in',line.quantity,line.place,$2,'order',$3
           FROM unnest($4::uuid[],$5::numeric[],$6::uuid[]) AS line(item,quantity,place)`,
          [
            workspace,
            order,
            user,
            lines.map(({ item }) => item),
            lines.map(({ quantity }) => quantity),
            lines.map(({ place }) => place),
          ],
        );
        const { rowCount } = await db.query(
          `UPDATE stock_orders o SET closed_at=now() WHERE o.workspace_id=$1 AND o.id=$2 AND NOT EXISTS(
             SELECT FROM stock_order_lines l WHERE (l.workspace_id,l.order_id)=($1,$2) AND l.received<l.quantity)`,
          [workspace, order],
        );
        return { id, closed: Boolean(rowCount) };
      },
    );
  }

  /** What is missing will not arrive any more. */
  @Post(":id/close") close(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) order: string,
  ) {
    return inWarehouse(req, workspace, "manage", async (warehouse) => {
      await startChange(warehouse);
      const { rowCount } = await warehouse.db.query(
        "UPDATE stock_orders SET closed_at=coalesce(closed_at,now()) WHERE workspace_id=$1 AND id=$2",
        [workspace, order],
      );
      if (!rowCount) throw new BadRequestException();
      return { closed: true };
    });
  }
}
