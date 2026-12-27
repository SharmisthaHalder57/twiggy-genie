import { previewOrder } from '@/lib/commerce';
import { json, withUser } from '@/lib/http';

export const POST = (req: Request) => withUser(req, async (u) => json(await previewOrder(u)));
