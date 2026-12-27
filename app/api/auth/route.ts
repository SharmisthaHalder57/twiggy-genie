import { z } from 'zod';
import { checkPassword, cookieToken, createUser, issueToken, Profile, revokeToken, updateProfile } from '@/lib/auth';
import { handle, json, withUser } from '@/lib/http';

const Credentials = z.object({ email: z.string().email().max(200), password: z.string().min(8).max(72) });
const cookie = (value: string, age: number) =>
  `session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
const login = async (userId: string) => json({ ok: true }, 200, { 'Set-Cookie': cookie(await issueToken(userId, 'session'), 30 * 86400) });

export const GET = (req: Request) => withUser(req, async (user) => json({ user }));

export const POST = (req: Request) => handle(async () => {
  const body = await req.json();
  if (body.action === 'logout') {
    const token = cookieToken(req);
    if (token) await revokeToken(token);
    return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
  }
  const { email, password } = Credentials.parse(body);
  if (body.action === 'signup') return login(await createUser(email, password, Profile.parse(body.profile)));
  const userId = await checkPassword(email, password);
  return userId ? login(userId) : json({ message: 'Wrong email or password' }, 401);
});

export const PUT = (req: Request) => withUser(req, async (user) => {
  await updateProfile(user.id, Profile.parse(await req.json()));
  return json({ ok: true });
});
