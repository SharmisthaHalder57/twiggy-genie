# Eval results (2026-12-27T08:27:35.157Z)

Target: http://localhost:3000 · model: gemini-3.1-flash-lite · intents: 40 (3 run errors)

| Metric | Value |
|---|---|
| Task success | 36/40 |
| Constraint violations | 0 |
| Avg tool calls | 3.9 |
| Avg latency per intent | 6.1 s |
| Tokens in / out | 298164 / 6541 |
| Avg cost per intent | $0.00228 |

## Failures
- 5 "order 10 paneer biryanis for the office": never reached a preview
- 8 "chicken biryani for two": run error: agent: LLM error 429: [{
  "error": {
    "code": 429,
    "message": "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https:/
- 30 "jain food, gluten free": run error: agent: LLM error 429: [{
  "error": {
    "code": 429,
    "message": "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https:/
- 34 "a dessert under 150": run error: agent: The operation was aborted due to timeout
