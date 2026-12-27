// Maps dataset records to our schema. Field names are matched loosely; if your dataset
// uses a different name, add it to the alias list here. Unknown safety data fails loudly.
import type { Query } from './db';
import { normalizeAllergen } from './safety';

type Raw = Record<string, any>;

function pick(row: Raw, ...names: string[]): any {
  for (const n of names) if (row[n] !== undefined && row[n] !== null && row[n] !== '') return row[n];
  return undefined;
}
function need(row: Raw, label: string, ...names: string[]): any {
  const v = pick(row, ...names);
  if (v === undefined) throw new Error(`Missing ${label} in record ${JSON.stringify(row).slice(0, 200)}`);
  return v;
}
const bool = (v: unknown) => v === true || v === 1 || /^(true|yes|1|y)$/i.test(String(v));
const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[;,|]/).map((s) => s.trim()).filter(Boolean);

function foodType(d: Raw): 'veg' | 'egg' | 'nonveg' {
  const declared = String(pick(d, 'food_type', 'diet', 'type', 'veg_type', 'category') ?? '').toLowerCase();
  if (/egg/.test(declared)) return 'egg';
  if (/non/.test(declared)) return 'nonveg';
  if (/^(veg|vegetarian|jain|vegan)$/.test(declared)) return 'veg';
  const flag = pick(d, 'is_veg', 'veg', 'isVeg', 'vegetarian');
  if (flag === undefined) throw new Error(`Missing veg flag for dish ${d.name}`);
  const name = String(d.name).toLowerCase();
  const meat = /chicken|mutton|lamb|fish|prawn|crab|keema|meat|pork|beef/.test(name);
  if (bool(flag)) return 'veg';
  return !meat && /\begg|omelette|anda\b/.test(name) ? 'egg' : 'nonveg';
}

function spice(v: unknown): number {
  if (!Number.isNaN(Number(v))) return Number(v);
  const s = String(v).toLowerCase();
  if (/extra|very|hot/.test(s)) return 3;
  if (/spicy|high/.test(s)) return 2;
  if (/medium|mild/.test(s)) return 1;
  return 0;
}

export async function loadCatalogue(q: Query, data: { restaurants: Raw[]; dishes: Raw[] }) {
  const restaurants = data.restaurants.map((r) => {
    const loc = (typeof r.location === 'object' && r.location) || {};
    const open = pick(r, 'is_open', 'isOpen', 'open');
    const [from, to] = String(r.open_hours ?? '').split('-');
    return {
      id: String(need(r, 'restaurant id', 'id', 'restaurant_id')),
      name: String(need(r, 'restaurant name', 'name')),
      city: String(pick(r, 'city') ?? need(loc, 'city', 'city')),
      cuisines: list(pick(r, 'cuisines', 'cuisine')),
      rating: Number(pick(r, 'rating') ?? 0),
      lat: Number(pick(r, 'lat', 'latitude') ?? need(loc, 'latitude', 'lat', 'latitude')),
      lon: Number(pick(r, 'lon', 'lng', 'longitude') ?? need(loc, 'longitude', 'lon', 'lng', 'longitude')),
      is_open: open === undefined ? !/closed/i.test(String(r.status ?? '')) : bool(open),
      opens: from && to ? from.trim() : null,
      closes: from && to ? to.trim() : null,
      description: String(pick(r, 'description') ?? ''),
    };
  });
  const prepByRestaurant = new Map(data.restaurants.map((r) => [
    String(pick(r, 'id', 'restaurant_id')), pick(r, 'prep_time_min', 'prep_time', 'prep_minutes'),
  ]));
  const dishes = data.dishes.map((d) => {
    const rid = String(need(d, 'dish restaurant_id', 'restaurant_id', 'restaurantId'));
    const allergens = d.allergens ?? d.allergen;
    if (allergens === undefined) throw new Error(`Missing allergens for dish ${d.name}`);
    const type = foodType(d);
    return {
      id: String(need(d, 'dish id', 'id', 'dish_id')),
      restaurant_id: rid,
      name: String(need(d, 'dish name', 'name')),
      cuisine: String(pick(d, 'cuisine') ?? ''),
      food_type: type,
      jain: type === 'veg' && bool(pick(d, 'jain', 'jain_friendly', 'is_jain', 'jainFriendly') ?? false),
      spice: spice(pick(d, 'spice', 'spice_level', 'spiceLevel') ?? 0),
      allergens: list(allergens).map(normalizeAllergen).filter((a) => a && a !== 'none'),
      price: Math.round(Number(need(d, 'price', 'price', 'price_inr'))),
      prep_min: Math.round(Number(pick(d, 'prep_min', 'prep_time_min', 'prep_time', 'prep_minutes') ?? prepByRestaurant.get(rid) ?? 20)),
      rating: Number(pick(d, 'rating') ?? 0),
    };
  });
  await insert(q, 'restaurants', restaurants);
  await insert(q, 'dishes', dishes);
}

async function insert(q: Query, table: string, rows: Raw[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  for (let i = 0; i < rows.length; i += 200) {
    const params: unknown[] = [];
    const values = rows.slice(i, i + 200)
      .map((row) => `(${cols.map((c) => `$${params.push(row[c])}`).join(',')})`)
      .join(',');
    const update = cols.filter((c) => c !== 'id').map((c) => `${c}=EXCLUDED.${c}`).join(',');
    await q(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values} ON CONFLICT (id) DO UPDATE SET ${update}`, params);
  }
}
