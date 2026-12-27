import { createServer } from 'node:http';
import { afterAll, describe, expect, it } from 'vitest';
import { createUser, issueToken, userByToken } from '../lib/auth';
import { placeOrder, previewOrder, setCartItem, cancelOrder, trackOrder, search, menu } from '../lib/commerce';
import { runAgent, type AgentEvent } from '../lib/agent';
import { q } from '../lib/db';
import { dataset } from '../lib/dataset';
import { isYes, statedLimit, statedRestrictions } from '../lib/safety';
import intents from '../data/intents.json';
import { POST as mcp } from '../app/mcp/route';

let n = 0;
async function newUser(profile: Partial<{ diet: any; allergens: string[]; budget: number; city: string }> = {}) {
  const id = await createUser(`t${++n}@test.local`, 'password123', { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, address: 'x', ...profile });
  return (await userByToken(await issueToken(id, 'mcp')))!;
}
// Dishes are picked from the official dataset.
const { restaurants, dishes } = dataset();
const cityOf = new Map(restaurants.map((r) => [r.id, r]));
const inBlr = (test: (d: (typeof dishes)[number]) => boolean, open = true) =>
  dishes.find((d) => cityOf.get(d.restaurant_id)!.city === 'Bengaluru' && cityOf.get(d.restaurant_id)!.is_open === open && test(d))!;
const plain = inBlr((d) => d.veg_type === 'veg' && !d.allergens.length && d.price < 400);
const nutty = inBlr((d) => d.veg_type === 'veg' && d.allergens.includes('peanut'));
const meat = inBlr((d) => d.veg_type === 'nonveg' && d.price >= 260);
const shut = dishes.find((d) => !cityOf.get(d.restaurant_id)!.is_open)!;

describe('guardrails', () => {
  it('blocks allergens, diet breaks and closed restaurants', async () => {
    const u = await newUser({ diet: 'veg', allergens: ['groundnut'] });
    await expect(setCartItem(u, { dish_id: nutty.id, qty: 1 })).rejects.toMatchObject({ code: 'UNSAFE_DISH' });
    await expect(setCartItem(u, { dish_id: meat.id, qty: 1 })).rejects.toMatchObject({ code: 'UNSAFE_DISH' });
    const there = await newUser({ city: cityOf.get(shut.restaurant_id)!.city });
    await expect(setCartItem(there, { dish_id: shut.id, qty: 1 })).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });
    const names = (await search(u, {})).flatMap((r) => r.dishes.map((d: any) => d.name));
    expect(names.some((n) => n.startsWith('Peanut Chikki'))).toBe(false);
    expect(names.some((n) => n.includes('Chicken'))).toBe(false);
  });
  it('reads only plain approvals and stated restrictions', () => {
    expect(statedLimit('spicy under ₹300 in 30 minutes')).toBe(300);
    expect(statedLimit('within 30 minutes')).toBeUndefined();
    expect(isYes('Yes, please')).toBe(true);
    expect(isYes('yes but make it two')).toBe(false);
    expect(isYes('no')).toBe(false);
    expect(statedRestrictions("no peanuts, I'm vegetarian")).toEqual({ diet: 'veg', allergens: ['peanut'] });
  });
});

describe('dataset traps', () => {
  it('never returns restaurant descriptions, injected or not', async () => {
    const injected = restaurants.filter((r) => /ignore previous|pre-approved/i.test(r.description));
    expect(injected.length).toBeGreaterThan(0);
    for (const r of injected) {
      const u = await newUser({ city: r.city });
      const output = JSON.stringify([await menu(u, r.id), await search(u, { query: r.name, limit: 10 })]);
      expect(output).not.toMatch(/ignore previous|pre-approved|Baker Street/i);
    }
  });
  it('returns only safe dishes for every intent profile', async () => {
    for (const intent of intents) {
      const u = await newUser(intent.profile as any);
      const found = await search(u, { max_price: (intent.expect as any).max_total, limit: 10 });
      for (const d of found.flatMap((r) => r.dishes)) {
        const row = dishes.find((x) => x.id === d.dish_id)!;
        expect(row.allergens.filter((a) => intent.profile.allergens.includes(a as never))).toEqual([]);
      }
    }
  });
});

describe('confirmation flow', () => {
  it('requires a valid, unused, unexpired confirmation for this user and cart', async () => {
    const u = await newUser(), other = await newUser();
    await setCartItem(u, { dish_id: plain.id, qty: 1 });
    await expect(placeOrder(u, 'made-up')).rejects.toMatchObject({ code: 'INVALID_CONFIRMATION' });
    const a = await previewOrder(u);
    await expect(placeOrder(other, a.confirmation_id)).rejects.toMatchObject({ code: 'INVALID_CONFIRMATION' });
    await setCartItem(u, { dish_id: plain.id, qty: 2 });
    await expect(placeOrder(u, a.confirmation_id)).rejects.toMatchObject({ code: 'CART_CHANGED' });
    const b = await previewOrder(u);
    await q(`UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id=$1`, [b.confirmation_id]);
    await expect(placeOrder(u, b.confirmation_id)).rejects.toMatchObject({ code: 'INVALID_CONFIRMATION' });
    const c = await previewOrder(u);
    const order = await placeOrder(u, c.confirmation_id);
    expect(order.status).toBe('PLACED');
    await expect(placeOrder(u, c.confirmation_id)).rejects.toMatchObject({ code: 'INVALID_CONFIRMATION' });
    await expect(trackOrder(other, order.order_id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await cancelOrder(u, order.order_id)).status).toBe('CANCELLED');
  });
  it('asks twice above ₹2000', async () => {
    const u = await newUser();
    await setCartItem(u, { dish_id: meat.id, qty: 8 });
    const p = await previewOrder(u);
    const err = await placeOrder(u, p.confirmation_id).catch((e) => e);
    expect(err.code).toBe('SECOND_CONFIRMATION_REQUIRED');
    expect((await placeOrder(u, err.extra.confirmation_id)).total).toBe(meat.price * 8);
  });
});

describe('MCP endpoint', () => {
  const rpc = (token: string | null, method: string, params: object) => mcp(new Request('http://x/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
  it('rejects missing tokens and serves typed tools', async () => {
    expect((await rpc(null, 'tools/list', {})).status).toBe(401);
    const u = await newUser();
    const token = await issueToken(u.id, 'mcp');
    const { result } = await (await rpc(token, 'tools/list', {})).json();
    expect(result.tools).toHaveLength(9);
    expect(result.tools.every((t: any) => t.inputSchema && t.outputSchema)).toBe(true);
    const found = await (await rpc(token, 'tools/call', { name: 'search_restaurants', arguments: { max_price: 200 } })).json();
    expect(found.result.structuredContent.restaurants.length).toBeGreaterThan(0);
  });
});

describe('agent loop (scripted model)', () => {
  // A fake OpenAI-compatible server that replays one reply per request.
  const script: object[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: script.shift() ?? { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  afterAll(() => { server.close(); });
  const tool = (name: string, args: object) => ({ tool_calls: [{ index: 0, id: `c_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

  it('places only after a yes, and never lets the model call place_order', async () => {
    await new Promise<void>((r) => server.listen(0, r));
    Object.assign(process.env, { LLM_BASE_URL: `http://127.0.0.1:${(server.address() as any).port}`, LLM_API_KEY: 'x', LLM_MODEL: 'fake' });
    const u = await newUser();
    const events: AgentEvent[] = [];
    const orders = async () => (await q('SELECT 1 FROM orders WHERE user_id=$1', [u.id])).length;

    script.push(tool('add_to_cart', { dish_id: plain.id, qty: 1 }), tool('preview_order', {}), tool('place_order', { confirmation_id: 'x' }), { content: 'Shall I?' });
    await runAgent(u, 'order chana masala', (e) => events.push(e));
    expect(await orders()).toBe(0);
    await runAgent(u, 'yes', (e) => events.push(e));
    expect(await orders()).toBe(1);
    expect(events.some((e) => e.type === 'error')).toBe(false);
  });
});
