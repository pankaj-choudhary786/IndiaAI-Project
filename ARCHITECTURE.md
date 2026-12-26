# Architecture

## Services and data flow

- **Commerce API** (`api/server.js`) owns authentication, user profiles, restaurants, menus, carts, previews, orders, tracking, and cancellation. PostgreSQL stores the users and seeded catalog. Profile diet/allergen rules are applied to restaurant search and menus and are rechecked when a dish is added and when the cart is previewed.
- **MCP server** (`mcp/index.js`) exposes commerce operations and per-user order preferences over Streamable HTTP. It requires a Bearer token for every request and forwards that token to the API; the API verifies the JWT and scopes every cart/order operation by the token's user ID.
- **Genie agent and UI** (`agent/server.js`, `agent/public/`) keep a user-bound MCP client session, send tool definitions to OpenAI for tool calling, stream assistant text and tool traces using SSE, and stream cart/preview updates to the browser. When users ask for their usual meal, Genie queries that user's past orders through MCP. After placement, the browser subscribes to an authenticated SSE order-status stream. Multi-turn conversation history and pending confirmations are kept in memory for up to 30 minutes of inactivity.
- **Dataset** is resolved by `dataset.js` from `DATASET_DIR`, `data/`, or the sibling data folder. `api/seed.js` loads the supplied restaurant and dish JSON.
- **Evals** (`evals/run-evals.js`) create isolated test users, run the sample requests through the actual Genie/MCP stack, score the stated expectations, and remove eval sessions/users after each intent.

## Commerce and order lifecycle

ETA is the maximum dish preparation time in the cart plus travel time calculated from restaurant and profile coordinates using a 30 km/h average. Every restaurant search result includes ETA; an ETA filter removes slower results. If explicit user coordinates are absent, a city-center coordinate is used for the six supplied cities. Restaurant search uses open restaurants in the user's city and can filter on cuisine, veg-only, dish price, restaurant rating, and ETA. Search and menu allergen checks normalize common aliases such as `peanuts`/`peanut` and `soya`/`soy`.

Every cart belongs to one user and accepts items from one restaurant. Cart changes, profile changes, and new previews invalidate outstanding preview IDs. Closed restaurants are excluded from search and rejected by menu/cart/preview/place operations. Preview creates an order-table `PREVIEW` row and returns a UUID confirmation ID. Placement locks that row, checks ownership, expiry, and restaurant availability, marks it `PLACED`, invalidates other previews, and clears the user's cart in a database transaction. The API simulator then moves it through `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED`; cancellation is only allowed before preparation.

The confirmation ID remains server-side because the server must own expiry, user binding, cart snapshot, and one-time use; a model-generated or client-generated ID is not evidence that a current cart was previewed. Genie additionally rejects `place_order` unless it sees a separate explicit affirmative message on a later turn and the tool call carries the currently pending ID. Explicit order price caps are enforced during preview. A profile's default budget guides selection, while requested quantities may exceed it; totals above ₹2,000 are marked for renewed user confirmation.

## Safety boundaries

- The API—not only the model prompt—enforces diet/allergen restrictions and rejects closed restaurants and cross-city dishes.
- Restaurant descriptions are stripped from restaurant/menu tool results before those results reach the LLM. Catalog text is treated as untrusted data.
- Preview validates the cart again and stores a snapshot. Placement only accepts the fresh, user-owned confirmation record and rejects expired/replayed IDs.
- Evaluation tokens are explicitly marked and only those tokens can use the evaluation-user cleanup endpoint.
- Normal account passwords are stored as salted scrypt hashes.

## Operational limits and validation status

- MCP and Genie session state is process-local; multiple instances need shared session/confirmation state or sticky routing.
- The simulator uses in-process timers rather than a durable worker, so restarts can interrupt progression.
- Address geocoding, persistent agent memory, order-status push notifications, and production deployment are not implemented.
- The focused automated tests cover MCP registration/session auth, confirmation guards, prompt-injection sanitization, ETA and preview invalidation helpers, request parsing, and eval scoring. A full model-backed run of the sample intents is pending; see the README for setup and reporting steps.
