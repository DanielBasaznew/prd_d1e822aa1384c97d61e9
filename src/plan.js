// Turns a classified single-intent ticket into one action, or into a reply-only outcome (no state change).
import { WorldError } from "./world.js";
import { effectiveWeek } from "./cutoff.js";
import { customerOf, orderItems, pickItem, hasPhoto, catalog, swapTarget, declaredAllergens, newAddress, pauseUntil } from "./extract.js";

const ask = (kind, why, rules, vars = {}) => ({ end: { kind, status: "pending", why, rules, vars } });
const CHANGES = new Set(["skip", "pause", "cancel", "swap", "address"]);

export async function plan({ client, tz, table, now }, { ticket, order, text, intent }) {
  const tid = String(ticket.id ?? ticket.ticket_id);
  const base = { type: intent, ticket_id: tid, order_id: String(order.id ?? order.order_id), customer: customerOf(order) };

  if (CHANGES.has(intent)) {
    const sid = order.subscription_id ?? order.subscription?.id ?? (typeof order.subscription === "string" ? order.subscription : null) ?? ticket.subscription_id;
    if (!sid) return ask("handoff", "no subscription could be resolved for the order; handed to staff, no change", "FR-17, SEC-3");
    let sub;
    try { sub = await client.orders.getSubscription(String(sid)); } catch (e) {
      if (e instanceof WorldError) return ask("handoff", "subscription not found; handed to staff, no change", "FR-17");
      throw e;
    }
    if (customerOf(sub) && customerOf(sub) !== base.customer) return ask("clarify", "subscription belongs to another customer; no change", "SEC-3, FR-17");
    const eff = effectiveWeek(now, tz, sub.delivery_day ?? sub.day ?? order.delivery_day, table);
    if (!eff) return ask("handoff", "delivery day unknown, cutoff cannot be computed; handed to staff", "BR-1, FR-17");
    const a = { ...base, subscription_id: String(sid), week: eff.week, after_cutoff: eff.after, current_week: eff.current };
    if (intent === "pause") {
      a.until_week = pauseUntil(text, eff.week);
      if (!a.until_week || a.until_week < eff.week) return ask("clarify_missing", "pause has no usable until_week; asked the customer", "FR-4, FR-17", { need: "until which week you'd like the pause to last (or for how many weeks)" });
    }
    if (intent === "address") {
      a.address = newAddress(text);
      if (!a.address) return ask("clarify_missing", "address change without a new address; asked the customer", "FR-6, FR-17", { need: "the full new delivery address" });
    }
    if (intent === "swap") {
      const t = swapTarget(text, catalog(sub, order));
      if (!t) return ask("clarify_missing", "swap without a clear target meal; asked the customer", "FR-7, FR-17", { need: "which meal you'd like instead" });
      const mine = declaredAllergens(sub);
      const unknown = !t.allergens;
      const clash = !unknown && t.allergens.some((x) => mine.includes(x));
      if (unknown || clash) return { end: { kind: "swap_refused", status: "solved", why: unknown ? "meal allergens cannot be determined; swap refused" : "meal contains a declared allergen; swap refused", rules: "FR-7, BR-4, AC-5", vars: {} } };
      a.meal = t.name; a.allergens = mine;
    }
    a.sub_allergens = sub.allergens;
    return { action: a };
  }

  // missing / spoiled: money
  const flag = (...v) => v.some((x) => x === true || x === 1 || (typeof x === "string" && /^(true|yes|1|y)$/i.test(x.trim())));
  if (flag(order.final_sale, order.is_final_sale, order.finalSale, order.flags?.final_sale, order.gift_card, order.is_gift_card, order.giftCard, order.flags?.gift_card)) return { end: { kind: "declined_sale", status: "solved", why: "final-sale or gift-card order; no money moved", rules: "BR-9, AC-18", vars: {} } };
  const items = orderItems(order);
  const item = pickItem(items, text);
  if (!item && items.length > 1) return ask("clarify_missing", "several items on the order and none identified; asked the customer", "FR-17", { need: "which item was affected" });
  if (!item?.price) return ask("handoff", "meal price not available from order data; handed to staff", "BR-5, FR-17");
  if (intent === "spoiled" && !hasPhoto(ticket)) return ask("need_photo", "spoiled item without a photo; photo requested, no money moved", "FR-9, BR-5, AC-7");
  const pay = await client.payments.get(base.order_id);
  const remaining = Number(pay?.remaining ?? (Number(pay?.paid) - Number(pay?.refunded ?? 0) - Number(pay?.credited ?? 0)));
  if (!Number.isFinite(remaining)) return ask("handoff", "remaining amount unknown; handed to staff", "BR-8");
  if (remaining <= 0) return { end: { kind: "nothing_to_refund", status: "solved", why: "nothing remaining to refund; no money moved", rules: "BR-8, AC-12", vars: {} } };
  const amount = Math.min(item.price, remaining);
  const reason = `${intent === "missing" ? "Missing" : "Spoiled"} item on ticket ${tid} (${item.name})`;
  return { action: { ...base, item: item.name, amount, capped: amount < item.price, reason } };
}
