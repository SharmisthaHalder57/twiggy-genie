import { trackOrder } from '@/lib/commerce';
import { withUser } from '@/lib/http';

export const maxDuration = 60;

// Live tracking over SSE. The stream ends before the function limit; EventSource reconnects.
export const GET = (req: Request, ctx: { params: Promise<{ id: string }> }) => withUser(req, async (user) => {
  const { id } = await ctx.params;
  let order = await trackOrder(user, id); // 404s before streaming starts
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const started = Date.now();
      let last = '';
      while (!req.signal.aborted && Date.now() - started < 50_000) {
        if (order.status !== last) {
          last = order.status;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(order)}\n\n`));
        }
        if (last === 'DELIVERED' || last === 'CANCELLED') break;
        await new Promise((r) => setTimeout(r, 3000));
        order = await trackOrder(user, id);
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
});
