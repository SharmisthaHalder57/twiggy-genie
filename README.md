# Twiggy Genie

Food ordering from any MCP client, or from the Genie web chat. One Next.js app holds the commerce API, the MCP server and the web agent.

**Live app:** https://twiggy-genie-psi-plum.vercel.app

**MCP endpoint:** https://twiggy-genie-psi-plum.vercel.app/mcp

**Test token:** send a POST request to https://twiggy-genie-psi-plum.vercel.app/api/eval/token with `{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}`

## Run locally

```bash
npm install
cp .env.example .env.local   # add your LLM key and model
npm run dev                  # http://localhost:3000
```

With no `DATABASE_URL`, an in-memory Postgres (PGlite) starts with the official dataset from `data/`. It resets on restart.

With `DATABASE_URL` set, the first request creates the tables and seeds an empty database. To reload the catalogue: `DATABASE_URL=postgres://... npm run seed`.

## Get a test token

```bash
curl -X POST $BASE_URL/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Or log in to the web app and press **Create MCP token**.

## Connect an MCP client

Endpoint: `POST $BASE_URL/mcp` (Streamable HTTP, `Authorization: Bearer <token>`).

- **MCP Inspector:** `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter the URL and header.
- **Cursor:** `{"mcpServers":{"twiggy":{"url":"https://YOUR-APP/mcp","headers":{"Authorization":"Bearer TOKEN"}}}}`
- **Claude Desktop** (through the `mcp-remote` bridge):
  `{"mcpServers":{"twiggy":{"command":"npx","args":["-y","mcp-remote","https://YOUR-APP/mcp","--header","Authorization: Bearer TOKEN"]}}}`

## Tests and evals

```bash
npm test                                      # guardrails, confirmation flow, MCP, agent loop
BASE_URL=http://localhost:3000 npm run eval   # writes EVAL_RESULTS.md
```



The script runs the 40 intents in `data/intents.json` and checks results against the dataset files. Where no dish can meet a budget (intent 34), saying so counts as success. Its simulated user asks Genie once to "pick the best option" if no preview appears, then answers "yes".

## Known limits

- An external MCP client controls its own chat, so the server cannot prove a human said yes. It enforces a single-use, expiring confirmation id, and a second one above ₹2,000.
- Stated restrictions ("no peanuts") are read by pattern matching in Genie. Profile allergens are always enforced.
- `/api/eval/token` is public because the test contract requires it, and it has no rate limit.
- A restaurant is closed when `is_open` is false, as the dataset README defines it. Set `ENFORCE_OPEN_HOURS=true` to also apply `open_hours`.
- Without saved coordinates, delivery distance is measured from the centre of the city's restaurants.
- Group orders are not built.


## Latest eval run

Run on 27 December 2026 against a local server, model `gemini-3.1-flash-lite`, 15 s between messages.

| Metric | Value |
|---|---|
| Task success | 39/40 |
| Constraint violations | 0 |
| Avg tool calls | 3.7 |
| Avg latency per intent | 6.0 s |
| Tokens in / out | 302699 / 6715 |
| Avg cost per intent (at paid-tier prices) | $0.00214 |

**Remaining failure:** intent 23 ("jain food, gluten free", Pune) never reached a cart preview, although suitable dishes exist.

**Changed after the first run (36/40):** three failures were rate limits or a timeout. The fourth, intent 5, asks for paneer biryani in Pune, where the dataset has none. Genie correctly said so, so the grader now accepts that answer. That intent therefore does not test the ₹2,000 rule; the unit tests do.