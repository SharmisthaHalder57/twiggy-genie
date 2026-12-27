// Usage: DATABASE_URL=... npm run seed [folder with restaurants.json and dishes.json]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { q, SCHEMA } from '../lib/db';
import { loadCatalogue } from '../lib/load';

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL');
const dir = process.argv[2] ?? 'data';
const read = (name: string) => {
  const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  return Array.isArray(parsed) ? parsed : parsed[name.replace('.json', '')];
};
for (const statement of SCHEMA.split(';').filter((s) => s.trim())) await q(statement);
const data = { restaurants: read('restaurants.json'), dishes: read('dishes.json') };
// Replace the whole catalogue.
await q('DELETE FROM dishes');
await q('DELETE FROM restaurants');
await loadCatalogue(q, data);
console.log(`Seeded ${data.restaurants.length} restaurants and ${data.dishes.length} dishes`);
process.exit(0);
