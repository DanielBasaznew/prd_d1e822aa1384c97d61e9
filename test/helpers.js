// Fake world + app launcher for ticket tests.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { createClient } from "../src/client.js";
import { WorldError } from "../src/world.js";

export const open = [];
export const WRITES = ["helpdesk_merge", "helpdesk_reply", "helpdesk_set_status", "orders_update_address", "payments_refund", "payments_issue_credit",
  "subscription_skip", "subscription_pause", "subscription_cancel", "subscription_swap", "teamchat_post", "teamchat_request_approval"];

export function makeWorld() {
  const w = { tickets: {}, orders: {}, subs: {}, pay: {}, calls: [], failTool: null };
  w.sub = { id: "s1", customer: "c1", delivery_day: "tuesday", allergens: ["Nuts"], meals: [
    { name: "Chicken Tagine", price: 1200, allergens: [] }, { name: "Satay Noodles", allergens: ["nuts", "Soy"] },
    { name: "Veg Curry", allergens: ["Soy"] }, { name: "Mystery Stew" }] };
  w.subs.s1 = w.sub;
  w.addOrder = (id, o = {}) => { w.orders[id] = { id, customer: "c1", total: 1200, subscription_id: "s1", final_sale: false, gift_card: false, address: "1 Old Rd", items: [{ name: "Chicken Tagine", price: 1200 }], ...o }; w.pay[id] = { paid: w.orders[id].total, refunded: 0, credited: 0, remaining: w.orders[id].total }; return w.orders[id]; };
  w.addTicket = (id, text, o = {}) => { w.tickets[id] = { id, customer: "c1", order_id: "o1", text, status: "open", created_at: `2026-02-${String(10 + (parseInt(id.replace(/\D/g, ""), 10) || 0)).padStart(2, "0")}T10:00:00Z`, ...o }; return w.tickets[id]; };
  w.addOrder("o1");
  w.count = (tool) => w.calls.filter((c) => c.tool === tool).length;
  w.of = (tool) => w.calls.filter((c) => c.tool === tool);
  w.writes = () => w.calls.filter((c) => WRITES.includes(c.tool));
  w.call = async (tool, args, facts) => {
    w.calls.push({ tool, args, facts });
    if (w.failTool === tool) throw new Error("boom");
    const nf = (m) => { throw new WorldError("not_found", m); };
    switch (tool) {
      case "kitchen_get_cutoffs": return { tz: "Europe/Dublin", cutoffs: { tuesday: "Sunday 18:00", thursday: "Tuesday 18:00", saturday: "Thursday 18:00" } };
      case "helpdesk_get_ticket": return w.tickets[args.ticket_id] ?? nf("ticket");
      case "helpdesk_search": return { tickets: Object.values(w.tickets).filter((t) => t.order_id === args.query || t.customer === args.query).map((t) => t.id) };
      case "orders_get": return w.orders[args.order_id] ?? nf("order");
      case "orders_get_subscription": return w.subs[args.subscription_id] ?? nf("sub");
      case "orders_search": return { orders: Object.values(w.orders).filter((o) => o.customer === args.customer).map((o) => o.id) };
      case "payments_get": return w.pay[args.order_id];
      case "teamchat_request_approval": return { approval_id: `ap-${args.channel.slice(1)}-${args.subject}` };
      default: return { ok: true };
    }
  };
  return w;
}

export async function start(w = makeWorld()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lark-t-"));
  const app = createApp({ stateDir: dir, version: "t", client: createClient(w.call, { attempts: 3, delayMs: 1 }) });
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  open.push(app);
  const url = `http://127.0.0.1:${app.server.address().port}`;
  let n = 0;
  const deliver = async (ticket_id, virtual_now = "2026-03-01T17:59:00Z", request_id = `req-${++n}`, order_id = w.tickets[ticket_id]?.order_id) => {
    const r = await fetch(url + "/deliver", { method: "POST", body: JSON.stringify({ request_id, kind: "ticket.created", virtual_now, payload: { ticket_id, order_id }, attempt: 1 }) });
    return { code: r.status, body: await r.json() };
  };
  return { w, app, deliver };
}
