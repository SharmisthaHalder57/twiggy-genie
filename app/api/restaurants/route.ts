import { search } from '@/lib/commerce';
import { json, withUser } from '@/lib/http';

// GET /api/restaurants?cuisine=chinese&veg_only=true&max_price=300&min_rating=4&max_eta_min=30
export const GET = (req: Request) => withUser(req, async (u) => {
  const p = new URL(req.url).searchParams;
  const num = (k: string) => (p.get(k) && !Number.isNaN(Number(p.get(k))) ? Number(p.get(k)) : undefined);
  return json({ restaurants: await search(u, {
    query: p.get('query') ?? undefined, cuisine: p.get('cuisine') ?? undefined, veg_only: p.get('veg_only') === 'true',
    max_price: num('max_price'), min_rating: num('min_rating'), max_eta_min: num('max_eta_min'),
  }) });
});
