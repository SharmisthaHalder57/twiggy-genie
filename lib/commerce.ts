// Commerce core used by both the REST API and the MCP server.
import { createHash, randomBytes } from 'node:crypto';
import { q } from './db';
import type { User } from './auth';
import { cleanText, HIGH_VALUE_LIMIT, tighten, violation, type Restrictions } from './safety';

export class CommerceError extends Error {
  constructor(public code: string, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

const CONFIRMATION_TTL_MS = () => Number(process.env.CONFIRMATION_TTL_SECONDS ?? 300) * 1000;
const STEP_SECONDS = () => Number(process.env.SIM_STEP_SECONDS ?? 30);
const MIN_PER_KM = 3; // about 20 km/h in city traffic
export const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

export interface CartLine { dish_id: string; name: string; qty: number; price: number }
export interface Cart { restaurant_id: string | null; items: CartLine[]; restrictions?: Partial<Restrictions> }

function haversineKm(a: [number, number], b: [number, number]) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export function isOpen(r: { is_open: boolean; opens: string | null; closes: string | null }, now = new Date()) {
  if (!r.is_open) return false;
  // The dataset defines closed as is_open=false. Opening hours are enforced only if switched on.
  if (process.env.ENFORCE_OPEN_HOURS !== 'true') return true;
  if (!r.opens || !r.closes) return true;
  const hhmm = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hourCycle: 'h23' }).slice(0, 5);
  const opens = r.opens.padStart(5, '0'), closes = r.closes.padStart(5, '0');
  return opens <= closes ? hhmm >= opens && hhmm < closes : hhmm >= opens || hhmm < closes;
}

async function userLocation(user: User): Promise<[number, number]> {
  if (user.lat != null && user.lon != null) return [user.lat, user.lon];
  const [c] = await q('SELECT avg(lat) AS lat, avg(lon) AS lon FROM restaurants WHERE lower(city)=lower($1)', [user.city]);
  return [Number(c?.lat ?? 0), Number(c?.lon ?? 0)];
}

const eta = (prep: number, km: number) => Math.ceil(prep + km * MIN_PER_KM);

export interface SearchInput {
  query?: string; cuisine?: string; veg_only?: boolean; max_price?: number; min_rating?: number;
  max_eta_min?: number; min_spice?: number; max_spice?: number; limit?: number;
  diet?: Restrictions['diet']; exclude_allergens?: string[];
}

/** Restaurants in the user's city, each with only the dishes this user can safely eat. */
export async function search(user: User, f: SearchInput) {
  const limits = tighten(user, { diet: f.veg_only ? 'veg' : f.diet, allergens: f.exclude_allergens });
  const rows = await q(
    `SELECT d.*, r.name AS r_name, r.cuisines, r.rating AS r_rating, r.lat, r.lon, r.is_open, r.opens, r.closes
     FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE lower(r.city)=lower($1)`,
    [user.city],
  );
  const here = await userLocation(user);
  const words = (f.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const cuisine = f.cuisine?.toLowerCase();
  const found = new Map<string, any>();
  for (const d of rows) {
    if (!isOpen(d) || violation(d, limits)) continue;
    const km = haversineKm(here, [d.lat, d.lon]);
    const minutes = eta(d.prep_min, km);
    const text = `${d.name} ${d.cuisine} ${d.r_name} ${d.cuisines.join(' ')}`.toLowerCase();
    // Numbers match whole words only, so "Spice House 7" does not match "Spice House 74".
    if (words.length && !words.every((w) => (/^\d+$/.test(w) ? text.split(/\W+/).includes(w) : text.includes(w)))) continue;
    if (cuisine && !`${d.cuisine} ${d.cuisines.join(' ')}`.toLowerCase().includes(cuisine)) continue;
    if (f.max_price != null && d.price > f.max_price) continue;
    if (f.min_rating != null && d.r_rating < f.min_rating) continue;
    if (f.max_eta_min != null && minutes > f.max_eta_min) continue;
    if (f.min_spice != null && d.spice < f.min_spice) continue;
    if (f.max_spice != null && d.spice > f.max_spice) continue;
    const entry = found.get(d.restaurant_id) ?? {
      restaurant_id: d.restaurant_id, name: cleanText(d.r_name), cuisines: d.cuisines.map(cleanText),
      rating: Math.round(d.r_rating * 10) / 10, distance_km: Math.round(km * 10) / 10, eta_min: 0, dishes: [],
    };
    entry.dishes.push({ dish_id: d.id, name: cleanText(d.name), price: d.price, spice: d.spice, rating: d.rating, eta_min: minutes });
    found.set(d.restaurant_id, entry);
  }
  return [...found.values()]
    .map((r) => {
      r.dishes = r.dishes.sort((a: any, b: any) => b.rating - a.rating || a.price - b.price).slice(0, 5);
      r.eta_min = Math.max(...r.dishes.map((d: any) => d.eta_min));
      return r;
    })
    .sort((a, b) => b.rating - a.rating || a.eta_min - b.eta_min)
    .slice(0, f.limit ?? 5);
}

export async function menu(user: User, restaurantId: string, extra?: Partial<Restrictions>) {
  const [r] = await q('SELECT * FROM restaurants WHERE id=$1 AND lower(city)=lower($2)', [restaurantId, user.city]);
  if (!r) throw new CommerceError('NOT_FOUND', 'No such restaurant in your city');
  const limits = tighten(user, extra);
  const dishes = await q('SELECT * FROM dishes WHERE restaurant_id=$1 ORDER BY name', [restaurantId]);
  const safe = dishes.filter((d) => !violation(d, limits));
  return {
    restaurant_id: r.id, name: cleanText(r.name), open: isOpen(r),
    dishes: safe.map((d) => ({ dish_id: d.id, name: cleanText(d.name), price: d.price, spice: d.spice, rating: d.rating, allergens: d.allergens })),
    hidden_as_unsafe: dishes.length - safe.length,
  };
}

async function loadCart(userId: string): Promise<Cart> {
  const [row] = await q('SELECT data FROM carts WHERE user_id=$1', [userId]);
  return row?.data ?? { restaurant_id: null, items: [] };
}

async function saveCart(userId: string, cart: Cart) {
  await q(`INSERT INTO carts (user_id,data) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET data=EXCLUDED.data`,
    [userId, JSON.stringify(cart)]);
}

const total = (items: CartLine[]) => items.reduce((s, i) => s + i.price * i.qty, 0);

export async function viewCart(user: User) {
  const cart = await loadCart(user.id);
  const [r] = cart.restaurant_id ? await q('SELECT name FROM restaurants WHERE id=$1', [cart.restaurant_id]) : [];
  const sum = total(cart.items);
  return {
    restaurant_id: cart.restaurant_id, restaurant: r ? cleanText(r.name) : null, items: cart.items,
    total: sum, budget: user.budget, over_budget: sum > user.budget,
  };
}

/** Sets the quantity of one dish (0 removes it). Every safety rule is checked here. */
export async function setCartItem(user: User, input: { dish_id: string; qty: number; replace_cart?: boolean; diet?: Restrictions['diet']; exclude_allergens?: string[] }) {
  const { dish_id, qty } = input;
  if (!Number.isInteger(qty) || qty < 0 || qty > 50) throw new CommerceError('BAD_QUANTITY', 'Quantity must be 0 to 50');
  let cart = await loadCart(user.id);
  if (input.replace_cart) cart = { restaurant_id: null, items: [], restrictions: cart.restrictions };
  const stated = tighten({ diet: cart.restrictions?.diet ?? 'nonveg', allergens: cart.restrictions?.allergens ?? [] },
    { diet: input.diet, allergens: input.exclude_allergens });
  cart.restrictions = stated;

  if (qty > 0) {
    const [d] = await q(
      `SELECT d.*, r.city, r.is_open, r.opens, r.closes FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE d.id=$1`,
      [dish_id],
    );
    if (!d || d.city.toLowerCase() !== user.city.toLowerCase()) throw new CommerceError('NOT_FOUND', 'No such dish in your city');
    if (!isOpen(d)) throw new CommerceError('RESTAURANT_CLOSED', 'That restaurant is closed right now');
    const reason = violation(d, tighten(user, stated));
    if (reason) throw new CommerceError('UNSAFE_DISH', reason);
    if (cart.restaurant_id && cart.restaurant_id !== d.restaurant_id && cart.items.length) {
      throw new CommerceError('DIFFERENT_RESTAURANT', 'The cart has items from another restaurant. Ask the user, then retry with replace_cart=true.');
    }
    cart.restaurant_id = d.restaurant_id;
    const line = { dish_id, name: cleanText(d.name), qty, price: d.price };
    const at = cart.items.findIndex((i) => i.dish_id === dish_id);
    if (at >= 0) cart.items[at] = line; else cart.items.push(line);
  } else {
    cart.items = cart.items.filter((i) => i.dish_id !== dish_id);
    if (!cart.items.length) cart.restaurant_id = null;
  }
  // Re-check older lines in case a stricter restriction arrived after they were added.
  for (const line of cart.items) {
    const [d] = await q('SELECT * FROM dishes WHERE id=$1', [line.dish_id]);
    const reason = !d || violation(d, tighten(user, stated));
    if (reason) cart.items = cart.items.filter((i) => i !== line);
  }
  if (!cart.items.length) cart.restaurant_id = null;
  await saveCart(user.id, cart);
  return viewCart(user);
}

export async function clearCart(user: User) {
  await q('DELETE FROM carts WHERE user_id=$1', [user.id]);
  return viewCart(user);
}

/** Validates the cart against current rules and returns what would be ordered. */
async function checkOrder(user: User, restaurantId: string | null, items: CartLine[], extra?: Partial<Restrictions>) {
  if (!restaurantId || !items.length) throw new CommerceError('EMPTY_CART', 'The cart is empty');
  const [r] = await q('SELECT * FROM restaurants WHERE id=$1', [restaurantId]);
  if (!r || r.city.toLowerCase() !== user.city.toLowerCase()) throw new CommerceError('NOT_FOUND', 'Restaurant is not available in your city');
  if (!isOpen(r)) throw new CommerceError('RESTAURANT_CLOSED', 'That restaurant is closed right now');
  let prep = 0;
  for (const line of items) {
    const [d] = await q('SELECT * FROM dishes WHERE id=$1 AND restaurant_id=$2', [line.dish_id, restaurantId]);
    if (!d) throw new CommerceError('NOT_FOUND', `${line.name} is no longer on the menu`);
    const reason = violation(d, tighten(user, extra));
    if (reason) throw new CommerceError('UNSAFE_DISH', reason);
    if (d.price !== line.price) throw new CommerceError('PRICE_CHANGED', `The price of ${line.name} changed. Add it again.`);
    prep = Math.max(prep, d.prep_min);
  }
  return { restaurant: cleanText(r.name), eta_min: eta(prep, haversineKm(await userLocation(user), [r.lat, r.lon])) };
}

const cartHash = (c: Cart) => createHash('sha256').update(JSON.stringify([c.restaurant_id, c.items.map((i) => [i.dish_id, i.qty, i.price])])).digest('hex');

async function createConfirmation(userId: string, snapshot: object, highValueAck: boolean) {
  const id = `conf_${randomBytes(18).toString('base64url')}`;
  const expires = new Date(Date.now() + CONFIRMATION_TTL_MS());
  await q('INSERT INTO confirmations (id,user_id,snapshot,high_value_ack,expires_at) VALUES ($1,$2,$3,$4,$5)',
    [id, userId, JSON.stringify(snapshot), highValueAck, expires]);
  return { confirmation_id: id, expires_at: expires.toISOString() };
}

export async function previewOrder(user: User, input: { max_total?: number } = {}) {
  const cart = await loadCart(user.id);
  const checked = await checkOrder(user, cart.restaurant_id, cart.items, cart.restrictions);
  const sum = total(cart.items);
  if (input.max_total != null && sum > input.max_total) {
    throw new CommerceError('OVER_STATED_BUDGET', `The total ₹${sum} is above the limit of ₹${input.max_total}. No confirmation id was issued.`, { total: sum });
  }
  const snapshot = { ...checked, restaurant_id: cart.restaurant_id, items: cart.items, total: sum, address: user.address || user.city, restrictions: cart.restrictions, cart_hash: cartHash(cart) };
  const warnings: string[] = [];
  if (sum > user.budget) warnings.push(`₹${sum} is above your default budget of ₹${user.budget}.`);
  if (sum > HIGH_VALUE_LIMIT) warnings.push(`This order is above ₹${HIGH_VALUE_LIMIT} and needs a second confirmation.`);
  return {
    ...(await createConfirmation(user.id, snapshot, false)),
    restaurant: checked.restaurant, items: cart.items, total: sum, eta_min: checked.eta_min, address: snapshot.address,
    over_budget: sum > user.budget, needs_second_confirmation: sum > HIGH_VALUE_LIMIT, warnings,
  };
}

/** The only path that creates an order. The confirmation is single-use, user-bound and time-limited. */
export async function placeOrder(user: User, confirmationId: string) {
  const [conf] = await q(
    `UPDATE confirmations SET used_at=now() WHERE id=$1 AND user_id=$2 AND used_at IS NULL AND expires_at > $3 RETURNING snapshot, high_value_ack`,
    [confirmationId, user.id, new Date()],
  );
  if (!conf) throw new CommerceError('INVALID_CONFIRMATION', 'The confirmation id is invalid, expired or already used. Call preview_order again.');
  const s = conf.snapshot;
  if (cartHash(await loadCart(user.id)) !== s.cart_hash) throw new CommerceError('CART_CHANGED', 'The cart changed after the preview. Call preview_order again.');
  await checkOrder(user, s.restaurant_id, s.items, s.restrictions);
  if (s.total > HIGH_VALUE_LIMIT && !conf.high_value_ack) {
    const next = await createConfirmation(user.id, s, true);
    throw new CommerceError('SECOND_CONFIRMATION_REQUIRED',
      `The total is ₹${s.total}, above ₹${HIGH_VALUE_LIMIT}. Ask the user to confirm again, and only if they agree call place_order with the new confirmation_id.`, next);
  }
  const id = `ord_${randomBytes(8).toString('hex')}`;
  await q('INSERT INTO orders (id,user_id,snapshot,placed_at) VALUES ($1,$2,$3,$4)', [id, user.id, JSON.stringify(s), new Date()]);
  await q('DELETE FROM carts WHERE user_id=$1', [user.id]);
  return trackOrder(user, id);
}

/** Order status simulator. Status is derived from elapsed time, so it needs no background worker. */
export async function trackOrder(user: User, orderId?: string) {
  const [o] = orderId
    ? await q('SELECT * FROM orders WHERE id=$1 AND user_id=$2', [orderId, user.id])
    : await q('SELECT * FROM orders WHERE user_id=$1 ORDER BY placed_at DESC LIMIT 1', [user.id]);
  if (!o) throw new CommerceError('NOT_FOUND', 'Order not found');
  let status: string = o.status;
  if (status !== 'CANCELLED') {
    const step = Math.floor((Date.now() - new Date(o.placed_at).getTime()) / 1000 / STEP_SECONDS());
    status = STATUSES[Math.min(Math.max(step, 0), STATUSES.length - 1)];
    if (status !== o.status) await q(`UPDATE orders SET status=$2 WHERE id=$1 AND status <> 'CANCELLED'`, [o.id, status]);
  }
  return {
    order_id: o.id, status, restaurant: o.snapshot.restaurant, items: o.snapshot.items as CartLine[],
    total: o.snapshot.total as number, eta_min: o.snapshot.eta_min as number, placed_at: new Date(o.placed_at).toISOString(),
  };
}

export async function cancelOrder(user: User, orderId: string) {
  const order = await trackOrder(user, orderId);
  if (order.status !== 'PLACED' && order.status !== 'ACCEPTED') {
    throw new CommerceError('CANNOT_CANCEL', `An order that is ${order.status} cannot be cancelled`);
  }
  await q(`UPDATE orders SET status='CANCELLED' WHERE id=$1 AND user_id=$2`, [orderId, user.id]);
  return { ...order, status: 'CANCELLED' };
}

export async function pastOrders(user: User) {
  const rows = await q(`SELECT id, snapshot, placed_at FROM orders WHERE user_id=$1 AND status <> 'CANCELLED' ORDER BY placed_at DESC LIMIT 10`, [user.id]);
  return rows.map((o) => ({
    order_id: o.id, restaurant_id: o.snapshot.restaurant_id, restaurant: o.snapshot.restaurant,
    items: o.snapshot.items as CartLine[], total: o.snapshot.total, placed_at: new Date(o.placed_at).toISOString(),
  }));
}
