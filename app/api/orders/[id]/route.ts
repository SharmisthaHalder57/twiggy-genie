import { cancelOrder, trackOrder } from '@/lib/commerce';
import { json, withUser } from '@/lib/http';

type Ctx = { params: Promise<{ id: string }> };

export const GET = (req: Request, ctx: Ctx) => withUser(req, async (u) => json(await trackOrder(u, (await ctx.params).id)));
export const DELETE = (req: Request, ctx: Ctx) => withUser(req, async (u) => json(await cancelOrder(u, (await ctx.params).id)));
