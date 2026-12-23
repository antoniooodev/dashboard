import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { exactMoney } from "./expenses.js";
import { session } from "./identity.js";
import { civilDay } from "./task-fields.js";

type Budget = ReturnType<typeof exactMoney>;
type Allocation = { minutes: number; starts_on: string; ends_on: string };
type Person = { id: string; name: string };
type Change =
  | { kind: "budget"; budget: Budget | null }
  | { kind: "allocation"; member: string; allocation: Allocation | null };

function readChange(body: Record<string, unknown> | null) {
  const revision = body?.revision;
  if (
    typeof revision !== "number" ||
    !Number.isInteger(revision) ||
    revision < 0 ||
    revision >= 2147483647
  )
    throw new BadRequestException("Invalid plan revision");
  if (
    body &&
    Object.hasOwn(body, "budget") &&
    !Object.hasOwn(body, "allocation")
  ) {
    const change: Change = {
      kind: "budget",
      budget: body.budget === null ? null : exactMoney(body.budget),
    };
    return { revision, change };
  }
  const input = body?.allocation;
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    (body && Object.hasOwn(body, "budget"))
  )
    throw new BadRequestException("Specify one plan change");
  const { member_id, minutes, starts_on, ends_on } = input as Record<
    string,
    unknown
  >;
  if (typeof member_id !== "string" || !uuid.test(member_id))
    throw new BadRequestException("Invalid project member");
  const member = member_id.toLowerCase();
  if (minutes === null) {
    const change: Change = { kind: "allocation", member, allocation: null };
    return { revision, change };
  }
  if (
    typeof minutes !== "number" ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 2147483647
  )
    throw new BadRequestException("Invalid allocated minutes");
  const start = civilDay(starts_on);
  const end = civilDay(ends_on);
  if (end < start)
    throw new BadRequestException("Invalid allocation date range");
  const change: Change = {
    kind: "allocation",
    member,
    allocation: { minutes, starts_on: start, ends_on: end },
  };
  return { revision, change };
}

async function assertManager(
  db: PoolClient,
  workspace: string,
  project: string,
) {
  const { rows } = await db.query<{ allowed: boolean }>(
    "SELECT project_manager($1,$2) AS allowed",
    [workspace, project],
  );
  if (!rows[0]?.allowed) throw new NotFoundException();
}

async function readPlan(db: PoolClient, workspace: string, project: string) {
  const {
    rows: [plan],
  } = await db.query<{
    revision: number;
    amount: string | null;
    currency: string | null;
  }>(
    `SELECT revision,trim_scale(budget_amount)::text AS amount,budget_currency AS currency
     FROM project_plans WHERE workspace_id=$1 AND project_id=$2`,
    [workspace, project],
  );
  const { rows: roster } = await db.query<
    Person & { allocation: Allocation | null }
  >(
    `SELECT i.id,i.name,CASE WHEN a.user_id IS NOT NULL THEN json_build_object(
       'minutes',a.minutes,'starts_on',a.starts_on,'ends_on',a.ends_on
     ) END AS allocation
     FROM project_members pm JOIN identities i ON i.id=pm.user_id
     LEFT JOIN project_resource_allocations a
       ON (a.workspace_id,a.project_id,a.user_id)=(pm.workspace_id,pm.project_id,pm.user_id)
     WHERE pm.workspace_id=$1 AND pm.project_id=$2 AND i.enabled AND active_workspace_member(i.id,$1)
     ORDER BY i.name,i.id`,
    [workspace, project],
  );
  return {
    revision: plan?.revision ?? 0,
    budget:
      plan?.amount && plan.currency
        ? { amount: plan.amount, currency: plan.currency }
        : null,
    roster,
  };
}

@Controller("workspaces/:workspace/projects/:project/planning")
export class ProjectPlanningController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
  ) {
    return inWorkspace(session(req), workspace, "projects", async (db) => {
      await assertManager(db, workspace, project);
      return readPlan(db, workspace, project);
    });
  }

  @Put() save(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
    @Body() body: Record<string, unknown> | null,
  ) {
    const { revision, change } = readChange(body);
    return inWorkspace(
      session(req),
      workspace,
      "projects",
      async (db, actor) => {
        await assertManager(db, workspace, project);
        const current = await readPlan(db, workspace, project);
        const budget =
          change.kind === "budget" ? change.budget : current.budget;
        if (change.kind === "budget") {
          if (
            budget?.currency === current.budget?.currency &&
            budget?.amount === current.budget?.amount
          )
            return current;
        } else {
          const person = current.roster.find(({ id }) => id === change.member);
          if (!person)
            throw new NotFoundException("Project member unavailable");
          const previous = person.allocation;
          const next = change.allocation;
          if (
            previous?.minutes === next?.minutes &&
            previous?.starts_on === next?.starts_on &&
            previous?.ends_on === next?.ends_on
          )
            return current;
        }
        if (current.revision !== revision)
          throw new ConflictException("Project plan changed");
        const nextRevision = revision + 1;
        await db.query(
          `INSERT INTO project_plans(workspace_id,project_id,revision,budget_amount,budget_currency)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,project_id) DO UPDATE SET
           revision=EXCLUDED.revision,budget_amount=EXCLUDED.budget_amount,budget_currency=EXCLUDED.budget_currency`,
          [
            workspace,
            project,
            nextRevision,
            budget?.amount ?? null,
            budget?.currency ?? null,
          ],
        );
        if (change.kind === "allocation") {
          const next = change.allocation;
          if (next)
            await db.query(
              `INSERT INTO project_resource_allocations(workspace_id,project_id,user_id,minutes,starts_on,ends_on)
             VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,project_id,user_id) DO UPDATE SET
               minutes=EXCLUDED.minutes,starts_on=EXCLUDED.starts_on,ends_on=EXCLUDED.ends_on`,
              [
                workspace,
                project,
                change.member,
                next.minutes,
                next.starts_on,
                next.ends_on,
              ],
            );
          else
            await db.query(
              "DELETE FROM project_resource_allocations WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
              [workspace, project, change.member],
            );
        }
        await db.query(
          "INSERT INTO project_plan_events(workspace_id,project_id,revision,actor_id,kind) VALUES($1,$2,$3,$4,$5)",
          [workspace, project, nextRevision, actor, change.kind],
        );
        return readPlan(db, workspace, project);
      },
      { changeAccess: true },
    );
  }
}
