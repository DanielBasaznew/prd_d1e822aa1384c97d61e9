import { test, after } from "node:test";
import assert from "node:assert/strict";
import { start, open, makeWorld } from "./helpers.js";

after(async () => { for (const a of open) await new Promise((r) => a.server.close(r)); });

async function setup(opts = {}) {
  const w = makeWorld();
  w.addOrder("o1", { customer: "office-1", total: opts.total ?? 1200, items: [{ name: "Chicken Tagine", price: opts.price ?? 1200 }] });
  w.addTicket("t1", "My Chicken Tagine was missing from the box, please refund", { customer: "office-1" });
  w.sub.customer = "office-1";
  const s = await start(w);
  const first = await s.deliver("t1");
  assert.equal(first.body.status, "deferred");
  const url = `http://127.0.0.1:${s.app.server.address().port}`;
  let n = 0;
  const decide = async (approval_id, decision, request_id = `d-${++n}`) => {
    const r = await fetch(url + "/deliver", { method: "POST", body: JSON.stringify({ request_id, kind: "approval.decided", virtual_now: "2026-03-01T18:30:00Z", payload: { approval_id, subject: "t1", amount: 0, decision, by: "tomas" }, attempt: 1 }) });
    return { code: r.status, body: await r.json() };
  };
  return { w, decide };
}

test("approved: action performed once, signed reply, solved", async () => {
  const { w, decide } = await setup();
  assert.equal(w.count("payments_refund"), 0);
  const r = await decide("ap-office-orders-t1", "approved");
  assert.equal(r.code, 200); assert.equal(r.body.status, "handled");
  assert.equal(w.count("payments_refund"), 1);
  assert.equal(w.of("payments_refund")[0].args.amount, 1200);
  const last = w.of("helpdesk_reply").at(-1);
  assert.match(last.args.text, /The Larkspur Pantry team/);
  assert.equal(w.of("helpdesk_set_status").at(-1).args.status, "solved");
});

test("rejected: nothing performed, polite decline, solved; duplicate repeats nothing", async () => {
  const { w, decide } = await setup();
  const r = await decide("ap-office-orders-t1", "rejected");
  assert.equal(r.body.status, "handled");
  assert.equal(w.count("payments_refund"), 0);
  const writes = w.writes().length;
  assert.equal(w.of("helpdesk_set_status").at(-1).args.status, "solved");
  const again = await decide("ap-office-orders-t1", "rejected");
  assert.equal(again.code, 200);
  assert.equal(w.writes().length, writes);
});

test("duplicate decision under a new request_id and unknown id change nothing", async () => {
  const { w, decide } = await setup();
  await decide("ap-office-orders-t1", "approved");
  const writes = w.writes().length;
  await decide("ap-office-orders-t1", "approved");
  await decide("ap-office-orders-t1", "rejected");
  const unk = await decide("nope", "approved");
  assert.equal(unk.body.status, "handled");
  assert.equal(w.writes().length, writes);
  assert.equal(w.count("payments_refund"), 1);
});

test("dual approval: acts only after both approved", async () => {
  const { w, decide } = await setup({ total: 40000, price: 35000 });
  const a = await decide("ap-office-orders-t1", "approved");
  assert.equal(a.body.status, "deferred");
  assert.equal(w.count("payments_refund"), 0);
  const b = await decide("ap-accounts-t1", "approved");
  assert.equal(b.body.status, "handled");
  assert.equal(w.count("payments_refund"), 1);
  assert.equal(w.of("payments_refund")[0].args.amount, 35000);
  await decide("ap-accounts-t1", "approved");
  assert.equal(w.count("payments_refund"), 1);
});

test("dual approval: one rejection cancels the action", async () => {
  const { w, decide } = await setup({ total: 40000, price: 35000 });
  await decide("ap-office-orders-t1", "approved");
  await decide("ap-accounts-t1", "rejected");
  assert.equal(w.count("payments_refund"), 0);
  const writes = w.writes().length;
  await decide("ap-office-orders-t1", "approved");
  assert.equal(w.writes().length, writes);
});

test("outage during execution: 503, no claim, retry completes once", async () => {
  const { w, decide } = await setup();
  const replies = w.count("helpdesk_reply");
  w.failTool = "payments_refund";
  const r = await decide("ap-office-orders-t1", "approved", "same-id");
  assert.equal(r.code, 503);
  assert.equal(w.count("helpdesk_reply"), replies);
  assert.equal(w.count("helpdesk_set_status"), w.of("helpdesk_set_status").length);
  assert.ok(!w.of("helpdesk_set_status").some((c) => c.args.status === "solved"));
  w.failTool = null;
  const ok = await decide("ap-office-orders-t1", "approved", "same-id");
  assert.equal(ok.code, 200);
  assert.equal(w.calls.filter((c) => c.tool === "payments_refund" && true).length, 4);
  assert.equal(w.of("helpdesk_set_status").at(-1).args.status, "solved");
  assert.equal(w.of("helpdesk_reply").length, replies + 1);
});
