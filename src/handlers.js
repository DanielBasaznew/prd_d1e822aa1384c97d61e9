// Delivery handlers for schedule.packing_report and refund.settled (FR-13, FR-14).
import { RULES } from "./config.js";
import { isoWeekFromVirtualNow, isValidWeek } from "./time.js";

export const result = (status, summary) => ({ status, summary: String(summary).slice(0, 2000) });

export async function kitchenTz(client) {
  const c = await client.kitchen.getCutoffs();
  return c?.tz ?? c?.timezone ?? c?.time_zone ?? c?.cutoffs?.tz ?? RULES.fallbackTz;
}

const LABELS = { skip: "skips", pause: "pauses", cancel: "cancels", swap: "swaps", address: "address changes" };

export function composeSummary(week, changes) {
  const counts = {};
  const allergens = new Set();
  for (const c of changes) {
    counts[c.type] = (counts[c.type] ?? 0) + 1;
    for (const a of c.allergens ?? []) allergens.add(String(a).toLowerCase());
  }
  const parts = Object.keys(LABELS).map((t) => `${LABELS[t]}: ${counts[t] ?? 0}`);
  let s = `Packing report ${week}. ${changes.length} change(s). ${parts.join(", ")}.`;
  if (allergens.size) s += ` Allergens declared: ${[...allergens].sort().join(", ")}.`;
  const detail = changes.map((c) => [c.type, c.subscription ?? c.order, c.week].filter(Boolean).join(" ")).join("; ");
  if (detail) s += ` Details: ${detail}.`;
  return s.length > RULES.packingSummaryMax ? s.slice(0, RULES.packingSummaryMax - 3) + "..." : s;
}

export async function packingReport({ store, client, request }) {
  let week = request.payload?.week;
  if (week !== undefined && !isValidWeek(week)) week = undefined; // ignore malformed, derive from virtual_now
  if (!week) week = isoWeekFromVirtualNow(request.virtual_now, await kitchenTz(client));
  const done = store.getReport(week);
  if (done) return result("handled", `Packing report ${week} already filed; nothing repeated. (FR-14, AC-13, NFR-1)`);
  const summary = composeSummary(week, store.changesForWeek(week));
  const res = await client.kitchen.filePackingReport(week, summary); // throws OutageError -> 503
  store.putReport(week, summary, res);
  return result("handled", `Filed packing report ${week} with key packing-report-${week}. (FR-14, AC-13, S-3)`);
}

export async function refundSettled({ store, request }) {
  const p = request.payload ?? {};
  if (!p.refund_id) return result("rejected", "refund.settled without refund_id; nothing recorded. (FR-13)");
  const fresh = store.recordRefund(String(p.refund_id), p.order_id, Number(p.amount), request.virtual_now);
  return result("handled", fresh
    ? `Recorded settlement of refund ${p.refund_id}; no customer or chat message sent. (FR-13, AC-22)`
    : `Refund ${p.refund_id} settlement already recorded; nothing repeated. (FR-13, AC-22, NFR-1)`);
}
