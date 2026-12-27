import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { q } from './db';
import { CommerceError } from './commerce';
import { normalizeAllergen, type Diet } from './safety';

export interface User {
  id: string; email: string; address: string; city: string; lat: number | null; lon: number | null;
  diet: Diet; allergens: string[]; budget: number;
}

export const Profile = z.object({
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']),
  allergens: z.array(z.string().max(30)).max(20).default([]),
  city: z.string().min(1).max(50),
  budget: z.number().int().positive().max(100000),
  address: z.string().max(300).default(''),
  lat: z.number().min(-90).max(90).nullish(),
  lon: z.number().min(-180).max(180).nullish(),
});

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const FIELDS = 'u.id, u.email, u.address, u.city, u.lat, u.lon, u.diet, u.allergens, u.budget';

export async function createUser(email: string, password: string, profile: z.infer<typeof Profile>): Promise<string> {
  const id = randomBytes(12).toString('hex');
  const rows = await q(
    `INSERT INTO users (id,email,password_hash,address,city,lat,lon,diet,allergens,budget)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (email) DO NOTHING RETURNING id`,
    [id, email.toLowerCase(), await bcrypt.hash(password, 10), profile.address, profile.city, profile.lat ?? null,
      profile.lon ?? null, profile.diet, profile.allergens.map(normalizeAllergen), profile.budget],
  );
  if (!rows.length) throw new CommerceError('EMAIL_TAKEN', 'That email is already registered');
  return id;
}

export async function updateProfile(userId: string, p: z.infer<typeof Profile>) {
  await q(
    `UPDATE users SET address=$2, city=$3, lat=$4, lon=$5, diet=$6, allergens=$7, budget=$8 WHERE id=$1`,
    [userId, p.address, p.city, p.lat ?? null, p.lon ?? null, p.diet, p.allergens.map(normalizeAllergen), p.budget],
  );
}

export async function checkPassword(email: string, password: string): Promise<string | null> {
  const [row] = await q('SELECT id, password_hash FROM users WHERE email=$1', [email.toLowerCase()]);
  return row && (await bcrypt.compare(password, row.password_hash)) ? row.id : null;
}

/** Only the SHA-256 of a token is stored. */
export async function issueToken(userId: string, kind: 'session' | 'mcp'): Promise<string> {
  const token = `tg_${randomBytes(32).toString('base64url')}`;
  await q(`INSERT INTO tokens (hash,user_id,kind,expires_at) VALUES ($1,$2,$3, now() + interval '30 days')`,
    [hash(token), userId, kind]);
  return token;
}

export async function revokeToken(token: string) {
  await q('DELETE FROM tokens WHERE hash=$1', [hash(token)]);
}

export async function userByToken(token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const [user] = await q<User>(
    `SELECT ${FIELDS} FROM tokens t JOIN users u ON u.id=t.user_id WHERE t.hash=$1 AND t.expires_at > now()`,
    [hash(token)],
  );
  return user ?? null;
}

export const bearer = (req: Request) => req.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
export const cookieToken = (req: Request) => req.headers.get('cookie')?.match(/(?:^|;\s*)session=([^;]+)/)?.[1];

export function currentUser(req: Request): Promise<User | null> {
  return userByToken(bearer(req) ?? cookieToken(req));
}
