import { z } from 'zod';
import { resetChat, runAgent } from '@/lib/agent';
import { json, withUser } from '@/lib/http';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Server-sent events: text deltas, tool calls, tool results.
export const POST = (req: Request) => withUser(req, async (user) => {
  const { message } = z.object({ message: z.string().min(1).max(1000) }).parse(await req.json());
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      try {
        await runAgent(user, message, send);
      } catch (e) {
        console.error(e);
        send({ type: 'error', message: e instanceof Error ? e.message.slice(0, 200) : 'Agent failed' });
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
});

export const DELETE = (req: Request) => withUser(req, async (user) => {
  await resetChat(user.id);
  return json({ ok: true });
});
