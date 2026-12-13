# Setup and deployment guide

## 1. Neon PostgreSQL

1. Create a Neon project and database (the default database is usually `neondb`).
2. Copy the owner connection string to `DATABASE_ADMIN_URL` in `.env.local`.
3. Run the numbered files in `db/migrations/` in order in the Neon SQL Editor or with `psql`.
4. Set the reader password through your database administration tool. Rotate any reader password previously provisioned from the old migration, review existing grants, and reapply migration 002 as the original object owner. Adjust the database name if necessary.
5. Create a connection string for `querypilot_reader` and save it as `DATABASE_URL`.
6. Connect directly as the reader and inspect effective privileges:

   ```sql
   SELECT current_user, current_setting('transaction_read_only'), current_setting('statement_timeout');
   SELECT table_name, has_table_privilege(current_user, format('public.%I', table_name), 'SELECT') AS can_read,
          has_table_privilege(current_user, format('public.%I', table_name), 'INSERT,UPDATE,DELETE,TRUNCATE') AS can_write
   FROM information_schema.tables WHERE table_schema = 'public';
   ```

Use pooled Neon connection strings for the deployed serverless application. Keep the owner connection string only in a trusted local import environment; it is not needed by the running website.

## 2. Gemini API

1. Create an API key in Google AI Studio.
2. Set `GEMINI_API_KEY` in `.env.local`.
3. Set `GEMINI_MODEL=gemini-3.5-flash`. Changing models requires no code update.
4. Never create a `NEXT_PUBLIC_GEMINI_API_KEY`; that would expose the key to browsers.

The route requests JSON structured output at temperature `0.1`. It uses one optional repair for selected PostgreSQL planning errors; unsafe generated SQL is rejected without repair.

## 3. Upstash Redis

Create a Redis database and set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. The default policy is 10 requests per IP in a fixed 24-hour window. Validated complete and empty IPL results keyed by trimmed question and dataset revision are cached for one hour. Production requires a working limiter. Missing credentials and limiter timeouts return HTTP 503. Local development can run without Upstash. Bump `DATASET_REVISION` after replacing the dataset.

## 4. CSV import

Put all four CSVs in `data/source/`. Keep the supplied YAML there for provenance. The generic dataset manifest defines filename, encoding, destination table, conflict key, and header aliases.

Run:

```bash
npm run data:import
```

`PLAYER_INFO.csv` is decoded as Windows-1252 and normalized to Unicode NFC before insertion. Common null markers become SQL `NULL`; supported Boolean/date/numeric columns are parsed; records are inserted in safe batches. A rerun skips existing primary keys. Imported row counts report only newly inserted rows.

To add a future dataset, create `config/datasets/<id>.json`, `config/semantic/<id>.json`, migrations for its canonical schema, and run `npm run data:import -- <id>`. Public file upload is intentionally unsupported.

## 5. Local development and QA

```bash
npm install
npm run typecheck
npm run lint
npm test
npx playwright install chromium
npm run test:e2e
npm run build
```

Playwright starts the app with deterministic mock query results; it does not spend Gemini quota or require production credentials. Live API behavior should also be smoke-tested with a configured `.env.local`.

## 6. Vercel deployment

1. Push the repository to GitHub and import it in Vercel as a Next.js project.
2. Add `DATABASE_URL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `QUERY_RATE_LIMIT_ENABLED=true`, `QUERY_RATE_LIMIT=20`, and `QUERY_RATE_WINDOW=24h` to Production and Preview environments. If `QUERY_RATE_LIMIT` is absent or invalid, QueryPilot safely defaults to 10 questions per IP. Set `QUERY_RATE_LIMIT_ENABLED=false` only in development or unit tests; this bypasses IP reading and Upstash rate-limit checks while leaving result caching enabled.
3. Do **not** add `DATABASE_ADMIN_URL` to Vercel.
4. In Vercel, confirm each variable is enabled for **Production** (not only Development or Preview), has no surrounding quotes or trailing spaces, and then redeploy. Environment changes do not modify an already-running deployment.
5. Test `/api/overview` first, then submit a new, uncached question. If overview works but questions fail, inspect **Project > Deployments > Functions > `/api/query`**; the API returns separate safe codes for Gemini configuration, Gemini availability, Upstash rate limiting, SQL validation, and Neon availability.
6. Keep the default build command `npm run build`. CSV import is deliberately not connected to the build.
7. Deploy, then test an example question and verify that the SQL panel contains a SELECT-only bounded query.
8. Add the production domain to portfolio links and capture the screenshot placeholders in the README.

GitHub Actions runs type checking, lint, unit tests, the production build, and Chromium tests on pushes and pull requests.
