# Deploy QueryPilot AI with Cloudflare Workers

The app runs as a full-stack Worker with a dashboard and two API routes. Neon stores the IPL data. The Cloudflare build uses a SQLite-backed Durable Object for each visitor's daily allowance and the Workers Cache API for one-hour result caching. No Upstash credentials, CSV uploads or database migrations are needed for the existing Neon dataset.

## 1. Prepare the two secrets

Rotate the previously exposed Neon reader password before publishing. Update the local `DATABASE_URL` to match. Keep the administrator connection string local.

In [Workers & Pages](https://dash.cloudflare.com/), create a Worker named **querypilot-ai** using the Hello World starter. This lets you configure both runtime secrets before the first GitHub deployment. If the Worker exists, open it directly.

Under **Settings → Variables and Secrets**, add both values with type **Secret** and save the changes.

| Name | Value |
| --- | --- |
| `DATABASE_URL` | The Neon connection string for `querypilot_reader` with the rotated password |
| `GEMINI_API_KEY` | Your Google Gemini API key |

Keep these out of Git, build variables and public environment variables. Never upload the whole local `.env` file. It also contains `DATABASE_ADMIN_URL`.

## 2. Connect GitHub

Open **Settings → Builds → Connect**, authorize the repository and use the following settings.

| Setting | Value |
| --- | --- |
| Repository | `AsardeenAzees/QueryPilot-AI---NLP-to-SQL-Data-Analyst` |
| Production branch | `main` |
| Root directory | Repository root |
| Build command | `npm run build:vinext` |
| Deploy command | `npm run deploy:vinext` |
| Build variable `NODE_VERSION` | `22.24.0` |

Use the production branch only for the initial setup. Start the first build from the dashboard. Subsequent pushes to `main` will trigger deployments when automatic builds are enabled.

The build creates Cloudflare Build Output in `.cloudflare/output`. The deploy script runs `cf deploy --prebuilt`. The Worker name must match [cloudflare.config.ts](../cloudflare.config.ts). This file also sets the Gemini model, the data revision and a 20-question daily limit per IP, reset at midnight UTC. Cloudflare provisions the Durable Object with the Worker. The Cache API stores successful, complete answers per data center.

## 3. Check the live site

Open the Worker URL and append `/api/overview`. The existing database should return 1,169 matches and 278,205 deliveries. Ask “Who hit the most sixes?” on the dashboard. The expected answer is CH Gayle with 359. This uses local SQL. To test Gemini separately, ask “How many runs did V Kohli score against Mumbai Indians?” This request can use API quota.

If the overview returns 503, check the reader secret and Neon permissions. For `RATE_LIMIT_UNAVAILABLE`, check the Worker logs and the `QuestionLimit` Durable Object. The Worker fails closed if it cannot enforce the limit.

## Local verification

Use Node.js 22.24.0 and npm. Run `npm ci`, `npm run build:vinext`, then `npm run check:vinext` for an offline deployment check. Use `npm run start:vinext` to preview the built Worker with local secrets. The regular `npm run dev` command still uses Next.js and the original Upstash integration.

See [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) and [runtime secrets](https://developers.cloudflare.com/workers/configuration/secrets/).
