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

`npm run start:genie` serves both the browser app and the SSE chat endpoint. The MCP server and Genie use `API_URL` for the commerce API; Genie uses `MCP_URL` for the MCP endpoint. For deployment, set the MCP server's `HOST=0.0.0.0` and configure `MCP_ALLOWED_HOSTS` to the accepted host names.

Open Genie at its HTTP URL after starting all three services; do not double-click `agent\public\index.html` for a full ordering session. The page's relative stylesheet and script paths also work when the HTML is opened directly, but authentication and chat still need the running API and Genie services.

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

## Accounts and test token

Create a normal account in Genie or use:

- `POST /api/auth/signup` with email, password (at least 8 characters), diet, allergens, city, address, and optional budget/coordinates.
- `POST /api/auth/login` with email and password.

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

This README describes how to reproduce the evaluation and does not publish a run-specific score. Treat a run as valid only after confirming it completed without model-provider or service errors; unit tests alone are not end-to-end evaluation results.

## Current limitations

- Genie conversation and MCP session state is in process memory with a 30-minute idle timeout; run a single agent instance or add shared storage before horizontal scaling.
- When signup has no explicit coordinates, delivery ETA uses city-center coordinates; address geocoding is not included.
- The order simulator advances orders after placement in a local process; it is a demo lifecycle, not a durable production job queue.
- Preference suggestions are derived from recent order snapshots and are not a separately learned or editable preference profile.
- This checkout is not configured with a production deployment. Configure hosted PostgreSQL, secrets, HTTPS, and service URLs before exposing it publicly.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for data flow, safety boundaries, and implementation details.
