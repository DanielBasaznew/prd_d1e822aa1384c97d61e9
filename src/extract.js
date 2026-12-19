// Fact extraction from world data and (as data only) customer text.
import { norm } from "./classify.js";
import { isValidWeek } from "./time.js";
import { addWeeks } from "./cutoff.js";

export const customerOf = (o) => String(o?.customer?.id ?? o?.customer ?? o?.customer_id ?? "");
export const ticketText = (t) => String(t?.text ?? t?.message ?? t?.body ?? t?.description ?? "");
const first = (...v) => v.find((x) => x !== undefined && x !== null);
const nameOf = (m) => (typeof m === "string" ? m : String(first(m?.name, m?.meal, m?.title, m?.id, m?.sku, m?.item, "")));
const arr = (v) => (Array.isArray(v) ? v : v && typeof v === "object" ? Object.entries(v).map(([k, x]) => (typeof x === "object" && x ? { name: k, ...x } : { name: k, allergens: x })) : []);

export function priceOf(m) {
  const p = first(m?.price_minor, m?.price, m?.unit_price, m?.meal_price, m?.amount, m?.cost, m?.price_cents);
  return Number.isInteger(p) && p > 0 ? p : null;
}

/** Order line items: {name, price}. Falls back to the order's meal_price, then its total (single-meal order). */
export function orderItems(order, sub) {
  let lines = [order?.items, order?.lines, order?.line_items, order?.meals].map(arr).find((a) => a.length) ?? [];
  if (!lines.length && sub) lines = arr(sub.meals).filter((m) => priceOf(m));
  const items = lines.map((l) => ({ name: nameOf(l), price: priceOf(l) }));
  if (!items.length) {
    const p = priceOf({ price: order?.meal_price }) ?? priceOf({ price: order?.total });
    if (p) items.push({ name: String(order?.meal ?? order?.meal_name ?? "meal"), price: p });
  }
  return items;
}

/** Picks the item the customer means: the only one, or the one named in the text. */
export function pickItem(items, text) {
  if (items.length === 1) return items[0];
  const n = norm(text);
  const hits = items.filter((i) => i.name && n.includes(norm(i.name)));
  return hits.length === 1 ? hits[0] : null;
}

export function hasPhoto(ticket) {
  const list = [ticket?.attachments, ticket?.photos, ticket?.images, ticket?.files].some((a) => Array.isArray(a) ? a.length > 0 : !!a);
  const flag = [ticket?.photo, ticket?.has_photo, ticket?.has_attachment, ticket?.photo_url, ticket?.image].some((x) => !!x);
  return list || flag || /https?:\/\/\S+\.(?:jpe?g|png|heic|gif|webp)\b/i.test(ticketText(ticket));
}

/** Meal catalog the customer may swap into: {name, allergens|null}. */
export function catalog(sub, order) {
  const lists = [sub?.available_meals, sub?.menu, sub?.options, sub?.meals, order?.menu, order?.available_meals];
  return lists.flatMap(arr).map((m) => ({ name: nameOf(m), allergens: Array.isArray(m?.allergens) ? m.allergens.map((a) => norm(a)) : null }));
}

const SWAP_RES = [
  /\b(?:swap|swop|switch|change|replace|exchange|substitute)\b[^.!?]*?\b(?:for|with|to|into|by)\s+(?:the\s+|a\s+|an\s+|your\s+)?(.+?)(?=\s+(?:please|pls|thanks|thank you|instead|in my|in the|for (?:this|next)|this week|next week|if)\b|[.!?,;]|$)/i,
  /\b(?:can i|could i|i'?d like|i would like|i want|give me|put in|have)\s+(?:the\s+|a\s+)?(.+?)\s+instead of\b/i,
];

export function swapTarget(text, cat) {
  const t = String(text ?? "");
  let cand = null;
  for (const re of SWAP_RES) { const m = re.exec(t); if (m) { cand = m[1].trim(); break; } }
  const nc = cand ? norm(cand) : null;
  const known = (nc ? cat.filter((c) => c.name && (norm(c.name) === nc || nc.includes(norm(c.name)) || norm(c.name).includes(nc))) : []);
  if (known.length === 1) return { name: known[0].name, allergens: known[0].allergens };
  if (cand && cand.length <= 80) return { name: cand, allergens: null };
  const n = norm(t);
  const named = cat.filter((c) => c.name && n.includes(norm(c.name)));
  return named.length === 1 ? { name: named[0].name, allergens: named[0].allergens } : null;
}

export const declaredAllergens = (sub) => arr(sub?.allergens).map((a) => norm(typeof a === "string" ? a : nameOf(a))).filter(Boolean);

export function newAddress(text) {
  const t = String(text ?? "");
  const m = /(?:new address|address)\s*(?:is|to|:|-)\s*(.{8,200}?)(?:\.\s|$|\n)/i.exec(t)
    ?? /\b(?:deliver(?:y|ed)?|send|ship|redirect)\b[^.\n]*?\bto\s+(\d.{6,200}?)(?:\.\s|$|\n)/i.exec(t)
    ?? /\bmov(?:ed|ing)\s+to\s+(.{8,200}?)(?:\.\s|$|\n)/i.exec(t);
  const a = m?.[1]?.replace(/[\s.]+$/, "").trim();
  return a && /\d/.test(a) ? a : null;
}

const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, a: 1, a: 1 };
/** until_week from an explicit ISO week or "for N weeks" counted from the effective week. */
export function pauseUntil(text, effective) {
  const t = String(text ?? "");
  const iso = /\b(\d{4})-?W(\d{1,2})\b/i.exec(t);
  if (iso) { const w = `${iso[1]}-W${iso[2].padStart(2, "0")}`; return isValidWeek(w) ? w : null; }
  const wk = /\buntil\s+week\s+(\d{1,2})\b/i.exec(t);
  if (wk) { const year = +effective.slice(0, 4); const w = `${year}-W${wk[1].padStart(2, "0")}`; return isValidWeek(w) ? (w < effective ? addYear(w) : w) : null; }
  const n = /\bfor\s+(\d{1,2}|one|two|three|four|five|six)\s+weeks?\b|\b(\d{1,2}|one|two|three|four|five|six)[- ]weeks?\b/i.exec(t);
  if (n) { const k = NUM[String(n[1] ?? n[2]).toLowerCase()] ?? Number(n[1] ?? n[2]); return k >= 1 && k <= 26 ? addWeeks(effective, k) : null; }
  return null;
}
const addYear = (w) => `${+w.slice(0, 4) + 1}${w.slice(4)}`;
