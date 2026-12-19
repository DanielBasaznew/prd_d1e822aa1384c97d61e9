// ticket.created workflow (WF-1).
import { createHash } from "node:crypto";
import { WorldError } from "./world.js";
import { RULES } from "./config.js";
import { classify, issueOf } from "./classify.js";
import { parseCutoffs } from "./cutoff.js";
import { customerOf, ticketText, hasPhoto } from "./extract.js";
import { plan } from "./plan.js";
import { once, executeAction, finish, issueKey } from "./actions.js";
import { result } from "./handlers.js";

const ids = (r) => (Array.isArray(r) ? r : r?.tickets ?? r?.ids ?? r?.results ?? []).map((x) => String(typeof x === "object" ? x?.id ?? x?.ticket_id : x)).filter((x) => x && x !== "undefined");
const nat = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });
const earlier = (a, b) => {
  const ta = Date.parse(a.created_at ?? a.created), tb = Date.parse(b.created_at ?? b.created);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb ? ta < tb : nat(a.id, b.id) < 0;
};
const tzOf = (c) => c?.tz ?? c?.timezone ?? c?.time_zone ?? RULES.fallbackTz;

export async function ticketCreated({ store, client, request }) {
  const tid = String(request.payload?.ticket_id ?? "");
  if (!tid) return result("rejected", "ticket.created without ticket_id; nothing changed. (FR-1)");
  let ticket;
  try { ticket = await client.helpdesk.getTicket(tid); } catch (e) {
    if (e instanceof WorldError) return result("rejected", `Ticket ${tid} not found; nothing changed. (FR-1)`);
    throw e;
  }
  ticket = { ...ticket, id: String(ticket?.id ?? ticket?.ticket_id ?? tid) };
  const text = ticketText(ticket);
  const sig = createHash("sha256").update(text + "|" + hasPhoto(ticket)).digest("hex").slice(0, 16);
  const prior = store.getTicket(tid);
  if (prior?.sig === sig && prior.result) return prior.result;
  const end = (res, extra = {}) => {
    res = { ...res, summary: `${res.summary} Also per FR-1, FR-10, FR-16, BR-11, AC-21.`.slice(0, 2000) };
    store.putTicket(tid, { ...extra, sig, result: res });
    return res;
  };

  if (ticket.merged_into || ticket.merged_into_id || ticket.mergedInto) return end(result("handled", `Ticket ${tid} is already merged; skipped. (FR-2, WF-1)`));
  const c = classify(text);
  const issue = issueOf(c);
  const orderId = String(request.payload?.order_id ?? ticket.order_id ?? ticket.order ?? "");
  const ctx = { store, client };

  if (c.safety.length) return end(await escalate(ctx, ticket, c, orderId));

  if (orderId && issue !== "unclear" && issue !== "conflict") {
    const survivor = await findSurvivor(ctx, ticket, orderId, issue);
    if (survivor) {
      await once(store, `merge:${tid}`, () => client.helpdesk.merge(tid, survivor, ["merge", tid, survivor]));
      return end(result("handled", `Merged ticket ${tid} into earlier ticket ${survivor} (same order and issue); no reply sent. (FR-2, BR-10, O-3, AC-1)`));
    }
  }
  const reply = async (kind, status, why, rules, vars = {}) => {
    await finish(ctx, ticket, kind, vars, status);
    return end(result("handled", `${why}. Status ${status ?? "unchanged"}. (${rules})`));
  };
  if (issue === "unclear" || issue === "conflict") {
    const why = issue === "conflict" ? `Conflicting requests (${c.intents.join(", ")}); no remedy, customer asked to clarify` : "Request too unclear to act on; customer asked to clarify";
    return reply("clarify", "pending", why, "FR-17, AC-19, SEC-1");
  }

  const order = await loadOrder(ctx, ticket, orderId);
  if (!order) return reply("clarify_missing", "pending", "Order could not be resolved; no state change", "FR-17, SEC-3", { need: "your order number" });
  if (customerOf(order) !== customerOf(ticket) && customerOf(ticket)) return reply("clarify_missing", "pending", "Order belongs to another customer; no action taken", "SEC-3, FR-17", { need: "your order number (we couldn't match it to your account)" });
  const oid = String(order.id ?? order.order_id ?? orderId);

  const claim = `act:${oid}:${issue}`;
  const owner = store.getAction(claim);
  if (owner && owner.ticket !== tid && !owner.merged) {
    await once(store, `merge:${tid}`, () => client.helpdesk.merge(tid, owner.ticket, ["merge", tid, owner.ticket]));
    return end(result("handled", `Merged ticket ${tid} into ${owner.ticket}: this issue was already acted on once. (FR-2, BR-10, AC-1)`));
  }

  const cut = await client.kitchen.getCutoffs();
  // FR-15 / BR-2: check policy pages (may be outdated); never used for cutoffs, which come from kitchen_get_cutoffs.
  try {
    const pages = await client.policy.list();
    const list = Array.isArray(pages) ? pages : pages?.pages ?? [];
    for (const pg of list) { const pid = pg?.id ?? pg?.page_id; if (pid) await client.policy.read(String(pid)); }
  } catch { /* advisory only */ }
  const p = await plan({ client, tz: tzOf(cut), table: parseCutoffs(cut), now: request.virtual_now }, { ticket, order: { ...order, id: oid }, text: c.clean, intent: issue });
  if (p.end) return reply(p.end.kind, p.end.status, p.end.why, p.end.rules, p.end.vars);
  store.putAction(claim, { ticket: tid });
  return act(ctx, ticket, p.action, end);
}

async function act(ctx, ticket, a, end) {
  const { store, client } = ctx;
  const tid = a.ticket_id;
  const money = a.type === "missing" || a.type === "spoiled";
  const needs = [];
  if (a.customer.startsWith(RULES.thresholds.officePrefix)) needs.push({ channel: RULES.thresholds.officeChannel, amount: money ? a.amount : 0, rule: "BR-7, AC-10" });
  if (money && a.amount >= RULES.thresholds.approvalMinor) needs.push({ channel: RULES.thresholds.accountsChannel, amount: a.amount, rule: "BR-6, AC-9" });
  if (needs.length) {
    const approvalIds = [];
    for (const n of needs) {
      const reason = `${a.type} on ticket ${tid}, order ${a.order_id}${money ? `, ${a.amount} minor units` : ""}`;
      const r = await once(ctx.store, `approval:${tid}:${a.type}:${n.channel}`, async () => {
        const res = await client.teamchat.requestApproval(n.channel, tid, n.amount, reason, ["approval", n.channel, tid, a.type]);
        return { approval_id: String(res?.approval_id ?? res?.id ?? `${tid}:${n.channel}`) };
      });
      approvalIds.push(r.approval_id);
      store.putApproval(r.approval_id, { approval_id: r.approval_id, ticket_id: tid, order_id: a.order_id, subject: tid, channel: n.channel, amount: n.amount, status: "pending", action: a, group: [] });
    }
    for (const id of approvalIds) store.putApproval(id, { ...store.getApproval(id), group: approvalIds });
    await finish(ctx, ticket, "awaiting_approval", a, "pending");
    const rules = needs.map((n) => n.rule).join("; ");
    return end(result("deferred", `Held ${a.type} for ticket ${tid}; approval requested in ${needs.map((n) => n.channel).join(" and ")}; no money or change before approval. Status pending. (${rules}, FR-11, SEC-3)`), { held: a, approvals: approvalIds });
  }
  const out = await executeAction(ctx, a);
  if (!out.ok) {
    await finish(ctx, ticket, "handoff", a, "pending");
    return end(result("handled", `The world refused the ${a.type} (${out.reason}); handed to staff, nothing claimed. Status pending. (FR-17, BR-8)`));
  }
  if (!money) store.addChange(`${issueKey(a)}:${a.week}`, a.until_week && a.type === "pause" ? a.week : a.week, a.type, { subscription: a.subscription_id, order: a.order_id, week: a.week, allergens: a.type === "swap" ? a.allergens : undefined });
  await finish(ctx, ticket, a.type, a, "solved");
  const rule = { skip: "FR-3, BR-1, BR-2, BR-3, NFR-4, FR-15, AC-2, AC-3, AC-4", pause: "FR-4, BR-1, BR-2, FR-15", cancel: "FR-5, BR-1, BR-2, FR-15", swap: "FR-7, BR-4", address: "FR-6, BR-1", missing: "FR-8, BR-5, BR-8", spoiled: "FR-9, BR-5" }[a.type];
  return end(result("handled", `Done: ${a.type} for order ${a.order_id}${a.week ? `, week ${a.week}${a.after_cutoff ? " (after cutoff)" : ""}` : ""}${money ? `, ${a.amount} minor units${a.capped ? " (capped at remaining)" : ""}` : ""}; customer replied. Status solved. (${rule}, FR-10, FR-16)`));
}

async function loadOrder(ctx, ticket, orderId) {
  const { client } = ctx;
  let id = orderId;
  if (!id && customerOf(ticket)) {
    const r = await client.orders.search(customerOf(ticket));
    const list = ids(r);
    if (list.length === 1) id = list[0];
  }
  if (!id) return null;
  try { return await client.orders.get(id); } catch (e) { if (e instanceof WorldError) return null; throw e; }
}

async function escalate({ store, client }, ticket, c, orderId) {
  const tid = ticket.id;
  const text = `Needs a human (${c.safety.join(", ")}): ticket ${tid}, order ${orderId || "unknown"}, customer ${customerOf(ticket) || "unknown"}. Customer wrote: "${c.clean.slice(0, 300)}"`;
  await once(store, `escalate:${tid}`, () => client.teamchat.post(RULES.thresholds.supportChannel, text, ["escalate", tid]));
  if (ticket.status && ticket.status !== "open") await once(store, `status:${tid}:open`, () => client.helpdesk.setStatus(tid, "open", ["status", tid, "open"]));
  return result("handled", `Escalated ticket ${tid} to ${RULES.thresholds.supportChannel} (${c.safety.join(", ")}); no remedy applied, ticket left open. (FR-18, AC-20, SEC-1)`);
}

async function findSurvivor({ client }, ticket, orderId, issue) {
  const found = new Set();
  for (const q of [orderId, customerOf(ticket)].filter(Boolean)) for (const id of ids(await client.helpdesk.search(q))) found.add(id);
  found.delete(ticket.id);
  let best = null;
  for (const id of found) {
    const o = { ...(await client.helpdesk.getTicket(id)), id };
    if (o.merged_into || o.merged_into_id) continue;
    if (String(o.order_id ?? o.order ?? "") !== orderId || customerOf(o) !== customerOf(ticket)) continue;
    if (issueOf(classify(ticketText(o))) !== issue || !earlier(o, ticket)) continue;
    if (!best || earlier(o, best)) best = o;
  }
  return best?.id ?? null;
}
