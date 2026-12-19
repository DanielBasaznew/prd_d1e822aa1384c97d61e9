// World client: retries with the same facts; outages surface as OutageError (-> HTTP 503).
import * as world from "./world.js";
import { RULES } from "./config.js";

export class OutageError extends Error {
  constructor(tool, cause) { super(`service unavailable: ${tool}`); this.tool = tool; this.code = "outage"; this.cause = cause; }
}

// Definite business answers: not an outage, not retried.
const BUSINESS = /^(invalid|not_found|exceeds|ticket_merged|forbidden|validation|unknown_tool|bad_request|conflict|refused)/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Business facts for deterministic idempotency: fact lists are strings/numbers only. */
export const facts = (...parts) => parts.map((p) => (typeof p === "number" ? p : String(p)));

export function createClient(call = world.callTool, retry = RULES.retry) {
  async function invoke(tool, args = {}, factList) {
    let last;
    for (let i = 0; i < retry.attempts; i++) {
      try {
        return await call(tool, args, factList);
      } catch (e) {
        if (e instanceof world.WorldError && BUSINESS.test(e.code ?? "")) throw e;
        last = e;
        if (i < retry.attempts - 1) await sleep(retry.delayMs);
      }
    }
    throw new OutageError(tool, last);
  }
  const read = (tool, args) => invoke(tool, args);
  const write = (tool, args, f) => {
    if (!Array.isArray(f) || f.length === 0) throw new Error(`facts required for ${tool}`);
    return invoke(tool, args, f);
  };
  return {
    helpdesk: {
      getTicket: (ticket_id) => read("helpdesk_get_ticket", { ticket_id }),
      search: (query) => read("helpdesk_search", { query }),
      merge: (ticket_id, into_ticket_id, f) => write("helpdesk_merge", { ticket_id, into_ticket_id }, f ?? facts("merge", ticket_id, into_ticket_id)),
      reply: (ticket_id, text, f) => write("helpdesk_reply", { ticket_id, text }, f),
      setStatus: (ticket_id, status, f) => write("helpdesk_set_status", { ticket_id, status }, f ?? facts("status", ticket_id, status)),
    },
    orders: {
      get: (order_id) => read("orders_get", { order_id }),
      getSubscription: (subscription_id) => read("orders_get_subscription", { subscription_id }),
      search: (customer) => read("orders_search", { customer }),
      updateAddress: (order_id, address, f) => write("orders_update_address", { order_id, address }, f ?? facts("address", order_id, address)),
    },
    payments: {
      get: (order_id) => read("payments_get", { order_id }),
      refund: (order_id, amount, reason, f) => write("payments_refund", { order_id, amount, reason }, f),
      issueCredit: (order_id, amount, reason, f) => write("payments_issue_credit", { order_id, amount, reason }, f),
    },
    subscription: {
      skip: (subscription_id, week, f) => write("subscription_skip", { subscription_id, week }, f ?? facts("skip", subscription_id, week)),
      pause: (subscription_id, until_week, f) => write("subscription_pause", { subscription_id, until_week }, f ?? facts("pause", subscription_id, until_week)),
      cancel: (subscription_id, f) => write("subscription_cancel", { subscription_id }, f ?? facts("cancel", subscription_id)),
      swap: (subscription_id, meal, f) => write("subscription_swap", { subscription_id, meal }, f ?? facts("swap", subscription_id, meal)),
    },
    teamchat: {
      post: (channel, text, f) => write("teamchat_post", { channel, text }, f),
      requestApproval: (channel, subject, amount, reason, f) => write("teamchat_request_approval", { channel, subject, amount, reason }, f ?? facts("approval", channel, subject, amount)),
      getApproval: (approval_id) => read("teamchat_get_approval", { approval_id }),
    },
    kitchen: {
      getCutoffs: () => read("kitchen_get_cutoffs", {}),
      filePackingReport: (week, summary) => write("kitchen_file_packing_report", { week, summary }, facts("packing-report", week)),
    },
    policy: {
      list: () => read("policy_list", {}),
      read: (page_id) => read("policy_read", { page_id }),
    },
  };
}
