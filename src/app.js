// HTTP app: POST /deliver dispatch with request_id replay and 503 on outage.
import http from "node:http";
import { Store } from "./store.js";
import { createClient, OutageError } from "./client.js";
import { packingReport, refundSettled, result } from "./handlers.js";
import { ticketCreated } from "./ticket.js";
import { approvalDecided } from "./approval.js";

const BASE_HANDLERS = {
  "approval.decided": approvalDecided,
  "ticket.created": ticketCreated,
  "schedule.packing_report": packingReport,
  "refund.settled": refundSettled,
};

export function createApp({ stateDir, version = "0.0.0", client = createClient(), handlers = {} } = {}) {
  const store = new Store(stateDir);
  const table = { ...BASE_HANDLERS, ...handlers }; // later issues plug ticket.created / approval.decided here
  const inflight = new Map();

  async function process(request) {
    const handler = table[request.kind];
    if (!handler) return result("rejected", `Unknown kind '${String(request.kind).slice(0, 60)}'; nothing changed. (NFR-3, AC-16)`);
    return handler({ store, client, request });
  }

  async function deliver(request) {
    const id = String(request.request_id);
    const prior = store.getRequest(id);
    if (prior) return { code: 200, body: prior };
    if (inflight.has(id)) return inflight.get(id);
    const p = (async () => {
      try {
        const body = await process(request);
        store.putRequest(id, body);
        return { code: 200, body };
      } catch (e) {
        if (e instanceof OutageError || e?.code === "outage") return { code: 503, body: { error: "service unavailable, retry" } };
        console.error("delivery failed:", e?.message);
        return { code: 503, body: { error: "temporary failure, retry" } };
      } finally { inflight.delete(id); }
    })();
    inflight.set(id, p);
    return p;
  }

  const server = http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.method === "GET" && req.url === "/health") return send(200, { status: "ok", version });
    if (req.method === "POST" && req.url === "/deliver") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", async () => {
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(400, { error: "invalid JSON" }); }
        if (!body || typeof body !== "object" || !body.request_id || typeof body.kind !== "string") return send(400, { error: "request_id and kind required" });
        const out = await deliver(body);
        send(out.code, out.body);
      });
      return;
    }
    send(404, { error: "not found" });
  });
  server.on("close", () => { try { store.close(); } catch { /* already closed */ } });
  return { server, store };
}
