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
  Query,
  Req,
} from "@nestjs/common";
import { Temporal } from "@js-temporal/polyfill";
import type { Request } from "express";
import { field, reserveCreation } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

const currencies = new Set(Intl.supportedValuesOf("currency"));
const pageSize = 20;
const draftColumns =
  "id,spent_on,trim_scale(amount)::text AS amount,currency,category,description,revision,'draft' AS status";

function expenseDate(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith("0000")
  )
    throw new BadRequestException();
  try {
    return Temporal.PlainDate.from(value).toString();
  } catch {
    throw new BadRequestException();
  }
}

function expenseCurrency(value: unknown) {
  if (typeof value !== "string" || !currencies.has(value))
    throw new BadRequestException();
  return value;
}

function draftFields(body: unknown) {
  const spentOn = expenseDate(field(body, "spent_on", 10));
  const currency = expenseCurrency(field(body, "currency", 3));
  const rawAmount = field(body, "amount", 23);
  const match = /^(0|[1-9]\d{0,17})(?:\.(\d{1,4}))?$/.exec(rawAmount);
  const fractionDigits = new Intl.NumberFormat("en", {
    style: "currency",
    currency,
  }).resolvedOptions().maximumFractionDigits;
  if (!match || (match[2]?.length ?? 0) > (fractionDigits ?? 4))
    throw new BadRequestException();
  const fraction = match[2]?.replace(/0+$/, "");
  if (match[1] === "0" && !fraction) throw new BadRequestException();
  const amount = fraction ? match[1] + "." + fraction : match[1];
  const category = field(body, "category", 120);
  const description = field(body, "description", 2000);
  if (
    [category, description].some(
      (value) => value.includes("\0") || /\p{Surrogate}/u.test(value),
    )
  )
    throw new BadRequestException();
  return [spentOn, amount, currency, category, description];
}

@Controller("workspaces/:workspace/finance/expenses")
export class ExpensesController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("from") fromInput: unknown,
    @Query("to") toInput: unknown,
    @Query("currency") currencyInput: unknown,
    @Query("before", new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    const from = fromInput === undefined ? null : expenseDate(fromInput);
    const to = toInput === undefined ? null : expenseDate(toInput);
    const currency =
      currencyInput === undefined ? null : expenseCurrency(currencyInput);
    if (from && to && from > to) throw new BadRequestException();
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const { rows } = await db.query(
        `WITH matching AS (
           SELECT * FROM expense_drafts WHERE workspace_id=$1 AND owner_id=$2
             AND ($3::date IS NULL OR spent_on>=$3)
             AND ($4::date IS NULL OR spent_on<=$4)
             AND ($5::text IS NULL OR currency=$5)
         ), page AS (
           SELECT ${draftColumns},created_at FROM matching
           WHERE $6::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM matching WHERE id=$6)
           ORDER BY created_at DESC,id DESC LIMIT $7
         ), totals AS (
           SELECT currency,trim_scale(sum(amount))::text AS amount FROM matching GROUP BY currency
         )
         SELECT coalesce((SELECT json_agg(to_jsonb(page)-'created_at' ORDER BY created_at DESC,id DESC) FROM page),'[]') AS items,
           coalesce((SELECT json_agg(totals ORDER BY currency) FROM totals),'[]') AS totals`,
        [workspace, user, from, to, currency, before ?? null, pageSize + 1],
      );
      const { items, totals } = rows[0];
      return {
        items: items.slice(0, pageSize),
        next: items[pageSize] ? items[pageSize - 1].id : null,
        totals,
      };
    });
  }

  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: unknown,
  ) {
    const fields = draftFields(body);
    const key = req.get("idempotency-key");
    if (!key) throw new BadRequestException();
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const { id, replay } = await reserveCreation(
        db,
        workspace,
        user,
        "expense",
        key,
        fields,
      );
      if (!replay)
        await db.query(
          "INSERT INTO expense_drafts(workspace_id,id,owner_id,spent_on,amount,currency,category,description) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
          [workspace, id, user, ...fields],
        );
      return { id };
    });
  }

  @Get(":id") detail(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const { rows } = await db.query(
        `SELECT ${draftColumns} FROM expense_drafts WHERE workspace_id=$1 AND owner_id=$2 AND id=$3`,
        [workspace, user, id],
      );
      if (!rows[0]) throw new NotFoundException();
      return rows[0];
    });
  }

  @Put(":id") update(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const fields = draftFields(body);
    const revision =
      body && typeof body === "object" ? Reflect.get(body, "revision") : null;
    if (!Number.isInteger(revision) || revision < 1 || revision > 2147483647)
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const { rows } = await db.query(
        `UPDATE expense_drafts SET spent_on=$5,amount=$6,currency=$7,category=$8,description=$9,
           revision=revision+1,updated_at=clock_timestamp()
         WHERE workspace_id=$1 AND owner_id=$2 AND id=$3 AND revision=$4 AND revision<2147483647
         RETURNING ${draftColumns}`,
        [workspace, user, id, revision, ...fields],
      );
      if (rows[0]) return rows[0];
      const existing = await db.query(
        "SELECT 1 FROM expense_drafts WHERE workspace_id=$1 AND owner_id=$2 AND id=$3",
        [workspace, user, id],
      );
      if (!existing.rowCount) throw new NotFoundException();
      throw new ConflictException("Expense draft revision changed");
    });
  }
}
