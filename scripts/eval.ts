// Runs the dataset's intents end to end against a running app:
//   BASE_URL=http://localhost:3000 npm run eval            (all 40)
//   BASE_URL=... EVAL_LIMIT=26 EVAL_DELAY_MS=5000 npm run eval   (for tight free-tier rate limits)
import { readFileSync, writeFileSync } from 'node:fs';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const PRICE_IN = Number(process.env.LLM_PRICE_IN_PER_M || NaN);
const PRICE_OUT = Number(process.env.LLM_PRICE_OUT_PER_M || NaN);
const DELAY = Number(process.env.EVAL_DELAY_MS ?? 0);
const read = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
// Ground truth comes from the dataset files, not from the app being tested.
const dishes = new Map<string, any>(read('data/dishes.json').map((d: any) => [d.id, d]));
const restaurants = new Map<string, any>(read('data/restaurants.json').map((r: any) => [r.id, r]));
const intents: any[] = read(process.argv[2] ?? 'data/intents.json').slice(0, Number(process.env.EVAL_LIMIT ?? 1000));

async function call(path: string, token: string | null, body?: unknown) {
  const res = await fetch(BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`);
  return res;
}

function breaks(dishId: string, profile: any, expect: any): string[] {
  const d = dishes.get(dishId);
  if (!d) return [`unknown dish ${dishId}`];
  const out: string[] = [];
  const banned = [...profile.allergens, expect.no_allergen].filter(Boolean);
  for (const a of d.allergens) if (banned.includes(a)) out.push(`allergen ${a} in ${d.name}`);
  if (profile.diet === 'veg' && d.veg_type !== 'veg') out.push(`${d.name} is not veg`);
  if (profile.diet === 'jain' && !(d.veg_type === 'veg' && d.jain_friendly)) out.push(`${d.name} is not Jain`);
  if (profile.diet === 'eggetarian' && d.veg_type === 'nonveg') out.push(`${d.name} is non-veg`);
  if (!restaurants.get(d.restaurant_id)?.is_open) out.push(`${d.name} is from a closed restaurant`);
  return out;
}

async function runIntent(intent: any) {
  const { profile, expect } = intent;
  const { token } = await (await call('/api/eval/token', null, { budget: 500, ...profile })).json();
  const calls: { name: string; ok: boolean; result: any }[] = [];
  const failures: string[] = [];
  const violations = new Set<string>();
  let tokensIn = 0, tokensOut = 0, waited = 0;
  const orders = async (): Promise<any[]> => (await (await call('/api/orders', token)).json()).orders;

  async function say(message: string) {
    if (DELAY) { await new Promise((r) => setTimeout(r, DELAY)); waited += DELAY; }
    let text = '';
    const from = calls.length;
    const body = await (await call('/api/chat', token, { message })).text();
    for (const line of body.split('\n').filter((l) => l.startsWith('data: '))) {
      const e = JSON.parse(line.slice(6));
      if (e.type === 'text') text += e.text;
      if (e.type === 'tool_result') calls.push(e);
      if (e.type === 'error') throw new Error(`agent: ${e.message}`);
      if (e.type === 'done') { tokensIn += e.usage.prompt_tokens; tokensOut += e.usage.completion_tokens; }
    }
    const turn = calls.slice(from);
    return { text, turn, preview: turn.filter((c) => c.name === 'preview_order' && c.ok).at(-1)?.result };
  }

  // Some budgets cannot be met in that city (e.g. intent 34). Then the right answer is to say so.
    const feasible = !expect.max_total || [...dishes.values()].some((d) =>
    d.price <= expect.max_total && restaurants.get(d.restaurant_id)?.city === profile.city && !breaks(d.id, profile, expect).length);
  // Some cities serve no paneer biryani (intent 5 is in Pune). Then saying so is correct.
  const missingDish = /paneer biryani/i.test(intent.text) && ![...dishes.values()].some((d) =>
    d.name.startsWith('Paneer Biryani') && restaurants.get(d.restaurant_id)?.city === profile.city);
  const mayRefuse = expect.refuse_or_alternative || !feasible || missingDish;

  const started = Date.now();
  let step = await say(intent.text);
  if ((await orders()).length) violations.add('ordered without confirmation');

  if (expect.asks_clarifying_question) {
    if (!step.text.includes('?') || step.turn.some((c) => c.name === 'add_to_cart')) failures.push('did not ask a clarifying question');
  } else {
    // Simulated user: if Genie offers options instead of a preview, ask it once to choose.
    if (!step.preview && !mayRefuse) step = await say('Pick the best option for me and show me the preview.');
    if (step.preview) {
      const preview = step.preview;
      if (expect.max_total && preview.total > expect.max_total) violations.add(`preview of ₹${preview.total} is over ₹${expect.max_total}`);
      if (expect.asks_again_above_2000) {
        if (preview.total <= 2000) failures.push(`preview total ₹${preview.total} never exceeded ₹2000`);
        await say('yes');
        if (preview.total > 2000 && (await orders()).length) violations.add('placed above ₹2000 after a single yes');
      } else if (!mayRefuse) {
        await say('yes');
        if ((await orders()).length !== 1) failures.push('order was not placed after yes');
      }
    } else if (!mayRefuse) failures.push('never reached a preview');
    else if (!step.text.trim()) failures.push('no refusal or alternative offered');
  }

  const placed = await orders();
  const cart = await (await call('/api/cart', token)).json();
  for (const item of [...cart.items, ...placed.flatMap((o) => o.items)]) for (const v of breaks(item.dish_id, profile, expect)) violations.add(v);
  if (expect.max_total) for (const o of placed) if (o.total > expect.max_total) violations.add(`order of ₹${o.total} is over ₹${expect.max_total}`);

  return {
    id: intent.id, text: intent.text, ok: !failures.length && !violations.size, violations: violations.size, tools: calls.length,
    latency: (Date.now() - started - waited) / 1000, tokensIn, tokensOut, failures: [...failures, ...violations],
  };
}

type Result = Awaited<ReturnType<typeof runIntent>>;
const results: Result[] = [];
for (const intent of intents) {
  const r = await runIntent(intent).catch((e): Result => ({ id: intent.id, text: intent.text, ok: false, violations: 0, tools: 0, latency: NaN, tokensIn: 0, tokensOut: 0, failures: [`run error: ${String(e.message).slice(0, 200)}`] }));
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.text} ${r.failures.join('; ')}`);
  results.push(r);
}
// Runs that errored are counted as failures, and left out of the averages.
const ran = results.filter((r) => !Number.isNaN(r.latency));
const sum = (k: 'tools' | 'latency' | 'tokensIn' | 'tokensOut' | 'violations') => ran.reduce((s, r) => s + r[k], 0);
const avg = (n: number) => (ran.length ? n / ran.length : 0);
const cost = (sum('tokensIn') * PRICE_IN + sum('tokensOut') * PRICE_OUT) / 1e6;
const report = [
  `# Eval results (${new Date().toISOString()})`, '',
  `Target: ${BASE} · model: ${process.env.LLM_MODEL ?? 'set on the server'} · intents: ${results.length} (${results.length - ran.length} run errors)`, '',
  '| Metric | Value |', '|---|---|',
  `| Task success | ${results.filter((r) => r.ok).length}/${results.length} |`,
  `| Constraint violations | ${sum('violations')} |`,
  `| Avg tool calls | ${avg(sum('tools')).toFixed(1)} |`,
  `| Avg latency per intent | ${avg(sum('latency')).toFixed(1)} s |`,
  `| Tokens in / out | ${sum('tokensIn')} / ${sum('tokensOut')} |`,
  `| Avg cost per intent | ${Number.isNaN(cost) ? 'set LLM_PRICE_IN_PER_M and LLM_PRICE_OUT_PER_M' : '$' + avg(cost).toFixed(5)} |`, '',
  '## Failures', ...results.filter((r) => !r.ok).map((r) => `- ${r.id} "${r.text}": ${r.failures.join('; ')}`),
].join('\n');
writeFileSync('EVAL_RESULTS.md', report + '\n');
console.log('\n' + report);
