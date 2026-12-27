# Architecture

```
Claude / Cursor / Inspector ──HTTP──► /mcp ─┐
                                            ├─► lib/mcp.ts (9 tools) ─► lib/commerce.ts ─► Postgres
Browser ─SSE─► /api/chat ─► lib/agent.ts ───┘        (in-memory MCP transport)    ▲
Browser / tests ──────────► /api/* REST ──────────────────────────────────────────┘
```

## Why the confirmation id lives in code
A prompt can be ignored or overridden; a database row cannot. `preview_order` stores a snapshot bound to the user with a 5-minute expiry. `place_order` consumes it in one atomic `UPDATE`, checks the cart is unchanged, and re-checks safety. In Genie the model never even receives `place_order`: the app calls it when the message right after a preview is a plain "yes".

## Ask or act
The model is told to ask one question only when a request is too vague to search (no dish, cuisine, taste or constraint), and otherwise to act and state its assumption. Acting is cheap because nothing is ordered without a yes. This is a prompt rule, so the evals measure it.

## Guardrails (`lib/safety.ts`)
- Allergen and diet checks run in search, menu, add, preview and place.
- Restrictions only tighten; a tool argument can never loosen the profile.
- Restaurant descriptions are never returned by any tool. Names are trimmed and stripped of markup.
- Above ₹2,000 a second confirmation is required.
- A limit the user types ("under ₹300") is read by Genie and forced into `preview_order(max_total)`; it lasts until a new chat or a new limit. MCP clients pass `max_total` themselves. The default budget only warns.

## Other choices
- **Simulator:** status is computed from elapsed time (`SIM_STEP_SECONDS`), so no worker is needed on serverless.
- **ETA:** slowest dish prep time + straight-line distance × 3 min/km.
- **Extra tool:** `get_past_orders` powers "my usual".
