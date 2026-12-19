# #3 approval.decided handling: release or cancel held actions exactly once

- State: closed (by the commit with the trailer "Issue: #3" that changes this line)
- Order: larkspur-order-1
- Run: 01a28d58-960e-7034-b4ca-246cbb5569bb
- Remote: https://github.com/DanielBasaznew/prd_d1e822aa1384c97d61e9/issues/3
- Requirements: S-2, FR-11, FR-12, BR-6, BR-7, SEC-3, NFR-1, WF-2
- Acceptance criteria: AC-9, AC-10, AC-11
- Opened: 2026-12-19T08:24:56.468Z

Implement approval.decided (WF-2). Look up the held request by approval_id/subject in the pending-approvals store; verify with teamchat_get_approval when needed. On approved: perform the held action once (refund/credit/subscription change/address update, re-checking remaining amount and cutoff facts as recorded), keyed by approval_id; if a ticket holds two approvals (office and accounts), act only after both are approved; then reply (signed) and set status solved. On rejected: perform nothing, reply politely declining, set solved. Duplicate or repeated decisions, or unknown approval ids, change nothing and repeat no action. Outages yield 503 with step-progress resume. Tests: approved once, rejected, duplicate decision, dual approval, and outage during execution.
