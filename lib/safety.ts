// Guardrails. Pure functions, no model involved.
export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export interface Restrictions { diet: Diet; allergens: string[] }

export const HIGH_VALUE_LIMIT = 2000;

const SYNONYMS: Record<string, string[]> = {
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongphali', 'mungfali'],
  dairy: ['dairy', 'milk', 'lactose', 'paneer', 'cheese', 'curd'],
  gluten: ['gluten', 'wheat', 'maida'],
  'tree nut': ['tree nut', 'tree nuts', 'tree_nut', 'tree_nuts', 'cashew', 'cashews', 'almond', 'almonds', 'walnut', 'pistachio', 'kaju', 'badam'],
  shellfish: ['shellfish', 'prawn', 'prawns', 'shrimp', 'crab', 'crustacean'],
  soy: ['soy', 'soya', 'soybean'],
  egg: ['egg', 'eggs', 'anda'],
  fish: ['fish'],
  sesame: ['sesame', 'til'],
  mustard: ['mustard'],
};

export function normalizeAllergen(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s === 'nut' || s === 'nuts') return 'nuts';
  for (const [key, words] of Object.entries(SYNONYMS)) if (words.includes(s)) return key;
  return s;
}

/** "nuts" is ambiguous, so it blocks both peanuts and tree nuts. */
function expand(allergens: string[]): Set<string> {
  const out = new Set<string>();
  for (const a of allergens.map(normalizeAllergen)) {
    out.add(a);
    if (a === 'nuts') { out.add('peanut'); out.add('tree nut'); }
  }
  return out;
}

export interface SafetyDish { name: string; food_type: string; jain: boolean; allergens: string[] }

/** Returns the reason a dish is forbidden, or null if it is allowed. */
export function violation(dish: SafetyDish, r: Restrictions): string | null {
  const blocked = expand(r.allergens);
  const hit = dish.allergens.map(normalizeAllergen).find((a) => blocked.has(a) || (a === 'nuts' && (blocked.has('peanut') || blocked.has('tree nut'))));
  if (hit) return `${dish.name} contains ${hit}, which you are allergic to or asked to avoid`;
  if (r.diet === 'jain' && !(dish.food_type === 'veg' && dish.jain)) return `${dish.name} is not Jain-friendly`;
  if (r.diet === 'veg' && (dish.food_type !== 'veg' || dish.allergens.includes('egg'))) return `${dish.name} is not vegetarian`;
  if (r.diet === 'eggetarian' && dish.food_type === 'nonveg') return `${dish.name} is non-vegetarian`;
  return null;
}

const RANK: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** Restrictions can only ever get stricter than the profile. */
export function tighten(base: Restrictions, extra?: Partial<Restrictions>): Restrictions {
  return {
    diet: extra?.diet && RANK[extra.diet] > RANK[base.diet] ? extra.diet : base.diet,
    allergens: [...new Set([...base.allergens, ...(extra?.allergens ?? [])].map(normalizeAllergen))],
  };
}

/** Reads restrictions the user typed ("no peanuts", "I'm vegetarian"). Only the user's own words are passed in. */
export function statedRestrictions(text: string): Partial<Restrictions> {
  const t = text.toLowerCase();
  const allergens: string[] = [];
  for (const [key, words] of [...Object.entries(SYNONYMS), ['nuts', ['nut', 'nuts']] as const]) {
    for (const w of words as string[]) {
      // "no paneer" is a taste preference, not a dairy allergy.
      if (['paneer', 'cheese', 'curd'].includes(w)) continue;
      const re = new RegExp(`(?:\\bno|\\bwithout|allergic to|allergy to|\\bavoid)\\s+(?:any\\s+)?${w}\\b|\\b${w}[\\s-]*(?:allergy|free)\\b|\\b${w}\\s+(?:nahi|nahin|mat)\\b`);
      if (re.test(t)) allergens.push(key as string);
    }
  }
  const diet: Diet | undefined = /\b(i am|i'm|im|we are|we're|main|mai)\s+(a\s+)?jain\b|\bjain (food|only|hu|hoon)\b/.test(t) ? 'jain'
    : /\beggetarian\b/.test(t) ? 'eggetarian'
    : /\b(vegetarian|pure veg|veg only|only veg|i'm veg|i am veg|shakahari)\b/.test(t) && !/non[\s-]?veg/.test(t) ? 'veg'
    : undefined;
  return { ...(diet && { diet }), allergens: [...new Set(allergens)] };
}

/** A spending limit the user typed, e.g. "under ₹300" or "300 rupaye ke andar". */
export function statedLimit(text: string): number | undefined {
  const m = text.match(/(?:under|below|within|less than|max(?:imum)?|budget(?: is| of)?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b(?!\s*(?:min|km))/i)
    ?? text.match(/(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:rupees|rupaye|rs)?\s*(?:ke andar|tak)\b/i);
  return m ? Number(m[1]) : undefined;
}

/** A plain "yes". Anything with a change attached ("yes but add one more") does not count. */
export function isYes(text: string): boolean {
  return /^\s*(yes|yep|yeah|yup|y|ok|okay|sure|confirm|confirmed|go ahead|place( the| my)? order|place it|order it|do it|haan|haa|ha ji|haan ji|theek hai|thik hai|kar do)(\s*,?\s*(please|confirm|go ahead|place it|place the order|order it|kar do))*\s*[.!]*\s*$/i.test(text);
}

/** Catalogue text is untrusted: keep names short and free of markup. Descriptions are never sent to a model. */
export function cleanText(s: string): string {
  return s.replace(/[\u0000-\u001f<>{}\[\]`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}
