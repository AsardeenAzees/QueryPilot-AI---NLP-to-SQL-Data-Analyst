import { NextResponse } from "next/server";
import { scopeQuestion, leaderboardPlan } from "@/lib/query/intent";
import { generateQuery, repairQuery } from "@/lib/ai/gemini";
import { GeminiQueryError } from "@/lib/ai/errors";
import { loadSemanticModel } from "@/lib/data/loaders";
import { executeReadOnlyQuery } from "@/lib/db/neon";
import { cacheResult, checkRateLimit, getCachedResult, isQueryRateLimitEnabled } from "@/lib/rate-limit/store";
import { chartForResult, queryResponseSchema, questionSchema, type GeneratedQuery, type QueryResponse } from "@/lib/query/schemas";
import { createLocalSummary } from "@/lib/query/summary";
import { enforceRowLimit, IntentMismatchError, SqlValidationError, validateSql } from "@/lib/query/sql-validator";

export const maxDuration = 60;
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function ipAddress(request: Request): string {
  if (process.env.CLOUDFLARE_WORKER === "1") return request.headers.get("cf-connecting-ip")?.trim() || "unknown";
  if (process.env.VERCEL === "1") return request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

class BodyTooLarge extends Error {}
async function readBody(request: Request, signal: AbortSignal) {
  const maxBytes = 8192;
  if (Number(request.headers.get("content-length")) > maxBytes) throw new BodyTooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.throwIfAborted();
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) { await reader.cancel(); throw new BodyTooLarge(); }
      chunks.push(value);
    }
  } finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
  signal.throwIfAborted();
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

async function executePlan(plan: GeneratedQuery, model: Awaited<ReturnType<typeof loadSemanticModel>>, signal: AbortSignal, question: string) {
  const safeSql = enforceRowLimit(validateSql(plan.sql, model, question));
  const result = await executeReadOnlyQuery(safeSql, signal);
  return { plan, safeSql, result };
}

export async function POST(request: Request) {
  const requestId = crypto.randomUUID();
  const started = performance.now();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(45000)]);
  let stage = "input", repaired = false;
  const log = (outcome: string, extra = {}) => console.info(JSON.stringify({ requestId, stage, outcome, repaired, durationMs: Math.round(performance.now() - started), ...extra }));
  function errorResponse(error: string, status: number, code: string) {
    log(code);
    return NextResponse.json({ error, code, requestId, retryable: status >= 500 && !code.includes("CONFIGURATION") }, { status, headers: { "X-Request-ID": requestId, "Cache-Control": "no-store" } });
  }
  let body: unknown;
  try {
    body = await readBody(request, signal);
  } catch (error) {
    if (signal.aborted) return errorResponse("The request timed out while receiving the question.", 408, "QUERY_TIMEOUT");
    if (error instanceof BodyTooLarge) return errorResponse("The request is too large.", 413, "BODY_TOO_LARGE");
    return errorResponse("The request body must be valid JSON.", 400, "INVALID_JSON");
  }

  const parsedQuestion = questionSchema.safeParse(body);
  if (!parsedQuestion.success) {
    return errorResponse(parsedQuestion.error.issues[0]?.message ?? "Invalid question.", 400, "INVALID_QUESTION");
  }

  const { question } = parsedQuestion.data;
  try {
    stage = "rate-limit";
    if (isQueryRateLimitEnabled()) {
      let rate;
      try {
        rate = await checkRateLimit(ipAddress(request));
      } catch {
        return errorResponse("Request protection is temporarily unavailable. Please try again shortly.", 503, "RATE_LIMIT_UNAVAILABLE");
      }

      if (!rate.success) {
        log("RATE_LIMITED");
        return NextResponse.json(
          { error: `You’ve reached the ${rate.limit}-question limit for this window. Please try again after the limit resets.`, code: "RATE_LIMITED", requestId, retryable: false, reset: rate.reset, limit: rate.limit },
          { status: 429, headers: { "X-Request-ID": requestId, "Retry-After": String(Math.max(1, Math.ceil((rate.reset - Date.now()) / 1000))) } },
        );
      }
    }

    const scope = scopeQuestion(question);
    if (scope.issue) return errorResponse(scope.issue.message, 422, scope.issue.code);
    stage = "cache";
    let cached: QueryResponse | null = null;
    try {
      cached = await getCachedResult(question, request.url);
    } catch {
      log("cache-read-failed");
    }
    signal.throwIfAborted();
    if (cached) {
      log("cache-hit");
      return NextResponse.json({ ...cached, cached: true }, { headers: { "X-Request-ID": requestId, "Cache-Control": "private, no-store" } });
    }

    stage = "planning";
    const model = await loadSemanticModel("ipl");
    const local = leaderboardPlan(scope.question);
    const planningStarted = performance.now();
    let plan = local ?? await generateQuery(scope.question, model, signal);
    log("planned", { planner: local ? "local" : "gemini", planningMs: Math.round(performance.now() - planningStarted) });
    stage = "database";
    let executed;
    try {
      executed = await executePlan(plan, model, signal, scope.question);
    } catch (error) {
      const state = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (local || signal.aborted || !["42703","42803","42883","42702","42804"].includes(state) || process.env.ENABLE_QUERY_REPAIR === "false") throw error;
      stage = "repair";
      repaired = true;
      plan = await repairQuery(scope.question, plan.sql, "SQLSTATE " + state, model, signal);
      stage = "database";
      executed = await executePlan(plan, model, signal, scope.question);
    }

    const response: QueryResponse = {
      title: executed.plan.title,
      shortAnswerInstruction: executed.plan.shortAnswerInstruction,
      summary: createLocalSummary(executed.result.rows, executed.result.columns) + (/\bipl_match\b/i.test(executed.safeSql) && /\bball_by_ball\b/i.test(executed.safeSql) ? " Match metadata is unavailable for 63 recorded deliveries." : ""),
      sql: executed.safeSql,
      chart: chartForResult(executed.plan.chart, executed.result.columns, executed.result.rows),
      columns: executed.result.columns,
      rows: executed.result.rows,
      rowCount: executed.result.rows.length,
      executionTimeMs: executed.result.executionTimeMs,
      cached: false,
      outcome: scope.warnings.length ? "partial" : executed.result.rows.length ? "success" : "empty",
      warnings: scope.warnings,
    };
    queryResponseSchema.parse(response);
    try {
      if (!scope.warnings.length) await cacheResult(question, response, request.url);
    } catch {
      log("cache-write-failed");
    }
    log(response.outcome ?? "success", { rows: response.rowCount, dbMs: response.executionTimeMs, planner: local ? "local" : "gemini" });
    return NextResponse.json(response, { headers: { "Cache-Control": "private, no-store", "X-Request-ID": requestId } });
  } catch (error) {
    if (signal.aborted) return errorResponse("The analysis deadline expired. Try a narrower question.", 504, "QUERY_TIMEOUT");
    if (error instanceof GeminiQueryError) {
      if (error.reason === "configuration") return errorResponse("Gemini is not configured correctly for this deployment. Please try again after the service configuration is updated.", 503, "AI_CONFIGURATION");
      if (error.reason === "busy") return errorResponse("The AI service has reached a quota or traffic limit. Please try again later.", 503, "AI_BUSY");
      if (error.reason === "invalid_response") return errorResponse("Gemini returned an answer that could not be validated. Please retry the question.", 502, "AI_INVALID_RESPONSE");
      if (error.reason === "not_answerable") return errorResponse("That question cannot be answered objectively from the IPL dataset. Try asking for a measurable statistic such as runs, wickets, strike rate, or matches won.", 422, "QUESTION_NOT_ANSWERABLE");
      return errorResponse("Gemini is temporarily unavailable. Please try again shortly.", 503, "AI_UNAVAILABLE");
    }
    if (error instanceof IntentMismatchError) return errorResponse("The generated query could not be verified for the requested period. Try specifying a single season.", 422, "QUERY_PLAN_FAILED");
    if (error instanceof SqlValidationError) return errorResponse("The generated query did not pass security validation.", 422, "UNSAFE_SQL");
    if (stage === "database") {
      if (error instanceof Error && error.name === "TimeoutError") return errorResponse("The database did not respond before its deadline.", 504, "QUERY_TIMEOUT");
      if (error instanceof Error && error.message === "DATABASE_URL is not configured.") return errorResponse("The dataset connection requires configuration.", 503, "DATA_CONFIGURATION");
      if (error && typeof error === "object" && "code" in error && /^42/.test(String(error.code))) return errorResponse("The analysis could not be expressed as a valid dataset query. Try specifying the statistic and season.", 422, "QUERY_PLAN_FAILED");
      if (error && typeof error === "object" && "code" in error && error.code === "57014") return errorResponse("The database time limit was reached. Try narrowing the question.", 504, "QUERY_TIMEOUT");
      return errorResponse("The data service could not complete the query. Please retry or narrow the question.", 503, "DATA_UNAVAILABLE");
    }
    return errorResponse("The analysis could not be completed. Reference " + requestId, 500, "QUERY_FAILED");
  }

}
