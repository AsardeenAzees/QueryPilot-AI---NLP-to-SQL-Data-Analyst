import { it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { leaderboardPlan } from "@/lib/query/intent";
import { validateSql, enforceRowLimit } from "@/lib/query/sql-validator";
import model from "@/config/semantic/ipl.json";

it("returns every tied leader and distinguishes an absent season in PostgreSQL", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE ball_by_ball (batter text, batter_runs integer, season_id integer);
      INSERT INTO ball_by_ball VALUES ('B',6,2020),('A',6,2020),('A',4,2020),('C',6,2021),('C',6,2021)`);
    async function run(question:string) {
      const plan = leaderboardPlan(question)!;
      return (await db.query(enforceRowLimit(validateSql(plan.sql,model,question)))).rows;
    }
    expect(await run("Who hit most 6s in 2020?")).toEqual([{batter:"A",sixes:1},{batter:"B",sixes:1}]);
    expect(await run("Who hit most 6s in 1900?")).toEqual([]);
    expect(await run("Who hit most 6s in the latest season available?")).toEqual([{batter:"C",sixes:2}]);
  } finally { await db.close(); }
}, 30000);
