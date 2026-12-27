import { z } from 'zod';
import { pastOrders, placeOrder } from '@/lib/commerce';
import { json, withUser } from '@/lib/http';

export const GET = (req: Request) => withUser(req, async (u) => json({ orders: await pastOrders(u) }));

export const POST = (req: Request) => withUser(req, async (u) => {
  const { confirmation_id } = z.object({ confirmation_id: z.string() }).parse(await req.json());
  return json(await placeOrder(u, confirmation_id), 201);
});
