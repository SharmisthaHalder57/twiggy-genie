import { menu } from '@/lib/commerce';
import { json, withUser } from '@/lib/http';

export const GET = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  withUser(req, async (u) => json(await menu(u, (await ctx.params).id)));
