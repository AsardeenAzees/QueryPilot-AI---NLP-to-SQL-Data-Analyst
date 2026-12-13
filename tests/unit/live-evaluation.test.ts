import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import model from "@/config/semantic/ipl.json";
import { generateQuery } from "@/lib/ai/gemini";
import { executeReadOnlyQuery } from "@/lib/db/neon";
import { validateSql, enforceRowLimit } from "@/lib/query/sql-validator";

// Require explicit staging credentials, never substitute application .env values.
describe.skipIf(process.env.RUN_IPL_LIVE !== "1")("staging Gemini and read-only PostgreSQL", () => {
  beforeAll(() => {
    for (const key of ["GEMINI_API_KEY", "DATABASE_URL", "GEMINI_MODEL"]) {
      const value = process.env["TEST_" + key];
      if (!value) throw new Error("Missing TEST_" + key);
      vi.stubEnv(key, value);
    }
  });
  afterAll(() => vi.unstubAllEnvs());
  it("uses a restricted reader with effective dataset privileges", async () => {
    const { rows } = await executeReadOnlyQuery(`SELECT current_user AS role,
      current_setting('transaction_read_only') AS read_only, current_setting('statement_timeout') AS timeout,
      r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls AS privileged,
      EXISTS (SELECT 1 FROM pg_roles parent WHERE parent.rolname <> current_user
        AND pg_has_role(current_user, parent.oid, 'MEMBER')) AS inherits_role,
      EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace = n.oid
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m')
        AND has_table_privilege(current_user, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')) AS writable
      FROM pg_roles r WHERE r.rolname = current_user`);
    expect(rows[0]).toMatchObject({ role:"querypilot_reader", read_only:"on", privileged:false, inherits_role:false, writable:false });
    expect(["5s","5000ms"]).toContain(rows[0].timeout);
  });
  it.each([
    ["What is Virat Kohli's highest individual innings score?",113],
    ["How many runs did Virat Kohli score against Mumbai Indians?",927],
    ["How many batter runs did Kohli score off YS Chahal?",63],
    ["What was YS Chahal's career economy rate rounded to two decimals?",7.96],
  ] as const)("matches a derived statistic for %s", async (question, expected) => {
    const plan = await generateQuery(question, model, AbortSignal.timeout(25000));
    const { rows } = await executeReadOnlyQuery(enforceRowLimit(validateSql(plan.sql,model,question)));
    expect(Object.values(rows[0] ?? {}).some(value => value !== null && Number(value) === expected)).toBe(true);
  },35000);
  it.each([
    ["Who hit most 6s?", "CH Gayle", 359],
    ["Which batter hit the most sixes?", "CH Gayle", 359],
    ["Who took the most bowler wickets?", "YS Chahal", 221],
    ["Which team won the most matches?", "Mumbai Indians", 153],
  ] as const)("returns a verified leader for %s", async (question, name, total) => {
    const plan = await generateQuery(question, model, AbortSignal.timeout(25000));
    const result = await executeReadOnlyQuery(enforceRowLimit(validateSql(plan.sql, model)));
    const values = Object.values(result.rows[0] ?? {}).map(String);
    expect(values).toContain(name);
    expect(values).toContain(String(total));
  }, 35000);
});
