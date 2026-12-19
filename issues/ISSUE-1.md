# #1 Server, delivery contract, world client, persistence and idempotency foundation, plus packing report and refund.settled

- State: closed (by the commit with the trailer "Issue: #1" that changes this line)
- Order: larkspur-order-1
- Run: 01a28d58-960e-7034-b4ca-246cbb5569bb
- Remote: https://github.com/DanielBasaznew/prd_d1e822aa1384c97d61e9/issues/1
- Requirements: S-3, S-4, C-1, C-2, FR-13, FR-14, FR-15, NFR-1, NFR-2, NFR-3, NFR-4, NFR-5, SEC-2, OS-1, BR-2
- Acceptance criteria: AC-13, AC-14, AC-15, AC-16, AC-22, AC-4
- Opened: 2026-12-19T08:24:56.468Z

Build the HTTP server with POST /deliver dispatching on kind. Implement the request/delivery contract: request_id replay (first response returned verbatim), unknown kinds answer rejected with no change, other schedule.* jobs are rejected, and HTTP 503 with no final answer/no done state after 2-3 quick retries of a failing service or unknown outcome (deferred only for real approval waiting). Build the world client for all tools (helpdesk, orders, payments, subscription, teamchat, kitchen, policy) with deterministic idempotency keys derived from business facts. Add a durable store (SQLite or atomic JSON) holding: processed requests, ticket records with step progress, business-action ledger, pending approvals, settled refunds, per-week change log, and filed packing reports. Implement virtual_now as the sole clock, converted to Europe/Dublin using the tz from kitchen_get_cutoffs. Implement a config-driven rule table for cutoffs, thresholds and reply templates so the mid-shift change order can be applied quickly and reported via report_change_live. Implement schedule.packing_report: derive the ISO week (YYYY-Www) from virtual_now in Irish time or payload.week, compose a summary (<=2000 chars) from the change log, and file once with key 'packing-report-<week>'. Implement refund.settled: record once per refund_id, no customer/chat message, duplicates do nothing. Credentials/tokens are never logged or put in replies/chat. Include tests for request_id replay, unknown kind, 503 behaviour, packing report idempotency, refund.settled duplicates and ISO week rollover.
