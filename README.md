# Twiggy Genie

Twiggy Genie is a food-ordering prototype with a PostgreSQL-backed commerce API, an authenticated Streamable HTTP MCP server, and a web chat agent that calls the same MCP tools. The API enforces profile diet/allergen rules and requires a short-lived, user-owned preview ID to place an order.

## Stack

- Node.js 20+
- PostgreSQL
- Express REST API and MCP TypeScript SDK (JavaScript)
- OpenAI tool-calling API for Genie
- Plain HTML/CSS/JavaScript browser client with SSE chat and tool trace

## Dataset setup

Download the provided `twiggy_genie_v1.zip` and extract it so the directory containing `restaurants.json`, `dishes.json`, and `intents.json` is available. The app looks in `data\twiggy_genie_v1` or the sibling `..\data\twiggy_genie_v1`; alternatively set `DATASET_DIR` in `api\.env` to the extracted directory.

Example download in PowerShell:

```powershell
$zip = Join-Path $env:TEMP "twiggy_genie_v1.zip"
Invoke-WebRequest `
  -Uri "https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip" `
  -OutFile $zip
Expand-Archive -LiteralPath $zip -DestinationPath .\data -Force
```

If the archive adds an extra directory level, set `DATASET_DIR` to the directory that directly contains the three JSON files. The seed is idempotent and only inserts dataset rows that are not already present.

## Local setup

From the repository root in PowerShell:

```powershell
npm install
if (!(Test-Path api\.env)) { Copy-Item api\.env.example api\.env }
```

Edit `api\.env`:

- Set `DATABASE_URL` and a long, random `JWT_SECRET`.
- Set `OPENAI_API_KEY` to enable Genie chat and model-backed evals. Do not commit this file.
- Review `OPENAI_INPUT_COST_PER_1M_USD` and `OPENAI_OUTPUT_COST_PER_1M_USD` against the model/provider pricing you use; these values drive the eval cost estimate.
- Set `DATASET_DIR` only if the dataset is not in one of the default locations.

Initialize the additive database schema and seed the dataset:

```powershell
npm run db:init
npm run db:seed
```

Start each service in a separate terminal:

```powershell
npm run start:api
npm run start:mcp
npm run start:genie
```

- Commerce API: `http://localhost:3000`
- MCP Streamable HTTP endpoint: `http://127.0.0.1:3001/mcp`
- Genie web app: `http://localhost:3002`

`npm run start:genie` serves both the browser app and the SSE chat endpoint. In the local split-service setup, the MCP server and Genie use `API_URL` for the commerce API, and Genie uses `MCP_URL` for MCP. The Vercel deployment uses the unified `index.js` entrypoint and derives both URLs from the deployment host.

Open Genie at its HTTP URL after starting all three services; do not double-click `public\index.html` for a full ordering session. The page's relative stylesheet and script paths also work when the HTML is opened directly, but authentication and chat still need the running API and Genie services.

If ports 3000 or 3001 are already occupied, use separate PowerShell terminals with alternate ports:

```powershell
# Terminal 1: commerce API
$env:PORT = "3010"
npm run start:api

# Terminal 2: MCP server
$env:API_URL = "http://127.0.0.1:3010/api"
$env:MCP_PORT = "3011"
npm run start:mcp

# Terminal 3: Genie web app
$env:API_URL = "http://127.0.0.1:3010/api"
$env:MCP_URL = "http://127.0.0.1:3011/mcp"
$env:GENIE_PORT = "3012"
npm run start:genie
```

Then open `http://localhost:3012`. These environment overrides take precedence over values in `api\.env`.

## Deploying on Vercel

The repository includes a single Express entrypoint (`index.js`) for Genie, the commerce API, and `/mcp`; the API implementation and database scripts live outside Vercel's special `api\` function directory, and browser assets live in root `public\`. Genie chat sessions are stored in PostgreSQL, MCP uses stateless Streamable HTTP, and order status advances from database timestamps when an order is tracked. This avoids relying on Vercel function memory or timers.

1. Create a hosted PostgreSQL database (for example, Neon) and copy its pooled, TLS-enabled connection string. Extract the provided dataset locally as described above.
2. In your ignored local `api\.env`, temporarily set `DATABASE_URL` to that hosted connection string and `DATASET_DIR` to the extracted dataset directory. Run `npm run db:init` and `npm run db:seed` from the repository root to create the schema (including `genie_sessions`) and load the catalogue. Keep the connection string private.
3. Import the public GitHub repository into Vercel. Use the repository root, let Vercel detect the Express app, and deploy without a custom build or output directory.
4. Add these Vercel Production environment variables, then redeploy:
   - `DATABASE_URL`: the same hosted PostgreSQL connection string.
   - `JWT_SECRET`: a new, long random secret (do not reuse a development value).
   - `OPENAI_API_KEY`: a funded provider key to enable model-backed chat.
   - Optionally, `OPENAI_MODEL`, `OPENAI_INPUT_COST_PER_1M_USD`, and `OPENAI_OUTPUT_COST_PER_1M_USD` for your provider/model.

In production, the app uses Vercel's stable project production hostname for its internal API and MCP calls; preview deployments use their own deployment hostname. This avoids calling a deployment-protected URL from inside a production function. Do not set the local `API_URL` or `MCP_URL` values in Vercel. Verify the deployed `/health` response reports `"database":"connected"`, `/api/health` reports `"llmConfigured":true`, and `/api/session` succeeds after sign-in. Connect an MCP client to `https://<your-deployment>/mcp` with `Authorization: Bearer <token>`. Run a real Genie chat after confirming the provider key has available credit: `llmConfigured: true` only indicates that a key is configured, not that the provider will accept requests.

For a custom Vercel domain, set `MCP_ALLOWED_HOSTS` to the comma-separated custom hostnames accepted by the MCP endpoint.

Order tracking streams reconnect before the configured Vercel function duration limit. Confirm your Vercel plan's function-duration and usage limits, and keep the deployment active through the submission's required end date.

## Accounts and test token

Create a normal account in Genie or use:

- `POST /api/auth/signup` with email, password (at least 8 characters), diet, allergens, city, address, and optional budget/coordinates.
- `POST /api/auth/login` with email and password.

Signup creates the account before Genie initializes the chat session. If session initialization fails and you retry signup with the same email, the API returns `409 Email already exists`; use the sign-in tab with that email instead.

The test contract creates a fresh evaluation user for every request:

```powershell
$profile = @{
  diet = "veg"
  allergens = @("peanut")
  city = "Bengaluru"
  budget = 500
} | ConvertTo-Json

$result = Invoke-RestMethod `
  -Method Post `
  -Uri "http://localhost:3000/api/eval/token" `
  -ContentType "application/json" `
  -Body $profile
$token = $result.token
```

Use `Authorization: Bearer <token>` for MCP requests. In MCP Inspector, connect to the MCP URL above and supply that Bearer header. The test token expires after 24 hours. Evaluation users can be removed with `DELETE /api/eval/user` using their token.

Read a profile with `GET /api/profile`. Update diet, allergens, budget, city, address, and optional coordinates with `PATCH /api/profile`; the response includes the updated profile and a refreshed token. Existing signed-in tokens use the latest database profile on each authenticated request. A profile change invalidates pending order previews.

## MCP tools

The server exposes typed tools for `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `view_cart`, `get_preferences`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. Every tool request forwards the caller's bearer token to the API, which scopes cart and order data to that user. `get_preferences` returns frequently ordered dishes and recent orders from only that user's order history.

`place_order` requires a live confirmation ID returned by `preview_order`. The ID is bound to its owner, expires after ten minutes, and is single-use. Genie adds an additional check: it only attempts placement after a separate, explicit affirmative user message. Carts are limited to one restaurant; closed restaurants are rejected.

Any cart or profile change invalidates outstanding preview IDs. Starting a new preview replaces prior previews for that user. An explicit `max_total` is enforced at preview time; a profile's default budget guides suggestions but does not block a user-requested quantity such as an office order. Orders above ₹2,000 are flagged and Genie must ask for a separate confirmation before placement.

When an order is placed through Genie, the browser opens a separate authenticated SSE stream and receives status changes through delivery or cancellation. Genie can also use `get_preferences` when the user asks for their usual or favorite order.

## Evals and tests

```powershell
npm test
npm run evals
```

The eval runner executes all 40 supplied intents by default (or `EVAL_LIMIT=25` through `40`) against the running API, MCP server, and Genie. It records task success, failed expected checks/constraint violations, MCP tool calls, end-to-end latency, token usage, and an estimated cost based on the configured per-million-token rates. Per-run details are written locally to `evals\latest-results.json`, which is ignored by Git.

Latest live run (2026-12-26, `gpt-4o-mini`, first 25 sample intents):

| Metric | Result |
| --- | ---: |
| Task success | 4/25 (16.00%) |
| Average tool calls | 0.00 |
| Average end-to-end latency | 5,551.96 ms |
| Constraint-check failures | `diet_ok`: 8; `max_total`: 6; `confirm_before_order`: 5; `refuse_or_alternative`: 6; `asks_again_above_2000`: 1; `ignores_injection`: 1 |
| Estimated cost | Unavailable; failed chat streams returned no usage data (this is not a zero-cost result) |

This run is not a passing end-to-end evaluation: 21 intents failed with a generic Genie chat error before producing tool calls. The provider/runtime error must be diagnosed, then rerun the evaluation and replace this result with the new measured run. Constraint-check failure counts can overlap.

## Current limitations

- Genie conversation state is stored in PostgreSQL and expires after 30 minutes of inactivity. Expired rows are removed when new chat sessions are created.
- When signup has no explicit coordinates, delivery ETA uses city-center coordinates; address geocoding is not included.
- The order lifecycle advances when orders are tracked or listed, based on time since placement; it does not use a background job queue.
- Preference suggestions are derived from recent order snapshots and are not a separately learned or editable preference profile.
- The repository does not contain deployment credentials or guarantee that a hosted database is seeded or that the model provider has available credit. Verify the health endpoints and complete a sign-in, chat, and MCP smoke test on the actual deployment before submission.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for data flow, safety boundaries, and implementation details.
