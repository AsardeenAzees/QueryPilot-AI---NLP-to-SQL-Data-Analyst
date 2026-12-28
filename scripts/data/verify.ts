import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { importFile } from "./import-file";
import type { DatasetConfig } from "../../lib/data/types";
import { leaderboardPlan } from "../../lib/query/intent";
import { validateSql, enforceRowLimit } from "../../lib/query/sql-validator";
import model from "../../config/semantic/ipl.json";
import assert from "node:assert/strict";
import { createReadStream } from "node:fs";
import { parse } from "csv-parse";

function records(file: string) {
  return createReadStream("data/source/" + file).pipe(parse({ columns: true, bom: true }));
}
function add(map: Map<string, number>, key: string, value = 1) {
  map.set(key, (map.get(key) ?? 0) + value);
}
function leader(map: Map<string, number>) {
  return [...map].sort((a, b) => b[1] - a[1])[0];
}
async function main() {
  const matches = new Set(), deliveries = new Set(), seasons = new Set<number>();
  const wins = new Map(), venues = new Map(), orphans = new Map();
  let kohliDismissals = 0, kohliAgainstMumbai = 0, kohliAgainstChahal = 0;
  let bowlerRuns = 0, legalBalls = 0, mumbaiFixtures = 0;
  const inningsScores = new Map<string, number>();
  const mumbaiRuns = new Map<string, number>();
  const ballsFaced = new Map<string, number>();
  const runsBySeason = new Map<number, Map<string, number>>();
  const sixes = new Map(), wickets = new Map(), runs = new Map(), fours = new Map();
  for await (const r of records("IPL_MATCH.csv")) {
    assert.ok(!matches.has(r.match_id), "Duplicate match ID");
    matches.add(r.match_id);
    if (r.team1 === "Mumbai Indians" || r.team2 === "Mumbai Indians") mumbaiFixtures++;
    if (r.match_winner !== "NULL") add(wins, r.match_winner);
    add(venues, r.venue);
  }
  for await (const r of records("BALL_BY_BALL.csv")) {
    const key = [r.match_id, r.innings, r.over_number, r.ball_number].join("/");
    assert.ok(!deliveries.has(key), "Duplicate delivery ID");
    deliveries.add(key);
    seasons.add(Number(r.season_id));
    if (!matches.has(r.match_id)) add(orphans, r.match_id);
    const season = Number(r.season_id);
    const seasonRuns = runsBySeason.get(season) ?? new Map<string, number>();
    add(seasonRuns, r.batter, Number(r.batter_runs));
    runsBySeason.set(season, seasonRuns);
    if (r.player_out === "V Kohli" && r.is_wicket === "TRUE" && r.wicket_kind.toLowerCase() !== "retired hurt") kohliDismissals++;
    if (r.batter === "V Kohli") {
      add(inningsScores, r.match_id + "/" + r.innings, Number(r.batter_runs));
      if (r.team_bowling === "Mumbai Indians") kohliAgainstMumbai += Number(r.batter_runs);
      if (r.bowler === "YS Chahal") kohliAgainstChahal += Number(r.batter_runs);
    }
    if (r.bowler === "YS Chahal") {
      bowlerRuns += Number(r.total_runs) - Number(r.bye_runs) - Number(r.leg_bye_runs) - Number(r.penalty_runs);
      if (Number(r.wide_ball_runs) === 0 && Number(r.no_ball_runs) === 0) legalBalls++;
    }
    if (r.team_batting === "Mumbai Indians") add(mumbaiRuns, r.batter, Number(r.batter_runs));
    if (!Number(r.wide_ball_runs)) add(ballsFaced, r.batter);
    add(runs, r.batter, Number(r.batter_runs));
    if (Number(r.batter_runs) === 6) add(sixes, r.batter);
    if (Number(r.batter_runs) === 4) add(fours, r.batter);
    if (r.is_wicket === "TRUE" && !["null","run out","retired hurt","retired out","obstructing the field"].includes(r.wicket_kind.toLowerCase())) add(wickets, r.bowler);
  }
  const reference = { matches: matches.size, deliveries: deliveries.size, seasons: [Math.min(...seasons), Math.max(...seasons)], unmatched: [...orphans], sixes: leader(sixes), wickets: leader(wickets), runs: leader(runs), fours: leader(fours), wins: leader(wins), venues: leader(venues) };
  console.log(JSON.stringify(reference, null, 2));
  assert.deepEqual(reference.sixes, ["CH Gayle", 359]);
  assert.deepEqual(reference.wickets, ["YS Chahal", 221]);
  assert.deepEqual(reference.unmatched, [["1473495", 63]]);
  assert.deepEqual(reference.runs, ["V Kohli", 8671]);
  assert.deepEqual(reference.fours, ["V Kohli", 774]);
  assert.deepEqual(reference.wins, ["Mumbai Indians", 153]);
  assert.deepEqual(reference.venues, ["Eden Gardens", 77]);
  assert.equal(reference.matches, 1169);
  assert.equal(reference.deliveries, 278205);
  const db = new PGlite();
  await db.exec(await readFile("db/migrations/001_initial_schema.sql", "utf8"));
  await db.exec(await readFile("db/migrations/003_drop_unreliable_ball_match_fk.sql", "utf8"));
  const dataset: DatasetConfig = JSON.parse(await readFile("config/datasets/ipl.json", "utf8"));
  for (const file of dataset.files) {
    const count = await importFile(file, async (statement, values) => (await db.query(statement, values)).rows.length);
    console.log(file.table, count);
  }
  const joined = await db.query<{missing: number}>("SELECT COUNT(*)::int AS missing FROM ball_by_ball b LEFT JOIN ipl_match m USING(match_id) WHERE m.match_id IS NULL");
  assert.equal(joined.rows[0].missing, 63);
  const executionTimes: number[] = [];
  async function runPlan(question: string) {
    const plan = leaderboardPlan(question);
    assert.ok(plan, "No local plan for " + question);
    const sql = enforceRowLimit(validateSql(plan.sql, model, question));
    const started = performance.now();
    const result = await db.query<Record<string, unknown>>(sql);
    executionTimes.push(performance.now() - started);
    return result.rows;
  }
  for (const [question, expected] of [
    ["Who scored the most runs in the latest season available?", leader(runsBySeason.get(Math.max(...seasons))!)],
    ["Who scored the most runs in 2019?", leader(runsBySeason.get(2019)!)],
    ["Who hit the most sixes?", reference.sixes], ["Who hit most 6s?", reference.sixes],
    ["Which batter scored the most fours?", reference.fours], ["Who scored the most runs?", reference.runs],
    ["Who took the most wickets?", reference.wickets], ["Which team won the most matches?", reference.wins],
  ] as const) {
    const result = await runPlan(question);
    assert.deepEqual(result.map(row => Object.values(row).map(String)), [expected.map(String)]);
    console.log("PASS", question);
  }
  const venueRows = await runPlan("Which venues hosted the most matches?");
  assert.equal(venueRows.length, 20);
  assert.deepEqual([venueRows[0].venue, Number(venueRows[0].matches)], reference.venues);
  const teamRows = await runPlan("Which team won the most matches, and who was its highest run scorer?");
  assert.deepEqual(teamRows.map(row => Object.values(row).map(String)), [[...reference.wins, ...leader(mumbaiRuns)].map(String)]);
  console.log("PASS team wins and highest run scorer", teamRows[0]);
  for (const question of ["Compare VK and MSD by runs, sixes and strike rate", "Compare Kholi and Dhoni on runs, sixes and strike rate"]) {
    const rows = await runPlan(question);
    assert.deepEqual(rows.map(row => row.batter), ["MS Dhoni", "V Kohli"]);
    for (const row of rows) {
      assert.equal(Number(row.runs), runs.get(String(row.batter)));
      assert.equal(Number(row.sixes), sixes.get(String(row.batter)));
      assert.equal(row.strike_rate, (100 * runs.get(String(row.batter))! / ballsFaced.get(String(row.batter))!).toFixed(2));
    }
    console.log("PASS", question);
  }
  executionTimes.sort((a,b) => a-b);
  console.log("Local SQL milliseconds", { plans: executionTimes.length, median: Math.round(executionTimes[Math.floor(executionTimes.length/2)]), max: Math.round(executionTimes.at(-1)!) });
  const decimal = (numerator:number, denominator:number) => Number((numerator / denominator).toFixed(2));
  const referenceQueries = [
    ["Kohli highest innings", "WITH scores AS (SELECT match_id, innings_no, SUM(batter_runs) AS score FROM ball_by_ball WHERE batter = 'V Kohli' GROUP BY match_id, innings_no) SELECT MAX(score) AS value FROM scores", Math.max(...inningsScores.values())],
    ["Kohli batting average", "SELECT ROUND(SUM(CASE WHEN batter = 'V Kohli' THEN batter_runs ELSE 0 END)::numeric / NULLIF(COUNT(*) FILTER (WHERE is_wicket AND player_dismissed = 'V Kohli' AND lower(dismissal_kind) <> 'retired hurt'),0),2) AS value FROM ball_by_ball", decimal(runs.get("V Kohli")!, kohliDismissals)],
    ["Runs against Mumbai", "SELECT SUM(batter_runs) AS value FROM ball_by_ball WHERE batter='V Kohli' AND team_bowling='Mumbai Indians'", kohliAgainstMumbai],
    ["Runs against Chahal", "SELECT SUM(batter_runs) AS value FROM ball_by_ball WHERE batter='V Kohli' AND bowler='YS Chahal'", kohliAgainstChahal],
    ["Chahal economy", "SELECT ROUND(6.0*SUM(total_runs-byes-leg_byes-penalty_runs)/NULLIF(COUNT(*) FILTER (WHERE wides=0 AND no_balls=0),0),2) AS value FROM ball_by_ball WHERE bowler='YS Chahal'", decimal(6*bowlerRuns,legalBalls)],
    ["Chahal bowling average", "SELECT ROUND(SUM(total_runs-byes-leg_byes-penalty_runs)::numeric / NULLIF(COUNT(*) FILTER (WHERE is_wicket AND lower(dismissal_kind) NOT IN ('run out','retired hurt','retired out','obstructing the field')),0),2) AS value FROM ball_by_ball WHERE bowler='YS Chahal'", decimal(bowlerRuns,wickets.get("YS Chahal")!)],
    ["Mumbai win percentage of all recorded fixtures", "SELECT ROUND(100.0*COUNT(*) FILTER (WHERE match_winner='Mumbai Indians')/NULLIF(COUNT(*),0),2) AS value FROM ipl_match WHERE team1='Mumbai Indians' OR team2='Mumbai Indians'", decimal(100*wins.get("Mumbai Indians")!,mumbaiFixtures)],
  ] as const;
  for (const [label, sql, expected] of referenceQueries) {
    const { rows } = await db.query<{value:string}>(enforceRowLimit(validateSql(sql,model)));
    assert.equal(Number(rows[0].value),expected,label);
    console.log("PASS",label,expected);
  }
  const roleMigration = (await readFile("db/migrations/002_readonly_role.sql", "utf8")).replace("ON DATABASE neondb", "ON DATABASE postgres");
  await db.exec(roleMigration);
  await db.exec("SET ROLE querypilot_reader");
  const privilege = await db.query<{can_read:boolean; can_write:boolean}>(`SELECT has_table_privilege(current_user, 'ball_by_ball', 'SELECT') AS can_read,
    has_table_privilege(current_user, 'ball_by_ball', 'INSERT,UPDATE,DELETE,TRUNCATE') AS can_write`);
  assert.deepEqual(privilege.rows[0], { can_read:true, can_write:false });
  console.log("PASS local reader table privileges");
  await db.close();
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
