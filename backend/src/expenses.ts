import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UnprocessableEntityException,
} from "@nestjs/common";
import { Temporal } from "@js-temporal/polyfill";
import type { Request } from "express";
import type { PoolClient } from "pg";
import writeXlsxFile from "write-excel-file/node";
import { field, reserveCreation, uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";

const currencies = new Set(Intl.supportedValuesOf("currency"));
const pageSize = 20;
const reportPageSize = 50;
const reportCursor =
  /^([A-Z]{3}):(submitted|approved|rejected|cancelled|reimbursed)$/;
const claimActions = new Set(["approve", "reject", "cancel", "reimburse"]);
const expenseStatuses = new Set([
  "draft",
  "submitted",
  "approved",
  "rejected",
  "cancelled",
  "reimbursed",
]);
const draftColumns =
  "e.id,e.spent_on,trim_scale(e.amount)::text AS amount,e.currency,e.category,e.description,e.revision,'draft' AS status";
const projectColumn =
  "CASE WHEN p.id IS NOT NULL THEN json_build_object('id',p.id,'name',p.name) END AS project";
const projectJoin =
  "LEFT JOIN projects p ON p.workspace_id=e.workspace_id AND p.id=e.project_id";
const claimColumn =
  "CASE WHEN c.draft_id IS NOT NULL THEN json_build_object('status',c.status,'revision',c.revision) END AS claim";
const claimJoin =
  "LEFT JOIN finance_expense_claims c ON c.workspace_id=e.workspace_id AND c.draft_id=e.id";

type CurrencyTotal = { currency: string; amount: string };
type ProjectExpenseTotals = {
  expenseTotals: CurrencyTotal[];
  claimTotals: (CurrencyTotal & { status: string })[];
};

export async function readProjectExpenseTotals(
  db: PoolClient,
  workspace: string,
  project: string,
  owner: string,
): Promise<ProjectExpenseTotals> {
  const { rows } = await db.query<CurrencyTotal & { status: string | null }>(
    `SELECT e.currency,c.status,trim_scale(sum(e.amount))::text AS amount
     FROM expense_drafts e ${claimJoin}
     WHERE e.workspace_id=$1 AND e.project_id=$2 AND e.owner_id=$3
       AND (c.status IS NOT NULL OR NOT e.finance_locked)
       AND EXISTS (
         SELECT FROM projects p WHERE p.workspace_id=e.workspace_id AND p.id=e.project_id
       )
     GROUP BY e.currency,c.status ORDER BY e.currency,c.status`,
    [workspace, project, owner],
  );
  const totals: ProjectExpenseTotals = { expenseTotals: [], claimTotals: [] };
  for (const { currency, amount, status } of rows) {
    if (status) totals.claimTotals.push({ currency, amount, status });
    else totals.expenseTotals.push({ currency, amount });
  }
  return totals;
}

function visibleDraft<
  T extends {
    project: { id: string; name: string } | null;
    claim?: { status: string; revision: number } | null;
  },
>({ project, claim, ...draft }: T) {
  return { ...draft, ...(project && { project }), ...(claim && { claim }) };
}

function expenseProject(value: unknown) {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || !uuid.test(value))
    throw new BadRequestException("Invalid expense project");
  return value.toLowerCase();
}

async function requireExpenseProject(
  db: PoolClient,
  workspace: string,
  project: string | null | undefined,
) {
  if (
    project &&
    !(
      await db.query("SELECT 1 FROM projects WHERE workspace_id=$1 AND id=$2", [
        workspace,
        project,
      ])
    ).rowCount
  )
    throw new BadRequestException("Expense project unavailable");
}

function expenseWriteError(error: unknown): never {
  if (error instanceof Error) {
    if ("code" in error && error.code === "PT409")
      throw new ConflictException("Submitted expenses cannot be edited");
    if (
      ("code" in error && error.code === "PT400") ||
      ("constraint" in error && error.constraint === "expense_draft_project")
    )
      throw new BadRequestException("Expense project unavailable");
  }
  throw error;
}

function claimWriteFields(body: unknown, req: Request) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new BadRequestException("Invalid claim fields");
  const revision: unknown = Reflect.get(body, "revision");
  const key = req.get("idempotency-key");
  if (
    typeof revision !== "number" ||
    !Number.isInteger(revision) ||
    revision < 1 ||
    revision > 2147483647 ||
    !key ||
    !uuid.test(key)
  )
    throw new BadRequestException(
      "A revision and idempotency key are required",
    );
  return { body, revision, key };
}

function claimError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT400")
      throw new BadRequestException("Invalid claim fields");
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT409")
      throw new ConflictException("Claim state or revision changed");
    if (error.code === "PT422")
      throw new UnprocessableEntityException(
        "The claim does not satisfy the current Finance policy",
      );
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
  }
  throw error;
}

function claimQuery<T = unknown>(
  req: Request,
  workspace: string,
  query: string,
  parameters: unknown[] | ((storage: boolean) => unknown[]) = [],
  changeAccess = false,
) {
  const token = session(req);
  const tenant = workspace.toLowerCase();
  return inWorkspace(
    token,
    tenant,
    "finance",
    async (db, _user, modules) => {
      const values =
        typeof parameters === "function"
          ? parameters(modules.storage)
          : parameters;
      const {
        rows: [{ value }],
      } = await db
        .query<{ value: T }>(query, [tenant, digest(token), ...values])
        .catch(claimError);
      return value;
    },
    { changeAccess },
  );
}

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

export function exactMoney(body: unknown) {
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
  return { amount, currency };
}

function draftFields(body: unknown) {
  const spentOn = expenseDate(field(body, "spent_on", 10));
  const { amount, currency } = exactMoney(body);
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

const lineKinds = new Set(["item", "charge", "discount", "tax"]);
const lineLimit = 500;

/** Products, charges and taxes of one expense. Together they make its amount. */
function lineFields(body: unknown): unknown[] | null {
  const lines =
    body && typeof body === "object" ? Reflect.get(body, "lines") : undefined;
  if (lines === undefined || lines === null) return null;
  if (!Array.isArray(lines) || !lines.length || lines.length > lineLimit)
    throw new BadRequestException("Invalid expense lines");
  const decimal = (value: unknown, format: RegExp) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string" || !format.test(value))
      throw new BadRequestException("Invalid expense line");
    return value;
  };
  return lines.map((line: unknown) => {
    const kind = field(line, "kind", 10);
    const description = field(line, "description", 300);
    const category = field(line, "category", 120);
    const code = Reflect.get(line as object, "code");
    if (
      !lineKinds.has(kind) ||
      [description, category, ...(code ? [field(line, "code", 60)] : [])].some(
        (value) => /\0|\p{Surrogate}/u.test(value),
      )
    )
      throw new BadRequestException("Invalid expense line");
    const read = (key: string, format: RegExp) =>
      decimal(Reflect.get(line as object, key), format);
    const amount = read("amount", /^-?\d{1,18}(?:\.\d{1,4})?$/);
    if (amount === null) throw new BadRequestException("Invalid expense line");
    return {
      kind,
      description,
      category,
      code: code ? field(line, "code", 60) : null,
      quantity: read("quantity", /^\d{1,12}(?:\.\d{1,4})?$/),
      unit_price: read("unit_price", /^-?\d{1,18}(?:\.\d{1,6})?$/),
      tax_rate: read("tax_rate", /^\d{1,3}(?:\.\d{1,2})?$/),
      amount,
    };
  });
}

@Controller("workspaces/:workspace/finance/expenses")
export class ExpensesController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("from") fromInput: unknown,
    @Query("to") toInput: unknown,
    @Query("currency") currencyInput: unknown,
    @Query("project_id") projectInput: unknown,
    @Query("q") query: unknown,
    @Query("status") status: unknown,
    @Query("before", new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    const from = fromInput === undefined ? null : expenseDate(fromInput);
    const to = toInput === undefined ? null : expenseDate(toInput);
    const currency =
      currencyInput === undefined ? null : expenseCurrency(currencyInput);
    const project = expenseProject(projectInput) ?? null;
    if (
      query !== undefined &&
      (typeof query !== "string" ||
        query.length > 160 ||
        query.includes("\0") ||
        /\p{Surrogate}/u.test(query))
    )
      throw new BadRequestException("Invalid expense search");
    const search = typeof query === "string" ? query.trim() || null : null;
    if (
      status !== undefined &&
      (typeof status !== "string" || !expenseStatuses.has(status))
    )
      throw new BadRequestException("Invalid expense status");
    if (from && to && from > to) throw new BadRequestException();
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const { rows } = await db.query(
        `WITH matching AS (
           SELECT e.* FROM expense_drafts e ${claimJoin} WHERE e.workspace_id=$1 AND e.owner_id=$2
             AND ($3::date IS NULL OR e.spent_on>=$3)
             AND ($4::date IS NULL OR e.spent_on<=$4)
             AND ($5::text IS NULL OR e.currency=$5)
             AND ($7::uuid IS NULL OR (e.project_id=$7 AND EXISTS (
               SELECT FROM projects p WHERE p.workspace_id=e.workspace_id AND p.id=$7
             )))
             AND ($9::text IS NULL OR strpos(lower(e.category),lower($9))>0
               OR strpos(lower(e.description),lower($9))>0)
             AND ($10::text IS NULL OR coalesce(c.status,'draft')=$10)
         ), page AS (
           SELECT ${draftColumns},${projectColumn},${claimColumn},e.created_at
           FROM matching e ${projectJoin} ${claimJoin}
           WHERE $6::uuid IS NULL OR (e.created_at,e.id)<(SELECT created_at,id FROM matching WHERE id=$6)
           ORDER BY e.created_at DESC,e.id DESC LIMIT $8
         ), totals AS (
           SELECT currency,trim_scale(sum(amount))::text AS amount FROM matching GROUP BY currency
         )
         SELECT coalesce((SELECT json_agg(to_jsonb(page)-'created_at' ORDER BY created_at DESC,id DESC) FROM page),'[]') AS items,
           coalesce((SELECT json_agg(totals ORDER BY currency) FROM totals),'[]') AS totals`,
        [
          workspace,
          user,
          from,
          to,
          currency,
          before ?? null,
          project,
          pageSize + 1,
          search,
          status ?? null,
        ],
      );
      const { items, totals } = rows[0];
      return {
        items: items.slice(0, pageSize).map(visibleDraft),
        next: items[pageSize] ? items[pageSize - 1].id : null,
        totals,
      };
    });
  }

  /** What the reader spent in the last six months, by month and by category. */
  @Get("summary") summary(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "finance",
      async (db, user) => {
        const { rows } = await db.query(
          `WITH recent AS MATERIALIZED (
             SELECT to_char(spent_on,'YYYY-MM') AS month,currency,category,amount FROM expense_drafts
             WHERE workspace_id=$1 AND owner_id=$2
               AND spent_on>=date_trunc('month',current_date)-interval '5 months'
               AND spent_on<date_trunc('month',current_date)+interval '1 month'
           ), months AS (
             SELECT month,currency,trim_scale(sum(amount))::text AS amount,count(*)::int AS count
             FROM recent GROUP BY month,currency
           ), categories AS (
             SELECT category,currency,trim_scale(sum(amount))::text AS amount,sum(amount) AS total
             FROM recent GROUP BY category,currency
           )
           SELECT to_char(current_date,'YYYY-MM') AS month,
             coalesce((SELECT json_agg(m ORDER BY m.month,m.currency) FROM months m),'[]') AS months,
             coalesce((SELECT json_agg(json_build_object('category',c.category,'currency',c.currency,'amount',c.amount)
               ORDER BY c.total DESC,c.category) FROM categories c),'[]') AS categories`,
          [workspace, user],
        );
        return rows[0];
      },
      { recordActivity: false },
    );
  }

  @Get("project-options") projectOptions(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(session(req), workspace, "finance", async (db) => {
      const { rows } = await db.query(
        "SELECT id,name FROM projects WHERE workspace_id=$1 ORDER BY name,id",
        [workspace],
      );
      return rows;
    });
  }

  @Get("claim-options") claimOptions(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return claimQuery(
      req,
      workspace,
      `SELECT options || CASE WHEN options->>'receipt_policy' IN ('optional','required')
         THEN jsonb_build_object('receipts_available',$3::boolean) ELSE '{}'::jsonb END AS value
       FROM (SELECT finance_claim_options($1,$2) AS options) claim_policy`,
      (storage) => [storage],
    );
  }

  @Get("recurring") listRecurringExpenses(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const { rows } = await db.query(
        `SELECT id,kind,frequency,first_on,ends_on,next_on,trim_scale(amount)::text AS amount,
                currency,category,description,stopped_at
         FROM finance_recurring_expenses WHERE workspace_id=$1 AND owner_id=$2
           AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT 41`,
        [workspace, user, after ?? null],
      );
      return {
        items: rows.slice(0, 40),
        next: rows.length > 40 ? rows[39].id : null,
      };
    });
  }

  @Put("recurring/:id") createRecurringExpense(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body()
    body:
      | ({
          kind?: unknown;
          frequency?: unknown;
          first_on?: unknown;
          ends_on?: unknown;
        } & Record<string, unknown>)
      | null,
  ) {
    const kind = body?.kind;
    const frequency = body?.frequency;
    if (kind !== "expense" && kind !== "subscription")
      throw new BadRequestException("Invalid recurring expense kind");
    if (
      frequency !== "weekly" &&
      frequency !== "monthly" &&
      frequency !== "yearly"
    )
      throw new BadRequestException("Invalid recurring expense frequency");
    const first = expenseDate(body?.first_on);
    const ends = body?.ends_on == null ? null : expenseDate(body.ends_on);
    if (ends && ends < first)
      throw new BadRequestException("Invalid recurrence dates");
    const [, amount, currency, category, description] = draftFields({
      ...body,
      spent_on: first,
    });
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const fields = [
        workspace,
        id,
        user,
        kind,
        frequency,
        first,
        ends,
        amount,
        currency,
        category,
        description,
      ];
      await db.query(
        `INSERT INTO finance_recurring_expenses(workspace_id,id,owner_id,kind,frequency,first_on,ends_on,next_on,amount,currency,category,description,time_zone)
         SELECT $1,$2,$3,$4,$5,$6,$7,$6,$8,$9,$10,$11,current_setting('TimeZone')
         WHERE $6::date BETWEEN current_date AND (current_date+interval '1 year')::date
         ON CONFLICT(workspace_id,id) DO NOTHING`,
        fields,
      );
      const {
        rows: [schedule],
      } = await db.query(
        `SELECT stopped_at, next_on,
           ROW(kind,frequency,first_on,ends_on,amount,currency,category,description)
             IS NOT DISTINCT FROM ROW($4::text,$5::text,$6::date,$7::date,$8::numeric,$9::text,$10::text,$11::text) AS matches
         FROM finance_recurring_expenses WHERE workspace_id=$1 AND id=$2 AND owner_id=$3`,
        fields,
      );
      if (!schedule)
        throw new BadRequestException(
          "Recurring expense unavailable for these dates",
        );
      if (!schedule.matches)
        throw new ConflictException("Recurring expense request conflicts");
      return { id, next_on: schedule.next_on, stopped_at: schedule.stopped_at };
    });
  }

  @Put("recurring/:id/stop")
  @HttpCode(204)
  async stopRecurringExpense(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    await inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const result = await db.query(
        `UPDATE finance_recurring_expenses SET stopped_at=coalesce(stopped_at,clock_timestamp()),next_on=NULL
         WHERE workspace_id=$1 AND owner_id=$2 AND id=$3`,
        [workspace, user, id],
      );
      if (!result.rowCount) throw new NotFoundException();
    });
  }

  @Get("categories") readCategories(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return claimQuery(
      req,
      workspace,
      "SELECT read_finance_categories($1,$2) AS value",
    );
  }

  @Get("budgets") readBudgets(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("month") value: unknown,
  ) {
    const month = expenseDate(typeof value === "string" ? value + "-01" : null);
    return claimQuery(
      req,
      workspace,
      "SELECT read_finance_budgets($1,$2,$3) AS value",
      [month],
    );
  }

  @Get("approval-tiers") readApprovalTiers(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return claimQuery(
      req,
      workspace,
      "SELECT read_finance_approval_tiers($1,$2) AS value",
    );
  }

  @Put("approval-tiers") changeApprovalTier(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body()
    input: {
      revision?: unknown;
      currency?: unknown;
      minimum?: unknown;
      reviewers?: unknown;
    } | null,
  ) {
    const currency = expenseCurrency(input?.currency);
    const revision = input?.revision;
    const reviewers = input?.reviewers;
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647 ||
      !Array.isArray(reviewers) ||
      reviewers.length > 8 ||
      reviewers.some(
        (reviewer) => typeof reviewer !== "string" || !uuid.test(reviewer),
      )
    )
      throw new BadRequestException("Invalid approval tier");
    const minimum =
      input?.minimum === null
        ? null
        : exactMoney({ amount: input?.minimum, currency }).amount;
    return claimQuery(
      req,
      workspace,
      "SELECT change_finance_approval_tier($1,$2,$3,$4,$5,$6) AS value",
      [currency, revision, minimum, reviewers],
      true,
    );
  }

  @Get("budgets/enforcement") readBudgetEnforcement(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return claimQuery(
      req,
      workspace,
      "SELECT finance_budget_enforcement($1,$2) AS value",
    );
  }

  @Put("budgets/enforcement") changeBudgetEnforcement(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: { revision?: unknown; enabled?: unknown } | null,
  ) {
    const revision = input?.revision;
    const enabled = input?.enabled;
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647 ||
      typeof enabled !== "boolean"
    )
      throw new BadRequestException("Invalid budget enforcement");
    return claimQuery(
      req,
      workspace,
      "SELECT change_finance_budget_enforcement($1,$2,$3,$4) AS value",
      [revision, enabled],
      true,
    );
  }

  @Put("budgets") changeBudget(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body()
    input: {
      month?: unknown;
      cost_center_code?: unknown;
      currency?: unknown;
      amount?: unknown;
      revision?: unknown;
    } | null,
  ) {
    const month = expenseDate(
      typeof input?.month === "string" ? input.month + "-01" : null,
    );
    const center = input?.cost_center_code;
    const revision = input?.revision;
    const currency = expenseCurrency(input?.currency);
    if (
      typeof center !== "string" ||
      !/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(center) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647
    )
      throw new BadRequestException("Invalid finance budget");
    const amount = input?.amount === null ? null : exactMoney(input).amount;
    return claimQuery(
      req,
      workspace,
      "SELECT jsonb_build_object('revision',change_finance_budget($1,$2,$3,$4,$5,$6,$7)) AS value",
      [month, center, currency, revision, amount],
      true,
    );
  }

  @Put("categories") changeCategories(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { revision?: unknown; categories?: unknown } | null,
  ) {
    const revision = body?.revision;
    const categories = body?.categories;
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647 ||
      !Array.isArray(categories) ||
      categories.length > 40 ||
      categories.some(
        (name) =>
          typeof name !== "string" ||
          !name.trim() ||
          name.trim().length > 120 ||
          /[\p{Cc}\p{Surrogate}]/u.test(name),
      )
    )
      throw new BadRequestException("Invalid Finance categories");
    return claimQuery(
      req,
      workspace,
      "SELECT change_finance_categories($1,$2,$3,$4) AS value",
      [revision, categories.map((name: string) => name.trim())],
      true,
    );
  }

  @Get("report-access") reportAccess(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return claimQuery(
      req,
      workspace,
      "SELECT jsonb_build_object('can_read',has_finance_report_grant($1,$2)) AS value",
    );
  }

  @Get("report") async report(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("from") fromInput: unknown,
    @Query("to") toInput: unknown,
    @Query("after") afterInput: unknown,
  ) {
    const from = fromInput === undefined ? null : expenseDate(fromInput);
    const to = toInput === undefined ? null : expenseDate(toInput);
    const after =
      typeof afterInput === "string" ? reportCursor.exec(afterInput) : null;
    if ((from && to && from > to) || (afterInput !== undefined && !after))
      throw new BadRequestException("Invalid expense report filters");

    const rows = await claimQuery<
      {
        currency: string;
        status: string;
        count: string;
        amount: string;
      }[]
    >(
      req,
      workspace,
      `SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.currency COLLATE "C",r.status COLLATE "C"),'[]') AS value
         FROM read_finance_report($1,$2,$3,$4,$5,$6) r`,
      [from, to, after?.[1] ?? null, after?.[2] ?? null],
    );
    const items = rows.slice(0, reportPageSize);
    const last = items.at(-1);
    return {
      from,
      to,
      items,
      next:
        rows.length > reportPageSize && last
          ? last.currency + ":" + last.status
          : null,
    };
  }

  @Get("monthly-report/workspaces") reportWorkspaces(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return claimQuery(
      req,
      workspace,
      "SELECT list_finance_report_workspaces($1,$2) AS value",
    );
  }

  @Get("monthly-report") async monthlyReport(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("from") fromInput: unknown,
    @Query("to") toInput: unknown,
    @Query("include") include: unknown,
    @Query("format") format: unknown,
  ) {
    const from = expenseDate(fromInput);
    const to = expenseDate(toInput);
    const days = Temporal.PlainDate.from(from).until(to).days;
    if (
      days < 0 ||
      days >= 366 ||
      (format !== undefined && format !== "csv" && format !== "xlsx")
    )
      throw new BadRequestException("Invalid monthly report range or format");
    if (
      include !== undefined &&
      (typeof include !== "string" || include.length > 443)
    )
      throw new BadRequestException();
    const additional = typeof include === "string" ? include.split(",") : [];
    if (additional.length > 11 || additional.some((id) => !uuid.test(id)))
      throw new BadRequestException();
    const scopes = [
      ...new Set([workspace, ...additional].map((id) => id.toLowerCase())),
    ];
    const items = await claimQuery<
      {
        month: string;
        currency: string;
        status: string;
        count: string;
        amount: string;
      }[]
    >(
      req,
      workspace,
      "SELECT read_finance_monthly_report($1,$2,$3,$4,$5) AS value",
      [scopes, from, to],
    );
    if (!format) return { from, to, workspace_count: scopes.length, items };

    const cells = items.map(({ month, currency, status, count, amount }) => [
      month,
      currency,
      status,
      count,
      amount,
    ]);
    const columns = ["month", "currency", "status", "count", "amount"];
    const body =
      format === "xlsx"
        ? new Uint8Array(
            await writeXlsxFile(
              [
                columns.map((value) => ({
                  value,
                  fontWeight: "bold" as const,
                })),
                ...cells,
              ],
              {
                sheet: "Monthly reimbursements",
                stickyRowsCount: 1,
                columns: columns.map(() => ({ width: 18 })),
              },
            ).toBuffer(),
          )
        : Buffer.from(
            "\uFEFF" +
              [columns, ...cells].map((row) => row.join(",")).join("\r\n") +
              "\r\n",
          );
    return new StreamableFile(body, {
      type:
        format === "xlsx"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "text/csv; charset=utf-8",
      disposition: `attachment; filename="finance-${from}-${to}.${format}"`,
    });
  }

  @Get("claims") claims(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("before", new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return claimQuery(
      req,
      workspace,
      "SELECT finance_claim_queue($1,$2,$3,$4) AS value",
      [before ?? null, pageSize],
    );
  }

  @Post(":id/claim") submitClaim(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const { body, revision, key } = claimWriteFields(input, req);
    const approver: unknown = Reflect.get(body, "approver_id");
    const center: unknown = Reflect.get(body, "cost_center_code");
    if (
      typeof approver !== "string" ||
      !uuid.test(approver) ||
      (center != null &&
        (typeof center !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(center)))
    )
      throw new BadRequestException("Invalid approver or cost center");
    return claimQuery(
      req,
      workspace,
      "SELECT submit_finance_claim($1,$3,$2,$4,$5,$6,$7,$8) AS value",
      (storage) => [
        id,
        revision,
        approver,
        typeof center === "string" ? center.toUpperCase() : null,
        key,
        storage,
      ],
    );
  }

  @Get(":id/claim") claim(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return claimQuery(
      req,
      workspace,
      "SELECT read_finance_claim($1,$3,$2) AS value",
      [id],
    );
  }

  @Post(":id/claim/reopen") reopenClaim(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const { body, revision, key } = claimWriteFields(input, req);
    if (Object.keys(body).length !== 1)
      throw new BadRequestException("Invalid reopening fields");
    return claimQuery(
      req,
      workspace,
      "SELECT reopen_finance_claim($1,$3,$2,$4,$5) AS value",
      [id, revision, key],
    );
  }

  @Put(":id/claim") changeClaim(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const { body, revision, key } = claimWriteFields(input, req);
    const action: unknown = Reflect.get(body, "action");
    const rawReason: unknown = Reflect.get(body, "reason");
    if (
      typeof action !== "string" ||
      !claimActions.has(action) ||
      (rawReason != null &&
        (typeof rawReason !== "string" ||
          rawReason.length > 1000 ||
          rawReason.includes("\0") ||
          /\p{Surrogate}/u.test(rawReason)))
    )
      throw new BadRequestException("Invalid claim action or reason");
    return claimQuery(
      req,
      workspace,
      action === "reimburse"
        ? `WITH decision AS MATERIALIZED (SELECT change_finance_claim($1,$3,$2,$4,$5,$6,$7))
           SELECT read_finance_claim($1,$3,$2) AS value FROM decision`
        : "SELECT change_finance_claim($1,$3,$2,$4,$5,$6,$7) AS value",
      [
        id,
        revision,
        action,
        typeof rawReason === "string" ? rawReason.trim() || null : null,
        key,
      ],
    );
  }

  @Put(":id/claim/reconciliation") reconcileClaim(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: unknown,
  ) {
    const { body, revision, key } = claimWriteFields(input, req);
    const paidOn = expenseDate(Reflect.get(body, "paid_on"));
    const reference = Reflect.get(body, "reference");
    if (
      typeof reference !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(reference)
    )
      throw new BadRequestException("Invalid payment reference");
    return claimQuery(
      req,
      workspace,
      "SELECT record_finance_reconciliation($1,$3,$2,$4,$5,$6,$7) AS value",
      [id, revision, paidOn, reference, key],
    );
  }

  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: unknown,
  ) {
    const fields = draftFields(body);
    const project = expenseProject(
      body && typeof body === "object"
        ? Reflect.get(body, "project_id")
        : undefined,
    );
    const lines = lineFields(body);
    const key = req.get("idempotency-key");
    if (!key) throw new BadRequestException();
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      await requireExpenseProject(db, workspace, project);
      const { id, replay } = await reserveCreation(
        db,
        workspace,
        user,
        "expense",
        key,
        [
          ...fields,
          ...(project ? [project] : []),
          ...(lines ? ["lines", JSON.stringify(lines)] : []),
        ],
      );
      if (!replay)
        await db
          .query(
            "INSERT INTO expense_drafts(workspace_id,id,owner_id,spent_on,amount,currency,category,description,project_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
            [workspace, id, user, ...fields, project ?? null],
          )
          .catch(expenseWriteError);
      if (!replay && lines) {
        const { rows } = await db
          .query<{ complete: boolean }>(
            `WITH saved AS (
               INSERT INTO expense_lines(workspace_id,expense_id,position,kind,description,category,code,quantity,unit_price,tax_rate,amount)
               SELECT $1,$2,ordinality-1,kind,description,category,code,quantity,unit_price,tax_rate,amount
               FROM ROWS FROM (jsonb_to_recordset($3::jsonb) AS (kind text,description text,category text,code text,
                 quantity numeric,unit_price numeric,tax_rate numeric,amount numeric)) WITH ORDINALITY
               RETURNING amount
             ) SELECT sum(amount)=$4::numeric AS complete FROM saved`,
            [workspace, id, JSON.stringify(lines), fields[1]],
          )
          .catch((error: unknown) => {
            if (
              error instanceof Error &&
              "code" in error &&
              error.code === "23514"
            )
              throw new BadRequestException("Invalid expense line");
            throw error;
          });
        if (!rows[0].complete)
          throw new UnprocessableEntityException(
            "The lines do not add up to the amount",
          );
      }
      return { id };
    });
  }

  @Get(":id/lines") lines(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "finance",
      async (db) =>
        (
          await db.query(
            `SELECT kind,description,category,code,trim_scale(quantity)::text AS quantity,trim_scale(unit_price)::text AS unit_price,
               trim_scale(tax_rate)::text AS tax_rate,trim_scale(amount)::text AS amount
             FROM expense_lines WHERE workspace_id=$1 AND expense_id=$2 ORDER BY position`,
            [workspace, id],
          )
        ).rows,
    );
  }

  @Get(":id") detail(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      const { rows } = await db.query(
        `SELECT ${draftColumns},${projectColumn},${claimColumn}
         FROM expense_drafts e ${projectJoin} ${claimJoin}
         WHERE e.workspace_id=$1 AND e.owner_id=$2 AND e.id=$3`,
        [workspace, user, id],
      );
      if (!rows[0]) throw new NotFoundException();
      return visibleDraft(rows[0]);
    });
  }

  @Put(":id") update(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const fields = draftFields(body);
    const project = expenseProject(
      body && typeof body === "object"
        ? Reflect.get(body, "project_id")
        : undefined,
    );
    const revision =
      body && typeof body === "object" ? Reflect.get(body, "revision") : null;
    if (!Number.isInteger(revision) || revision < 1 || revision > 2147483647)
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "finance", async (db, user) => {
      await requireExpenseProject(db, workspace, project);
      const { rows } = await db
        .query(
          `WITH saved AS (
             UPDATE expense_drafts SET spent_on=$5,amount=$6,currency=$7,category=$8,description=$9,
               project_id=CASE WHEN $10::boolean THEN $11::uuid ELSE project_id END,
               revision=revision+1,updated_at=clock_timestamp()
             WHERE workspace_id=$1 AND owner_id=$2 AND id=$3 AND revision=$4 AND revision<2147483647
             RETURNING *
           )
           SELECT ${draftColumns},${projectColumn} FROM saved e ${projectJoin}`,
          [
            workspace,
            user,
            id,
            revision,
            ...fields,
            project !== undefined,
            project ?? null,
          ],
        )
        .catch(expenseWriteError);
      if (rows[0]) return visibleDraft(rows[0]);
      const existing = await db.query(
        "SELECT 1 FROM expense_drafts WHERE workspace_id=$1 AND owner_id=$2 AND id=$3",
        [workspace, user, id],
      );
      if (!existing.rowCount) throw new NotFoundException();
      throw new ConflictException("Expense draft revision changed");
    });
  }
}
