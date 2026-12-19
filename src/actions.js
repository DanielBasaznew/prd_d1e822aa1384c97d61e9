// Ledger-keyed world actions and the reply/status tail (NFR-1, NFR-2, FR-10, FR-16).
import { WorldError } from "./world.js";
import { replyText } from "./replies.js";

/** Runs fn once per ledger key; a repeat (new request_id, retry) returns the recorded result. */
export async function once(store, key, fn) {
  const hit = store.getAction(key);
  if (hit) return hit;
  const out = (await fn()) ?? {};
  const res = { ok: true, ...out };
  store.putAction(key, res);
  return res;
}

export const issueKey = (a) => `${a.order_id}:${a.type}${a.item ? ":" + a.item : ""}`;

/** Performs the state change of an action. Returns {ok:true} or {ok:false, reason} for a definite business refusal. */
export async function executeAction({ store, client }, a) {
  const k = `do:${issueKey(a)}:${a.week ?? ""}`;
  const run = (fn) => once(store, k, async () => {
    try { return await fn(); } catch (e) {
      if (e instanceof WorldError) return { ok: false, reason: e.code };
      throw e;
    }
  });
  const f = (...p) => ["act", a.type, ...p];
  switch (a.type) {
    case "skip": return run(() => client.subscription.skip(a.subscription_id, a.week, f(a.order_id, a.week)));
    case "pause": return run(() => client.subscription.pause(a.subscription_id, a.until_week, f(a.order_id, a.until_week)));
    case "cancel": return run(() => client.subscription.cancel(a.subscription_id, f(a.order_id)));
    case "swap": return run(() => client.subscription.swap(a.subscription_id, a.meal, f(a.order_id, a.meal)));
    case "address": return run(() => client.orders.updateAddress(a.order_id, a.address, f(a.order_id, a.address)));
    case "missing": return run(() => client.payments.refund(a.order_id, a.amount, a.reason, f(a.order_id, a.item ?? "item")));
    case "spoiled": return run(() => client.payments.issueCredit(a.order_id, a.amount, a.reason, f(a.order_id, a.item ?? "item")));
    default: throw new Error(`unknown action ${a.type}`);
  }
}

/** Sends the reply (once) and sets the status (once, only if it differs). Called only after the action is confirmed. */
export async function finish({ store, client }, ticket, kind, action, status) {
  const tid = String(ticket.id ?? ticket.ticket_id ?? action?.ticket_id);
  const text = replyText(kind, action);
  const rk = `reply:${tid}:${kind}`;
  await once(store, rk, async () => {
    try { await client.helpdesk.reply(tid, text, ["reply", tid, kind]); } catch (e) {
      if (e instanceof WorldError && /merged/i.test(e.code)) return { skipped: "merged" };
      throw e;
    }
  });
  if (status && String(ticket.status ?? "") !== status) {
    await once(store, `status:${tid}:${status}`, () => client.helpdesk.setStatus(tid, status, ["status", tid, status]));
  }
}
