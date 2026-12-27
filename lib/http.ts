import { z } from 'zod';
import { currentUser, type User } from './auth';
import { CommerceError } from './commerce';

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers });

export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof z.ZodError) return json({ error: 'BAD_REQUEST', message: e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }, 400);
    if (e instanceof SyntaxError) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON' }, 400);
    if (e instanceof CommerceError) return json({ error: e.code, message: e.message, ...e.extra }, e.code === 'NOT_FOUND' ? 404 : 409);
    console.error(e);
    return json({ error: 'INTERNAL', message: 'Something went wrong' }, 500);
  }
}

export const withUser = (req: Request, fn: (user: User) => Promise<Response>) =>
  handle(async () => {
    const user = await currentUser(req);
    return user ? fn(user) : json({ error: 'UNAUTHORIZED', message: 'Log in or send a bearer token' }, 401);
  });
