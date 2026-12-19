import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { createClient } from "../src/client.js";
import { WorldError } from "../src/world.js";
import { isoWeekOf, isoWeekFromVirtualNow } from "../src/time.js";

const FAST = { attempts: 3, delayMs: 1 };
const open = [];

async function start({ fail = false, handlers } = {}) {
  const calls = [];
  const state = { fail };
  const call = async (tool, args, facts) => {
    calls.push({ tool, args, facts });
    if (state.fail) throw new WorldError("unavailable", "down");
    if (tool === "kitchen_get_cutoffs") return { tz: "Europe/Dublin" };
    return { ok: true };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-"));
  const app = createApp({ stateDir: dir, version: "9.9", client: createClient(call, FAST), handlers });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  open.push(app);
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (body) => {
    const r = await fetch(url + "/deliver", { method: "POST", body: JSON.stringify(body) });
    return { code: r.status, body: await r.json() };
  };
  return { app, calls, state, url, post };
}

after(() => { for (const a of open) { a.server.close(); } });

const d = (request_id, kind, payload, virtual_now = "2026-03-02T09:00:00Z") => ({ request_id, kind, virtual_now, payload, attempt: 1 });

test("health reports version", async () => {
  const t = await start();
  const r = await (await fetch(t.url + "/health")).json();
  assert.deepEqual(r, { status: "ok", version: "9.9" });
});

test("same request_id replays first response verbatim", async () => {
  const t = await start();
  const a = await t.post(d("r1", "refund.settled", { refund_id: "rf1", order_id: "o1", amount: 100, status: "settled" }));
  const b = await t.post(d("r1", "refund.settled", { refund_id: "rf1", order_id: "o1", amount: 100, status: "settled" }));
  assert.equal(a.code, 200);
  assert.deepEqual(b, a);
});

test("unknown kinds and other schedule jobs are rejected without calls", async () => {
  const t = await start();
  for (const kind of ["bogus.event", "schedule.weekly_report", "schedule.daily_summary", ""]) {
    const r = await t.post(d("u-" + kind, kind, {}));
    assert.equal(r.code, 200);
    assert.equal(r.body.status, "rejected");
  }
  assert.equal(t.calls.length, 0);
});

test("outage answers 503, stores nothing, and the retry completes", async () => {
  const t = await start({ fail: true });
  const req = d("o1", "schedule.packing_report", {});
  const r = await t.post(req);
  assert.equal(r.code, 503);
  assert.equal(r.body.status, undefined);
  assert.equal(t.calls.length, 3); // quick retries then give up
  assert.equal(t.app.store.getRequest("o1"), null);
  assert.equal(t.app.store.getReport("2026-W10"), null);
  t.state.fail = false;
  const ok = await t.post(req);
  assert.equal(ok.code, 200);
  assert.equal(ok.body.status, "handled");
});

test("unknown outcome on file call yields 503 and no report recorded", async () => {
  const t = await start();
  t.state.fail = false;
  const orig = t.calls;
  const app = t.app;
  // fail only the file call
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-"));
  const call = async (tool) => { if (tool === "kitchen_file_packing_report") throw new Error("timeout"); return { tz: "Europe/Dublin" }; };
  const a2 = createApp({ stateDir: dir, client: createClient(call, FAST) });
  await new Promise((r) => a2.server.listen(0, "127.0.0.1", r));
  open.push(a2);
  const r = await fetch(`http://127.0.0.1:${a2.server.address().port}/deliver`, { method: "POST", body: JSON.stringify(d("x", "schedule.packing_report", { week: "2026-W10" })) });
  assert.equal(r.status, 503);
  assert.equal(a2.store.getReport("2026-W10"), null);
  assert.ok(orig && app);
});

test("packing report files once under key packing-report-<week>", async () => {
  const t = await start();
  t.app.store.addChange("k1", "2026-W10", "skip", { subscription: "sub1", week: "2026-W10" });
  t.app.store.addChange("k2", "2026-W10", "swap", { subscription: "sub2", allergens: ["Nuts"] });
  const a = await t.post(d("p1", "schedule.packing_report", {}));
  const b = await t.post(d("p2", "schedule.packing_report", { job: "packing_report", week: "2026-W10" }));
  assert.equal(a.body.status, "handled");
  assert.equal(b.body.status, "handled");
  const filed = t.calls.filter((c) => c.tool === "kitchen_file_packing_report");
  assert.equal(filed.length, 1);
  assert.deepEqual(filed[0].facts, ["packing-report", "2026-W10"]);
  assert.equal(filed[0].args.week, "2026-W10");
  assert.ok(filed[0].args.summary.length <= 2000);
  assert.match(filed[0].args.summary, /skips: 1/);
  assert.match(filed[0].args.summary, /nuts/);
});

test("packing report summary is capped at 2000 chars", async () => {
  const t = await start();
  for (let i = 0; i < 300; i++) t.app.store.addChange("k" + i, "2026-W10", "skip", { subscription: "subscription-number-" + i, week: "2026-W10" });
  await t.post(d("big", "schedule.packing_report", { week: "2026-W10" }));
  const f = t.calls.find((c) => c.tool === "kitchen_file_packing_report");
  assert.ok(f.args.summary.length <= 2000);
});

test("refund.settled recorded once; duplicates under new request_id do nothing", async () => {
  const t = await start();
  const p = { refund_id: "rf9", order_id: "o9", amount: 1200, status: "settled" };
  const a = await t.post(d("s1", "refund.settled", p));
  const b = await t.post(d("s2", "refund.settled", p));
  assert.equal(a.body.status, "handled");
  assert.equal(b.body.status, "handled");
  assert.match(b.body.summary, /already recorded/);
  assert.equal(t.app.store.getRefund("rf9").amount, 1200);
  assert.equal(t.calls.length, 0); // no customer/chat message, no world calls
});

test("ISO week rollover in Irish time", () => {
  assert.equal(isoWeekOf(2026, 12, 28), "2026-W53");
  assert.equal(isoWeekOf(2027, 1, 3), "2026-W53");
  assert.equal(isoWeekOf(2027, 1, 4), "2027-W01");
  assert.equal(isoWeekOf(2024, 12, 30), "2025-W01");
  // Sunday 23:30 UTC in summer is already Monday in Dublin (IST)
  assert.equal(isoWeekFromVirtualNow("2026-06-28T23:30:00Z", "Europe/Dublin"), "2026-W27");
  assert.equal(isoWeekFromVirtualNow("2026-06-28T22:30:00Z", "Europe/Dublin"), "2026-W26");
  assert.equal(isoWeekFromVirtualNow("2026-12-27T23:30:00Z", "Europe/Dublin"), "2026-W52");
});

test("packing report derives week from virtual_now in Irish time", async () => {
  const t = await start();
  await t.post(d("w1", "schedule.packing_report", {}, "2027-01-04T09:00:00Z"));
  assert.equal(t.calls.find((c) => c.tool === "kitchen_file_packing_report").args.week, "2027-W01");
});

test("invalid body answers 400", async () => {
  const t = await start();
  const r = await fetch(t.url + "/deliver", { method: "POST", body: "{nope" });
  assert.equal(r.status, 400);
});
