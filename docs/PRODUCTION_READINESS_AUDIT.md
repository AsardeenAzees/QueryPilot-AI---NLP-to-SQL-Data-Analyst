# QueryPilot AI production-readiness audit

**Release decision: Not ready for production release.** The local reader connection string contains the password previously committed by migration 002. Anyone who had repository access could have obtained it. Removing it from the migration protects new installations. Existing credentials require owner-side rotation. Live service behavior and deployed privileges also remain unverified.

## System under review

Baseline commit `f93c614`, clean working tree, Next.js App Router, Node.js 22 on Windows. QueryPilot serves public IPL analytics from historical matches and deliveries. Team and player names, seasons, joins, statistical denominators, and data coverage determine answer correctness. A valid SELECT alone cannot establish that the requested question was answered.

The dashboard submits one question to the query route. The route bounds the body, validates the question, meters it, checks supported scope and optionally reads a versioned Redis entry. A local plan handles recognized rankings, seasons, player comparisons and one compound team analysis. Gemini handles other supported wording using the semantic contract. Both planners pass through the same SQL validation and read-only execution path. The database returns the evidence used for the summary, table, chart and CSV. History stays in the browser. The overview is a separate aggregate endpoint. Build and browser tests can run without service credentials.

## Defect inventory

Severity reflects release impact. Reproduction descriptions identify the code path or test to inspect without disclosing credentials.

| Priority and location | Evidence and root cause | Correction and regression evidence |
|---|---|---|
| P0 · reader provisioning | A private equality comparison matched the configured reader password with the committed migration. The old migration also granted access to future tables by default. | Removed the fixed password and default future-table grant. Verified effective table privileges locally. Rotate existing secrets and review existing grants separately. |
| P1 · SQL validator | The parser checked the outer statement while regular expressions identified relations and collected CTE names globally. Nested query scope and function policy were incomplete. | Walk the parsed tree, scope CTEs sequentially, check relation schemas, functions, casts, joins, locking, and direct base columns. Unit coverage includes nested and union queries and legitimate aliases. |
| P1 · answer summary | Any two-column first row became a leader, including chronological or alphabetical data. Fallback appended model instructions. | Summarize actual labeled values, preserve zero and null, identify first rows and the row ceiling. Result-contract tests exercise these cases. |
| P1 · query planning | Common, verified rankings depended on Gemini availability. No independent check detected a missing season. “Best” and context-free follow-ups had no agreed interpretation. | Use exact whole-request grammar for verified plans, return tied leaders, handle known aliases and clarify missing criteria. Check explicit years against temporal predicates. Route tests and full-data comparisons cover the supported patterns. |
| P1 · repair and diagnostics | Almost every execution exception triggered repair, including connectivity errors. Raw database text reached the repair prompt and exception messages reached logs. | Repair once for selected SQLSTATEs only, send the state code, and revalidate the replacement. Bound Gemini calls and database work. Route tests inject a failed repair, connection failure and timeout. |
| P1 · public abuse protection | Missing Redis yielded success. The limiter SDK can return success with a timeout reason. A production flag could disable enforcement. | Fail closed in production, reject the timeout result, bound Redis transport, and retain optional cache degradation. Covered by cache and route tests. |
| P1 · test data in request handler | An environment flag could return fabricated results from the real query handler. | Removed server-side fixture answers. Playwright intercepts responses in the browser. Its invalid-input test exercises the actual production handler. |
| P1 · overview | A database failure returned HTTP 200 and null metrics. Baseline build classified the endpoint as prerendered. | Dynamic execution, cache successful aggregates at the edge, return 503 and no-store on failure. |
| P2 · API and cache contracts | The question limit applied after JSON decoding. Redis data was trusted, and browser success validation only required a rows array. | Bound streamed request bytes, validate runtime dimensions and cells, use hashed case-preserving versioned keys, and exclude partial results. Route and browser tests include malformed responses. |
| P2 · presentation | Elapsed time advanced fictitious backend stages. Editing a completed question left its old result visible. Text-valued PostgreSQL aggregates could suppress charts. | Report observable waiting state, clear stale results, set a browser deadline, validate chart values and annotate chart subsets. Chromium exercises recovery and result replacement. |
| P2 · importer | Missing statistical headers could silently import default zeros. Invalid Boolean and numeric values became null. Whole CSVs were read into memory before parsing. | Stream source decoding, validate required fields, reject malformed values, and derive total runs from components where absent. Import tests cover failure propagation and conflict behavior. The same importer builds the disposable PostgreSQL dataset. |
| P2 · test isolation | Playwright's dev server encountered an existing Next dev lock. Production also supplies a route announcer with the alert role. | Run against a local production build with isolated credentials and scope assertions to the application alert. |
| P2 · rate configuration | Documentation described both 10 and 20 as the public quota. | Default remains 10 per window. Set 20 and a 24-hour window explicitly for the intended deployment. |
| Dependency advisories | Baseline npm production audit reported nine entries including one critical and six high severity entries. | Use the final lockfile and registry audit results below. Dependency audit results depend on the registry snapshot. |

## Independent dataset checks

`npm run data:verify` first counts raw CSV records and independently aggregates the published metrics. It then creates a fresh local PGlite PostgreSQL database, applies schema and FK migrations, runs the application's CSV importer and executes validated analytical plans. No Neon account, production read or Gemini quota is involved. The role migration uses the local database name for its CONNECT grant.

| Source check | Result |
|---|---|
| Recorded coverage | 2008–2025, 1,169 distinct matches, 278,205 distinct delivery keys |
| Other imported tables | 16 teams and 772 player-info records |
| Most sixes | CH Gayle, 359 |
| Most credited wickets | YS Chahal, 221, excluding run out, retired hurt, retired out, and obstructing the field |
| Most batter runs and fours | V Kohli, 8,671 runs and 774 fours |
| Most match wins by recorded team name | Mumbai Indians, 153 |
| Leading run scorer for that team | RG Sharma, 5,878 |
| Most frequent exact venue label | Eden Gardens, 77 |
| Kohli innings high and runs per dismissal | 113 and 39.59 |
| Kohli runs facing Mumbai Indians and YS Chahal | 927 and 63 respectively |
| Chahal runs per six legal balls and per credited wicket | 7.96 and 22.77 |
| Mumbai wins per 100 recorded participating fixtures | 55.23 |
| Delivery rows without a fixture | 63, all under match ID 1473495 |

Counts use the source records and spellings as supplied. Delivery-only statistics retain all 63 unmatched deliveries. An inner join to fixtures excludes those rows. A left join keeps them with missing fixture attributes. No ID was guessed and no source row was edited. Exact venue or team labels can split historically related names. Unique delivery keys establish absence of primary-key duplicates, not completeness of sporting events. Some biographical and umpire columns in the schema are absent from the CSVs. The recorded result margin represents run victories. Historical seasons, super-over conventions and franchise identity matter when comparing with other publishers.

## Evaluation design and acceptance gates

* All deterministic gates must pass. Data aggregates, ties, scoped filters and compared numbers require exact agreement with the independent oracle, allowing decimal rounding only where specified. A different valid SQL formulation is acceptable.
* Provider and storage tests use deterministic injected responses. The provider permits at most one transient retry per generation operation, with jitter and a shared request deadline. Credential and quota failures stop. The SQL repair path is separate and bounded. Per-operation timeout and database transaction controls also apply.
* The browser suite covers the actual production bundle, desktop and mobile Chromium, keyboard submission, duplicate submission, theme, SQL viewer, history, CSV, error displays, malformed responses, and retry. Browser fixtures establish rendering behavior only.
* To run the opt-in staging suite, set `RUN_IPL_LIVE=1`, `TEST_DATABASE_URL`, `TEST_GEMINI_API_KEY` and `TEST_GEMINI_MODEL` explicitly in the process environment, then run `npm run test:live`. Use a staging reader against the verified dataset. The suite inspects effective privileges and exercises eight live model prompts, comparing returned leader and value. Budget for one generation plus a possible transient retry per prompt. Compare results manually for complex analytical requests before approving release.
* Use production success, failure category, repair frequency, cache-hit frequency, and stage durations grouped by request ID for operations. Establish traffic and latency thresholds using observed staging load. The local suite does not measure a deployed p95, cache hit rate, or general Gemini accuracy.

## Release checklist and outstanding risks

1. Rotate the exposed database reader credential at the provider, update each consuming environment, terminate or review old sessions, and check database access history. Verify that the old credential has been retired. A Git edit cannot rotate an existing role.
2. Confirm deployed reader memberships, schema creation privileges, executable user-defined functions, default grants and privileges on existing and newly added tables. Check that the runtime has no admin credential. Migration verification in a new database cannot establish the state of an existing deployment.
3. Run staging evaluations on the actual configured Gemini model and Neon dataset. Review comparisons, multi-condition joins, bowling economy, batting average, historical aliases, nonmatches and out-of-scope questions. General generated SQL can still omit conditions or use a wrong denominator. Explicit year checks are conservative and provide limited evidence of intent alignment.
4. Configure a working production limiter with the desired allowance and trusted ingress. Confirm 429/reset behavior and recovery from Redis failures. Cache keys include the dataset revision. Change it when replacing the dataset. Concurrent cache misses can still duplicate upstream work across instances.
5. Confirm dataset redistribution rights, deployment settings, successful overview, and a fresh uncached query on the target deployment. Check reference IDs in logs during a controlled failure. Live provider quota, proxy behavior, deployment secrets, network latency and deployment health were outside the local verification boundary.

## Execution results

Baseline typecheck, lint, 30 unit tests and the production build passed. The original Next build loaded the existing local environment and prerendered the overview. It may have issued the original read-only aggregate during that build. No hosted database or provider was selected for live evaluation, migration, import or credential changes. Baseline Playwright stopped before test execution because of the shared dev lock. Running the browser suite against a production build exposed two ambiguous test selectors. Both were corrected to target the intended alert.

Full-data verification imported 16 team records, 772 player records, 1,169 matches and 278,205 deliveries via the application importer. All 11 local-plan requests matched the independent CSV oracle, including both sixes phrasings and both comparison phrasings. All seven additional statistical reference queries matched. The 11 local SQL executions took a median of 120 ms and a maximum of 298 ms in one warm, in-process PostgreSQL run. These timings exclude import, browser, network and model latency. All 11 plans require zero Gemini requests. The baseline routed each cache miss through Gemini.

The production dependency lockfile audit went from nine advisory entries to zero after updating dependencies, including Next.js from 16.2.11 to 16.5.1. The initial full-tree update timed out at the package registry. Resolving the production dependency graph separately produced the audited lockfile.

| Final gate | Observed result |
|---|---|
| TypeScript and ESLint | Both passed. A concurrent typecheck raced Next’s generated type files during build. The sequential rerun passed. |
| Vitest | 98 passed, zero failed. Nine staging-only tests skipped (eight Gemini evaluations and one deployed-role check). |
| Production build and Playwright | The Next.js 16.5.1 production build passed. All 17 Chromium browser tests passed against it. |
| Full dataset | All 11 application plans, seven additional statistical references, integrity checks and local reader privilege check passed. |
| Production dependency audit | Zero known advisories reported by npm for the final production dependency graph. |

The patched Next.js archives were checked against the lockfile integrity hashes after interrupted registry downloads. npm completed installation with a cleanup warning for an old native binary held open by the existing local dev server. Restart that dev server to pick up the patched runtime. The production build and browser suite ran in new processes.
