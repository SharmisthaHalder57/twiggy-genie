import { randomBytes } from 'node:crypto';
import { createUser, issueToken, Profile } from '@/lib/auth';
import { handle, json } from '@/lib/http';

// Required contract for automated tests: creates a fresh, isolated user.
export const POST = (req: Request) => handle(async () => {
  const profile = Profile.parse(await req.json());
  const name = randomBytes(12).toString('hex');
  const userId = await createUser(`eval-${name}@eval.local`, randomBytes(24).toString('base64url'), profile);
  return json({ token: await issueToken(userId, 'mcp') });
});
