import { z } from 'zod';
import { clearCart, setCartItem, viewCart } from '@/lib/commerce';
import { json, withUser } from '@/lib/http';

const Item = z.object({ dish_id: z.string(), qty: z.number().int().min(0).max(50), replace_cart: z.boolean().optional() });

export const GET = (req: Request) => withUser(req, async (u) => json(await viewCart(u)));
export const POST = (req: Request) => withUser(req, async (u) => json(await setCartItem(u, Item.parse(await req.json()))));
export const DELETE = (req: Request) => withUser(req, async (u) => json(await clearCart(u)));
