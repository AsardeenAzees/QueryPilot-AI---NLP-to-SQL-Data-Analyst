import type { GeneratedQuery } from "./schemas";

export function assessQuestion(question: string): { code: string; message: string } | undefined {
  if (/\b(country of birth|birthplace|date of birth|batting average at home ground)\b/i.test(question)) {
    return { code: "QUESTION_NOT_ANSWERABLE", message: "The supplied files lack the birth or home-ground metadata needed for that statistic. You can filter match and delivery statistics by recorded venue." };
  }
  if (/\b(weather|forecast the winner|who will win|predict the winner)\b/i.test(question)) {
    return { code: "QUESTION_NOT_ANSWERABLE", message: "The IPL dataset supports historical statistics. Try asking which team won the most matches in a season." };
  }
  if (/^(?:and |what about |how about )?(?:in )?(?:the )?(?:previous|last|next) season[?.! ]*$/i.test(question)
    || /\b(best|better|greatest|performed better|compare)\b/i.test(question) && !/\b(runs|sixes|fours|wickets|strike rate|economy|wins|wins? percentage|average|matches won)\b/i.test(question)) {
    return { code: "CLARIFICATION_REQUIRED", message: "Please specify the player or team, the statistic to compare, and any season filter. For example, compare Kohli and Dhoni by batting strike rate." };
  }
}

// Build local SQL only when the complete request matches a supported pattern.
export function leaderboardPlan(question: string): GeneratedQuery | undefined {
  const text = question.toLowerCase().trim().replace(/[?!.]+$/, "").replace(/\s+/g, " ").replace(/ in ipl history$/, "");
  if (text === "which venues hosted the most matches") {
    return {
      title: "Top 20 IPL venues by matches hosted",
      shortAnswerInstruction: "Report the leading venue and match count.",
      sql: "SELECT venue, COUNT(*) AS matches FROM ipl_match WHERE venue IS NOT NULL GROUP BY venue ORDER BY matches DESC, venue LIMIT 20",
      chart: { type: "bar", xKey: "venue", yKey: "matches" },
    };
  }
  if (/^which team (?:has )?won (?:the )?most matches,? and who was its highest run scorer$/.test(text)) {
    return {
      title: "Most wins and top run scorers by recorded team name",
      shortAnswerInstruction: "Report the wins, batter, and runs for each tied leader.",
      chart: { type: "none", xKey: null, yKey: null },
      sql: `WITH wins AS (
        SELECT match_winner AS team, COUNT(*) AS wins FROM ipl_match WHERE match_winner IS NOT NULL GROUP BY match_winner
      ), leaders AS (
        SELECT team, wins FROM wins WHERE wins = (SELECT MAX(wins) FROM wins)
      ), scores AS (
        SELECT team_batting AS team, batter, SUM(batter_runs) AS runs FROM ball_by_ball GROUP BY team_batting, batter
      )
      SELECT leaders.team, leaders.wins, scores.batter, scores.runs FROM leaders
      LEFT JOIN scores ON scores.team = leaders.team
      WHERE scores.runs IS NULL OR scores.runs = (SELECT MAX(s.runs) FROM scores s WHERE s.team = leaders.team)
      ORDER BY leaders.team, scores.batter`,
    };
  }
  const comparison = comparisonPlan(text);
  if (comparison) return comparison;
  const season = text.match(/ in (?:(?:the )?(\d{4})(?: season)?|(?:the )?latest season(?: available)?)$/);
  const subject = season ? text.slice(0, season.index) : text;
  const metrics = [
    { pattern: /^(?:who|which (?:batter|batsman|player)) (?:hit|has hit|scored) (?:the )?most (?:sixes|6s)$/, group: "batter", metric: "sixes", aggregate: "COUNT(*)", table: "ball_by_ball", filter: "batter_runs = 6" },
    { pattern: /^(?:who|which (?:batter|batsman|player)) (?:hit|has hit|scored) (?:the )?most (?:fours|4s)$/, group: "batter", metric: "fours", aggregate: "COUNT(*)", table: "ball_by_ball", filter: "batter_runs = 4" },
    { pattern: /^(?:who|which (?:batter|batsman|player)) (?:scored|has scored) (?:the )?most runs$/, group: "batter", metric: "runs", aggregate: "SUM(batter_runs)", table: "ball_by_ball", filter: "batter IS NOT NULL" },
    { pattern: /^(?:who|which bowler) (?:took|has taken) (?:the )?most wickets$/, group: "bowler", metric: "wickets", aggregate: "COUNT(*)", table: "ball_by_ball", filter: "is_wicket AND lower(dismissal_kind) NOT IN ('run out','retired hurt','retired out','obstructing the field')" },
    { pattern: /^which team (?:won|has won) (?:the )?most matches$/, group: "match_winner", metric: "wins", aggregate: "COUNT(*)", table: "ipl_match", filter: "match_winner IS NOT NULL" },
  ];
  const metric = metrics.find(item => item.pattern.test(subject));
  if (!metric) return;
  const { group, aggregate, table, filter } = metric;
  const period = !season ? "" : season[1] ? ` AND season_id = ${Number(season[1])}` : ` AND season_id = (SELECT MAX(season_id) FROM ${table})`;
  return {
    title: `Most ${metric.metric} in the IPL dataset${season ? " — " + (season[1] ?? "latest recorded season") : ""}`, shortAnswerInstruction: "Report all tied leaders.",
    sql: `WITH totals AS (SELECT ${group}, ${aggregate} AS ${metric.metric} FROM ${table} WHERE ${filter}${period} GROUP BY ${group}) SELECT ${group}, ${metric.metric} FROM totals WHERE ${metric.metric} = (SELECT MAX(${metric.metric}) FROM totals) ORDER BY ${group}`,
    chart: { type: "none", xKey: null, yKey: null },
  };
}

export function scopeQuestion(question: string) {
  const parts = question.split(/[?;]+\s*/).map(part => part.trim()).filter(Boolean);
  if (parts.length > 1) {
    const assessed = parts.map(part => ({ part, issue: assessQuestion(part) }));
    const supported = assessed.filter(item => !item.issue);
    const unresolved = assessed.filter(item => item.issue);
    if (supported.length === 1 && unresolved.length) {
      return { question: supported[0].part, warnings: unresolved.map(item => `Unanswered: ${item.part}. ${item.issue!.message}`) };
    }
  }
  return { question, warnings: [], issue: assessQuestion(question) };
}

const playerAliases = new Map<string, string>([
  ["kohli","V Kohli"], ["vk","V Kohli"], ["virat kohli","V Kohli"], ["v kohli","V Kohli"], ["kholi","V Kohli"],
  ["dhoni","MS Dhoni"], ["ms dhoni","MS Dhoni"], ["msd","MS Dhoni"], ["m s dhoni","MS Dhoni"],
]);
const comparisonMetrics: Record<string, string> = {
  runs: "SUM(batter_runs) AS runs",
  sixes: "COUNT(*) FILTER (WHERE batter_runs = 6) AS sixes",
  fours: "COUNT(*) FILTER (WHERE batter_runs = 4) AS fours",
  "strike rate": "ROUND(100.0 * SUM(batter_runs) / NULLIF(COUNT(*) FILTER (WHERE wides = 0), 0), 2) AS strike_rate",
};

function comparisonPlan(text: string): GeneratedQuery | undefined {
  const match = /^compare ([a-z ]+) (?:and|vs\.?) ([a-z ]+) (?:by|on) (.+)$/.exec(text);
  if (!match) return;
  const first = playerAliases.get(match[1]), second = playerAliases.get(match[2]);
  const metrics = [...new Set(match[3].split(/\s*,\s*(?:and\s+)?|\s+and\s+/)
    .map(metric => metric === "batting strike rate" ? "strike rate" : metric))];
  if (!first || !second || first === second || !metrics.every(metric => Object.hasOwn(comparisonMetrics, metric))) return;
  return {
    title: `${first} and ${second} — ${metrics.join(", ")}`,
    sql: `SELECT batter, ${metrics.map(metric => comparisonMetrics[metric]).join(", ")} FROM ball_by_ball WHERE batter IN ('${first}', '${second}') GROUP BY batter ORDER BY batter`,
    shortAnswerInstruction: "Compare the requested statistics in dataset name order.",
    chart: { type: "bar", xKey: "batter", yKey: metrics[0].replaceAll(" ", "_") },
  };
}
