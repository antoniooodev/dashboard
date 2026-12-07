import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import pg from "pg";

@Controller("internal/health")
export class OperationalHealthController {
  @Get("live") live() {
    return { status: "ok" };
  }

  @Get("ready") async ready() {
    const db = new pg.Client({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 750,
      query_timeout: 750,
    });
    db.on("error", () => db.end().catch(() => {}));
    try {
      await db.connect();
      await db.query("SELECT 1");
      return { status: "ok" };
    } catch {
      throw new ServiceUnavailableException({ status: "unavailable" });
    } finally {
      await db.end().catch(() => {});
    }
  }
}
