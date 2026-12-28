import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { POST } from "@/app/api/query/route";
import * as ai from "@/lib/ai/gemini";
import * as db from "@/lib/db/neon";
import * as store from "@/lib/rate-limit/upstash";
import { GeminiQueryError } from "@/lib/ai/errors";
import { leaderboardPlan } from "@/lib/query/intent";

vi.mock("@/lib/ai/gemini");
vi.mock("@/lib/db/neon");
vi.mock("@/lib/rate-limit/upstash");

const plan = leaderboardPlan("Who hit most 6s?")!;
const dbResult = { rows: [{ batter: "Fixture player", sixes: 4 }], columns: ["batter","sixes"], executionTimeMs: 5 };
const rate = { success: true, limit: 10, reset: Date.now() + 60000, remaining: 9 };
const ask = (question: string) => POST(new Request("http://local/api/query", { method: "POST", body: JSON.stringify({ question }) }));
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.mocked(store.isQueryRateLimitEnabled).mockReturnValue(true);
  vi.mocked(store.checkRateLimit).mockResolvedValue(rate);
  vi.mocked(store.getCachedResult).mockResolvedValue(null);
  vi.mocked(db.executeReadOnlyQuery).mockResolvedValue(dbResult);
  vi.mocked(ai.generateQuery).mockResolvedValue(plan);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("uses Cloudflare's visitor address for the Worker rate limit", async () => {
  vi.stubEnv("CLOUDFLARE_WORKER", "1");
  await POST(new Request("https://worker.example/api/query", {
    method: "POST",
    headers: { "CF-Connecting-IP": "192.0.2.1", "X-Forwarded-For": "192.0.2.2" },
    body: JSON.stringify({ question: "Who hit most 6s?" }),
  }));
  expect(store.checkRateLimit).toHaveBeenCalledWith("192.0.2.1");
});

it.each(["Who hit most 6s?", "Which batter has hit the most sixes?", "Who hit the most sixes?"])("uses validated local SQL for %s", async question => {
  const response = await ask(question);
  expect(await response.json()).toMatchObject({ rows: dbResult.rows, summary: expect.stringContaining("Fixture player") });
  expect(ai.generateQuery).not.toHaveBeenCalled();
});
it.each([
  ["Which player hit the most sixes in IPL history?", "batter_runs = 6"],
  ["Which venues hosted the most matches?", "ORDER BY matches DESC, venue LIMIT 20"],
  ["Compare Kohli and Dhoni by batting strike rate.", "AS strike_rate"],
])("runs the suggested question without Gemini: %s", async (question, clause) => {
  expect((await ask(question)).status).toBe(200);
  expect(ai.generateQuery).not.toHaveBeenCalled();
  expect(db.executeReadOnlyQuery).toHaveBeenCalledWith(expect.stringContaining(clause), expect.any(AbortSignal));
});
it.each([
  ["Who is the best batsman?", "CLARIFICATION_REQUIRED"],
  ["Compare VK and MSD", "CLARIFICATION_REQUIRED"],
  ["What about the previous season?", "CLARIFICATION_REQUIRED"],
  ["Who will win next season?", "QUESTION_NOT_ANSWERABLE"],
  ["What is today's weather?", "QUESTION_NOT_ANSWERABLE"],
  ["", "INVALID_QUESTION"], ["a".repeat(501), "INVALID_QUESTION"], ["a".repeat(9000), "BODY_TOO_LARGE"],
])("handles input before planning (%#)", async (question, code) => {
  expect(await (await ask(question)).json()).toMatchObject({ code });
  expect(ai.generateQuery).not.toHaveBeenCalled();
  expect(db.executeReadOnlyQuery).not.toHaveBeenCalled();
});
it.each(["Who hit most 6s against Mumbai Indians in 2020?", "Who hit most 6s and who scored most runs?", "Compare Kohli and Dhoni by runs against Mumbai Indians"])("preserves all constraints for the planner: %s", async question => {
  await ask(question);
  expect(ai.generateQuery).toHaveBeenCalledWith(question, expect.anything(), expect.any(AbortSignal));
});
it.each(["busy", "configuration", "unavailable", "invalid_response", "not_answerable"] as const)("controls provider failure %s", async reason => {
  vi.mocked(ai.generateQuery).mockRejectedValue(new GeminiQueryError(reason, "private diagnostic"));
  const response = await ask("Most runs in 2019?");
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(await response.text()).not.toContain("private diagnostic");
  expect(store.cacheResult).not.toHaveBeenCalled();
});
it("repairs a column error once and revalidates the replacement", async () => {
  vi.mocked(ai.generateQuery).mockResolvedValue({ ...plan, sql:"SELECT batter FROM ball_by_ball WHERE season_id = 2019" });
  vi.mocked(db.executeReadOnlyQuery).mockRejectedValueOnce(Object.assign(new Error("private detail"), {code:"42703"}));
  vi.mocked(ai.repairQuery).mockResolvedValue({ ...plan, sql: "not a query" });
  expect(await (await ask("Most sixes in 2019?")).json()).toMatchObject({code:"UNSAFE_SQL"});
  expect(ai.repairQuery).toHaveBeenCalledTimes(1);
  expect(vi.mocked(ai.repairQuery).mock.calls[0][2]).toBe("SQLSTATE 42703");
  expect(db.executeReadOnlyQuery).toHaveBeenCalledTimes(1);
});
it.each([["08006",503],["57014",504]] as const)("does not repair database failure %s", async (code,status) => {
  vi.mocked(db.executeReadOnlyQuery).mockRejectedValue(Object.assign(new Error(), {code}));
  expect((await ask("Which team leads by strike rate?")).status).toBe(status);
  expect(ai.repairQuery).not.toHaveBeenCalled();
});
it("distinguishes zero rows from a failed execution", async () => {
  vi.mocked(db.executeReadOnlyQuery).mockResolvedValue({ ...dbResult, rows: [] });
  expect(await (await ask("Who scored the most runs in 1900?")).json()).toMatchObject({rowCount:0, summary:expect.stringContaining("No matching")});
});
it("serves a successful result when optional cache operations fail", async () => {
  vi.mocked(store.getCachedResult).mockRejectedValue(new Error());
  vi.mocked(store.cacheResult).mockRejectedValue(new Error());
  expect((await ask("Who hit most 6s?")).status).toBe(200);
});
it("stops on a limiter outage or exhausted allowance", async () => {
  vi.mocked(store.checkRateLimit).mockRejectedValueOnce(new Error()).mockResolvedValueOnce({...rate, success:false});
  expect((await ask("Who hit most 6s?")).status).toBe(503);
  const response = await ask("Who hit most 6s?");
  expect(response.status).toBe(429);
  expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(db.executeReadOnlyQuery).not.toHaveBeenCalled();
});

it.each([["Who hit most 6s in 2020?", "season_id = 2020"], ["Who scored the most runs in the latest season available?", "MAX(season_id)"]])("executes a bounded season query for %s", async (question, clause) => {
  await ask(question);
  expect(ai.generateQuery).not.toHaveBeenCalled();
  expect(vi.mocked(db.executeReadOnlyQuery).mock.calls[0][0]).toContain(clause);
});

it("returns supported parts with explicit limitations and keeps partial results out of cache", async () => {
  const response = await ask("Who hit most 6s? What is today's weather?");
  expect(await response.json()).toMatchObject({outcome:"partial", warnings:[expect.stringContaining("weather")], rows:dbResult.rows});
  expect(ai.generateQuery).not.toHaveBeenCalled();
  expect(store.cacheResult).not.toHaveBeenCalled();
});

it("refuses an otherwise valid all-time plan for a season-specific request", async () => {
  const result = await ask("Which venue had the most sixes in 2019?");
  expect(await result.json()).toMatchObject({code:"QUERY_PLAN_FAILED"});
  expect(db.executeReadOnlyQuery).not.toHaveBeenCalled();
});

it("returns a correlated error for malformed JSON before touching a service", async () => {
  const response = await POST(new Request("http://local/api/query", {method:"POST", body:"{"}));
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({code:"INVALID_JSON",requestId:response.headers.get("x-request-id")});
  expect(store.checkRateLimit).not.toHaveBeenCalled();
});
it("serves a validated cache hit without generating SQL or using the database", async () => {
  vi.mocked(store.getCachedResult).mockResolvedValue({...plan, ...dbResult, chart:plan.chart, rowCount:1, cached:false, summary:"Stored result"});
  expect(await (await ask("Who hit most 6s?")).json()).toMatchObject({cached:true,summary:"Stored result"});
  expect(ai.generateQuery).not.toHaveBeenCalled();
  expect(db.executeReadOnlyQuery).not.toHaveBeenCalled();
});
it("does not start planning after request cancellation", async () => {
  const controller = new AbortController();
  controller.abort();
  const response = await POST(new Request("http://local/api/query",{method:"POST",body:JSON.stringify({question:"Who hit most 6s?"}),signal:controller.signal}));
  expect(response.status).toBe(408);
  expect(ai.generateQuery).not.toHaveBeenCalled();
});
