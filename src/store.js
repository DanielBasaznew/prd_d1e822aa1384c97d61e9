// Durable store (SQLite) for idempotency and business state.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (request_id TEXT PRIMARY KEY, response TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tickets (ticket_id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ledger (key TEXT PRIMARY KEY, result TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS approvals (approval_id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS refunds (refund_id TEXT PRIMARY KEY, order_id TEXT, amount INTEGER, recorded_at TEXT);
CREATE TABLE IF NOT EXISTS changes (key TEXT PRIMARY KEY, week TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports (week TEXT PRIMARY KEY, summary TEXT, result TEXT);
`;

const j = (s) => (s == null ? null : JSON.parse(s));

export class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(path.join(dir, "larkspur.db"));
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(SCHEMA);
  }
  close() { this.db.close(); }

  getRequest(id) { const r = this.db.prepare("SELECT response FROM requests WHERE request_id=?").get(id); return r ? j(r.response) : null; }
  putRequest(id, response) { this.db.prepare("INSERT OR IGNORE INTO requests VALUES (?,?)").run(id, JSON.stringify(response)); }

  getTicket(id) { const r = this.db.prepare("SELECT data FROM tickets WHERE ticket_id=?").get(id); return r ? j(r.data) : null; }
  putTicket(id, data) { this.db.prepare("INSERT OR REPLACE INTO tickets VALUES (?,?)").run(id, JSON.stringify(data)); }

  getAction(key) { const r = this.db.prepare("SELECT result FROM ledger WHERE key=?").get(key); return r ? j(r.result) : null; }
  putAction(key, result) { this.db.prepare("INSERT OR IGNORE INTO ledger VALUES (?,?)").run(key, JSON.stringify(result ?? {})); }

  getApproval(id) { const r = this.db.prepare("SELECT data FROM approvals WHERE approval_id=?").get(id); return r ? j(r.data) : null; }
  putApproval(id, data) { this.db.prepare("INSERT OR REPLACE INTO approvals VALUES (?,?)").run(id, JSON.stringify(data)); }
  pendingApprovals() { return this.db.prepare("SELECT data FROM approvals").all().map((r) => j(r.data)).filter((a) => a.status === "pending"); }

  /** Returns true if newly recorded, false for a duplicate. */
  recordRefund(id, orderId, amount, at) {
    const r = this.db.prepare("INSERT OR IGNORE INTO refunds VALUES (?,?,?,?)").run(id, orderId ?? null, Number.isFinite(amount) ? amount : null, at);
    return Number(r.changes) === 1;
  }
  getRefund(id) { return this.db.prepare("SELECT * FROM refunds WHERE refund_id=?").get(id) ?? null; }

  addChange(key, week, type, data = {}) {
    const r = this.db.prepare("INSERT OR IGNORE INTO changes VALUES (?,?,?,?)").run(key, week, type, JSON.stringify(data));
    return Number(r.changes) === 1;
  }
  changesForWeek(week) {
    return this.db.prepare("SELECT type, data FROM changes WHERE week=? ORDER BY rowid").all(week).map((r) => ({ type: r.type, ...j(r.data) }));
  }

  getReport(week) { const r = this.db.prepare("SELECT * FROM reports WHERE week=?").get(week); return r ? { week, summary: r.summary, result: j(r.result) } : null; }
  putReport(week, summary, result) { this.db.prepare("INSERT OR IGNORE INTO reports VALUES (?,?,?)").run(week, summary, JSON.stringify(result ?? {})); }
}
