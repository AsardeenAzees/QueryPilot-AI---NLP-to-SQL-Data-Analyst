import { it, expect } from "vitest";
import { createLocalSummary } from "@/lib/query/summary";
import { chartForResult, queryResponseSchema } from "@/lib/query/schemas";
import { leaderboardPlan } from "@/lib/query/intent";

it("describes a chronological row without asserting a ranking", () => {
  expect(createLocalSummary([{year:2008,runs:4},{year:2009,runs:8}],["year","runs"])).toContain("First row — year: 2008, runs: 4");
});
it("displays unavailable scalars and zero distinctly", () => {
  expect(createLocalSummary([{score:null}],["score"])).toContain("unavailable");
  expect(createLocalSummary([{score:0}],["score"])).toContain("score: 0");
});
it.each([{rows:[{}]}, {rowCount:3}, {rows:[{runs:Infinity}]}, {columns:["wrong"]}, {rows:[null]}])("rejects corrupt cache and browser payloads (%#)", bad => {
  const response = {...leaderboardPlan("Who scored the most runs?"),summary:"Runs",columns:["runs"],rows:[{runs:3}],rowCount:1,executionTimeMs:1,cached:false,...bad};
  expect(queryResponseSchema.safeParse(response).success).toBe(false);
});

it("supports numeric PostgreSQL strings and suppresses scalar or invalid charts", () => {
  const chart = {type:"bar",xKey:"batter",yKey:"runs"} as const;
  const rows = [{batter:"A",runs:"0"}, {batter:"B",runs:"-2.5"}];
  expect(chartForResult(chart,["batter","runs"],rows)).toEqual(chart);
  expect(chartForResult({...chart,type:"pie"},["batter","runs"],rows).type).toBe("none");
  expect(chartForResult(chart,["batter","runs"],[rows[0]]).type).toBe("none");
  expect(chartForResult(chart,["batter","runs"],[...rows,{batter:"C",runs:null}]).type).toBe("none");
});
