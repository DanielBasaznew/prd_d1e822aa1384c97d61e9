// Cutoff rules computed in code (BR-1, BR-3, NFR-4). Never the 48-hour policy page (BR-2).
import { RULES } from "./config.js";
import { localParts, isoWeekOf } from "./time.js";

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const dayIndex = (s) => DAYS.indexOf(String(s ?? "").slice(0, 3).toLowerCase());
export const boxDay = (s) => { const i = dayIndex(s); return i < 0 ? null : ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"][i]; };

/** Reads kitchen_get_cutoffs defensively; falls back to the rule table per delivery day. */
export function parseCutoffs(raw) {
  const table = { ...RULES.cutoffs };
  const src = raw?.cutoffs ?? raw?.days ?? raw ?? {};
  const entries = Array.isArray(src) ? src.map((v) => [null, v]) : Object.entries(src);
  for (const [key, value] of entries) {
    if (value == null || typeof value === "number") continue;
    const obj = typeof value === "object" ? value : { cutoff: String(value) };
    const strings = Object.values(obj).filter((v) => typeof v === "string");
    const delivery = boxDay(key) ?? boxDay(obj.delivery_day ?? obj.box ?? obj.delivery ?? obj.day_of_week ?? obj.name ?? obj.day);
    if (!delivery) continue;
    const rest = strings.filter((s) => boxDay(s) !== delivery || /\d:\d/.test(s));
    const text = rest.join(" ");
    const dm = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*/i.exec(text.replace(new RegExp(delivery, "i"), ""));
    const tm = /(\d{1,2}):(\d{2})/.exec(text);
    if (dm && tm) table[delivery] = { day: dayIndex(dm[0]), hour: +tm[1], minute: +tm[2] };
  }
  return table;
}

export function addWeeks(week, n) {
  const [y, w] = week.split("-W").map(Number);
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * 86400000;
  const d = new Date(monday + (w - 1 + n) * 7 * 86400000);
  return isoWeekOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Week a change applies to. now < cutoff (strict) -> this ISO week; now >= cutoff (18:00 is closed) -> following week.
 * Returns {week, current, after}.
 */
export function effectiveWeek(virtualNow, tz, deliveryDay, table = RULES.cutoffs) {
  const day = boxDay(deliveryDay);
  const cut = day && table[day];
  if (!cut) return null;
  const p = localParts(virtualNow, tz);
  const DAY = 86400000;
  const dw = dayIndex(day);
  const today = Date.UTC(p.year, p.month - 1, p.day);
  const nowMs = today + ((p.hour * 60 + p.minute) * 60 + p.second) * 1000;
  // next box delivery date (today or later), and its cutoff (the last cutoff weekday before it)
  const delivery = today + ((dw - p.weekday + 7) % 7) * DAY;
  const back = ((dw - cut.day + 7) % 7) || 7;
  const cutMs = delivery - back * DAY + (cut.hour * 60 + cut.minute) * 60000;
  const after = nowMs >= cutMs; // exactly at the cutoff is closed (BR-3)
  const d = new Date(delivery);
  const current = isoWeekOf(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  return { week: after ? addWeeks(current, 1) : current, current, after };
}
