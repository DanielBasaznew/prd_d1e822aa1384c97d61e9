// approval.decided workflow (WF-2): release or cancel held actions exactly once.
import { WorldError } from "./world.js";
import { result } from "./handlers.js";
import { executeAction, finish, issueKey } from "./actions.js";

const norm = (d) => {
  const s = String(d ?? "").toLowerCase().trim();
  if (/^(approved?|accepted?|granted|yes)$/.test(s)) return "approved";
  if (/^(rejected?|declined?|denied|refused|no)$/.test(s)) return "rejected";
  return null;
};

function findApproval(store, p) {
  if (p.approval_id) return store.getApproval(String(p.approval_id));
  if (!p.subject) return null;
  const open = store.pendingApprovals().filter((a) => a.subject === String(p.subject));
  return open.find((a) => Number(a.amount) === Number(p.amount)) ?? open[0] ?? null;
}

const save = (store, rec, patch) => { Object.assign(rec, patch); store.putApproval(rec.approval_id, rec); };

export async function approvalDecided({ store, client, request }) {
  const p = request.payload ?? {};
  const rec = findApproval(store, p);
  if (!rec) return result("handled", `No held request for approval '${String(p.approval_id ?? p.subject ?? "").slice(0, 80)}'; nothing changed. (FR-12, SEC-3, NFR-1)`);
  const id = rec.approval_id;
  if (rec.done) return result("handled", `Approval ${id} already settled (${rec.status}); nothing repeated. (FR-12, NFR-1)`);
  let decision = rec.status === "approved" || rec.status === "rejected" ? rec.status : norm(p.decision);

  // Verify with the approver's system; its answer wins over the event.
  if (rec.status === "pending") {
    try {
      const got = await client.teamchat.getApproval(id);
      const s = norm(got?.status);
      if (s) decision = s;
      else if (String(got?.status ?? "").toLowerCase() === "pending") decision = null;
    } catch (e) { if (!(e instanceof WorldError)) throw e; }
  }
  if (!decision) return result("handled", `Approval ${id} has no confirmed decision yet; nothing done. (FR-12, SEC-3)`);
  if (rec.status === "pending") save(store, rec, { status: decision, decided_by: p.by ?? null, decided_at: request.virtual_now });

  const group = (rec.group?.length ? rec.group : [id]).map((g) => (g === id ? rec : store.getApproval(g))).filter(Boolean);
  const a = rec.action;
  const ctx = { store, client };
  const ticket = { id: rec.ticket_id, status: "pending" };
  const settle = (patch) => group.forEach((g) => save(store, g, { ...patch, ...(g.status === "pending" ? { status: "cancelled" } : {}) }));

  if (decision === "rejected") {
    await finish(ctx, ticket, "rejected", a, "solved");
    settle({ done: true });
    return result("handled", `Approval ${id} rejected by ${p.by ?? "approver"}: ${a.type} not performed, customer told politely, status solved. (FR-12, AC-11, BR-6, BR-7, SEC-3)`);
  }
  const waiting = group.filter((g) => g.status !== "approved");
  if (waiting.length) return result("deferred", `Approval ${id} approved; still waiting for ${waiting.map((g) => g.channel).join(" and ")} before acting on ${a.type}. (BR-6, BR-7, FR-11, SEC-3)`);

  let act = a;
  if (a.type === "missing" || a.type === "spoiled") {
    const pay = await client.payments.get(a.order_id);
    const remaining = Number(pay?.remaining ?? (Number(pay?.paid) - Number(pay?.refunded ?? 0) - Number(pay?.credited ?? 0)));
    if (!store.getAction(`do:${issueKey(a)}:${a.week ?? ""}`)) {
      if (!Number.isFinite(remaining)) { await finish(ctx, ticket, "handoff", a, "pending"); settle({ done: true }); return result("handled", `Remaining amount unknown for ${a.order_id}; handed to staff, no money moved. (BR-8, SEC-3)`); }
      if (remaining <= 0) { await finish(ctx, ticket, "nothing_to_refund", a, "solved"); settle({ done: true }); return result("handled", `Approved ${a.type} on ${a.order_id} but nothing remains; no money moved, status solved. (BR-8, AC-12)`); }
      act = { ...a, amount: Math.min(a.amount, remaining) };
    }
  }
  const out = await executeAction(ctx, act);
  if (!out.ok) {
    await finish(ctx, ticket, "handoff", act, "pending");
    settle({ done: true });
    return result("handled", `Approved, but the world refused ${a.type} (${out.reason}); handed to staff, nothing claimed. Status pending. (FR-12, BR-8)`);
  }
  if (!["missing", "spoiled"].includes(a.type)) store.addChange(`${issueKey(a)}:${a.week}`, a.week, a.type, { subscription: a.subscription_id, order: a.order_id, week: a.week, allergens: a.type === "swap" ? a.allergens : undefined });
  await finish(ctx, ticket, a.type, act, "solved");
  settle({ done: true });
  return result("handled", `Approval ${id} approved: performed ${a.type} for order ${a.order_id} once, customer replied, status solved. (FR-12, BR-6, BR-7, S-2, NFR-1)`);
}
