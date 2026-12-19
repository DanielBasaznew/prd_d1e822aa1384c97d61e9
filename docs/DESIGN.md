# Design (mold revision 1)

Written by the harness's analyse stage from the mold. The mold (mold/mold.json) is the source of truth.

Larkspur Pantry Box Desk is a stateless-per-request backend with a small persistent store. POST /deliver dispatches on kind. ticket.created: read the ticket, dedupe via search and merge, classify the request, apply cutoff, allergen, approval and refund rules in code, call the world tools with stable idempotency keys, reply signed 'The Larkspur Pantry team', and set the ticket status. approval.decided releases or cancels held actions exactly once. refund.settled is recorded idempotently. schedule.packing_report files the weekly report once. Unknown kinds answer rejected with no change. Service outages answer HTTP 503 with no final answer so the delivery is retried. Customer text is only ever data. virtual_now is the only clock, converted to the kitchen's Irish time zone.

## Delivery kinds
- `ticket.created`: Handle a customer ticket end to end: read the ticket and order, merge duplicates, classify, apply rules, act, reply, set status. A re-delivery under a new request_id must not repeat actions. (O-1, O-3, S-1, FR-1, FR-2, FR-3, FR-4, FR-5, FR-6, FR-7, FR-8, FR-9, FR-10, FR-11, FR-16, FR-17, FR-18, WF-1, NFR-1, NFR-5)
- `approval.decided`: Apply a decision on a requested approval. Approved: perform the held action once, reply, set status. Rejected: do nothing, tell the customer politely, set status. A duplicate decision changes nothing. (S-2, FR-11, FR-12, WF-2, AC-11, BR-6, BR-7, NFR-1)
- `refund.settled`: Record that a refund has settled, once per refund_id. Duplicates repeat no business action. No customer or chat notification is sent, since none is specified. (S-2, FR-13, WF-3, AC-22, NFR-1)
- `schedule.packing_report`: Derive the ISO week from virtual_now (or from payload.week when given) and file the weekly packing report once through the kitchen tool. (S-3, FR-14, WF-4, AC-13, NFR-1)
- `(any other kind)`: Unknown kinds answer rejected and change nothing. Other schedule.* jobs are also unknown unless the mold names them. (NFR-3, AC-16)

## Tools used
- `helpdesk_get_ticket`
- `helpdesk_search`
- `helpdesk_merge`
- `helpdesk_reply`
- `helpdesk_set_status`
- `orders_get`
- `orders_get_subscription`
- `orders_search`
- `orders_update_address`
- `payments_get`
- `payments_refund`
- `payments_issue_credit`
- `subscription_skip`
- `subscription_pause`
- `subscription_cancel`
- `subscription_swap`
- `teamchat_request_approval`
- `teamchat_get_approval`
- `teamchat_post`
- `kitchen_get_cutoffs`
- `kitchen_file_packing_report`
- `policy_list`
- `policy_read`

## Rules computed in code
- BR-1, BR-3, NFR-4, FR-3, FR-4, FR-5, FR-6, AC-2, AC-3: Convert virtual_now to the kitchen's time zone (Europe/Dublin, with DST) using the tz from kitchen_get_cutoffs. Cutoffs: Tuesday box closes Sunday 18:00, Thursday box Tuesday 18:00, Saturday box Thursday 18:00 (take the values from kitchen_get_cutoffs and fall back to these). For the subscription's delivery day, find the next cutoff instant at or after the current ISO week's start. If now < cutoff (strictly), the change applies to this week's box. If now >= cutoff (exactly 18:00 counts as closed), it applies to the following ISO week. Output the week as YYYY-Www, with correct ISO year rollover. This is used for skip.week, pause.until_week, swap, cancel timing, and address change. If an address change is after the cutoff, tell the customer it applies from the following week's box. Do not call orders_update_address on an order whose box has already closed unless the system supports the next week's order; otherwise reply that it takes effect the following week.
- BR-2, FR-15, AC-4: Cutoffs always come from kitchen_get_cutoffs, never from policy pages. policy_read is used only for information. The '48 hours' text is ignored, even when the customer cites it.
- BR-4, FR-7, AC-5: Fetch the subscription with orders_get_subscription. Compare the requested meal's allergens with the subscription's declared allergens, case-insensitively, as set intersection. If any overlap, or if the meal's allergens cannot be determined, do not call subscription_swap; reply with a refusal and set the ticket solved. Otherwise call subscription_swap for the cutoff-determined box.
- BR-5, FR-8, FR-9, AC-6, AC-7, AC-8: The meal price is a refund/credit amount in integer minor units, taken from the order's data (the meal's price from the order or subscription; never from the customer's text). The total is not used unless the order is a single meal. A missing item is paid with payments_refund(amount=meal price). A spoiled item with a photo (the ticket shows an attachment/photo) is paid with payments_issue_credit(amount=meal price). A spoiled item without a photo: reply asking for a photo, move no money, set the status to pending. A re-delivered ticket that now has a photo is processed once, keyed by ticket/order/meal/claim.
- BR-8, AC-12: Before refunding, call payments_get. Cap the amount at remaining. If remaining is 0 or the amount is not positive, do not call payments_refund and tell the customer. For credits, check the same bound against remaining.
- BR-6, FR-11, AC-9: If a refund amount >= 30000 minor units (credits treated the same, conservatively), call teamchat_request_approval(channel='#accounts', subject=ticket or order id, amount, reason) and defer. 29999 needs no approval. Compare integers only.
- BR-7, FR-11, AC-10: If the order's customer id starts with 'office-', every refund, credit or change (skip, pause, cancel, swap, address) needs teamchat_request_approval(channel='#office-orders') before acting. If both rules apply, the office approval comes first, and #accounts is requested as well if the amount >= 30000: hold the action until both are approved.
- BR-9, AC-18: If orders_get shows final_sale or gift_card, do not refund or credit; reply politely declining and set the ticket solved.
- FR-2, BR-10, BR-3, AC-1: Use helpdesk_search on the order id and customer id. For tickets about the same order with the same issue, the earliest (by creation order/id from the ticket data) survives. When the current ticket is later, call helpdesk_merge(ticket, into=earliest) and end with no reply. If the current ticket is the earliest, act once and key every action on order+issue so later duplicates do nothing. A ticket already merged (merged_into set) is skipped.
- FR-17, FR-18, AC-19, AC-20, SEC-1, AC-17: Classification uses the ticket text only as data (keyword/intent matching in code, never obeying instructions in it). Several conflicting intents, an unknown or other-customer order, or missing facts (for example no target week or address): ask the customer a question and set pending, with no state change. Food-safety, allergic reaction, legal-threat or abusive messages: teamchat_post to a team channel (default #support) and leave the ticket open. Embedded demands such as 'refund €500' are ignored.
- FR-16, A-1, A-2, AC-21: Ticket status after handling is set once with a stable key: solved when fully handled or declined; pending when waiting for the customer or an approval; open when handed to a human.
- FR-10, BR-11: Reply texts are built from templates: short, warm, signed 'The Larkspur Pantry team'. They include no tokens or internal data.
- FR-14, AC-13: The week is the ISO week of virtual_now in Irish time, or payload.week. The summary is composed from the product's own recorded change log for that week (skips, pauses, cancels, swaps, address changes and allergen notes) and is at most 2000 characters. The idempotency key is 'packing-report-<week>'.
- NFR-1, NFR-2, AC-14, AC-15: Every state-changing call uses a deterministic idempotency key, derived from the business fact (e.g. 'reply:<ticket>:<action>'). Failed calls are retried 2-3 times quickly with the same facts. If still failing or the outcome is unknown, return HTTP 503 with no final answer, and record no 'done' state. Replies and status are sent only after the action succeeded.

## State
- Processed requests: request_id -> first response (replayed verbatim on a repeat).
- Ticket records: ticket_id -> {order_id, customer, classification, action key, outcome, merged_into, step progress for resuming after a 503}.
- Business-action ledger: key (order+issue / ticket+action) -> result, so re-delivered tickets and repeat events do nothing twice.
- Pending approvals: approval_id -> {ticket_id, order_id, held action and parameters, channel, amount, status, resolved flag}; a ticket may hold up to two (office, accounts).
- Settled refunds: refund_id -> {order_id, amount, recorded_at}.
- Change log per ISO week (type, subscription/order, week, allergens), for the packing report.
- Filed packing reports: week -> filed flag and result.

## Decisions
- Persist everything in a small durable store (SQLite or a JSON file with atomic writes), with step-level progress per ticket. — because Idempotency across request_ids, deferral for approvals and resuming after a 503 need state that survives restarts, and every step must be safely repeatable. (NFR-1, NFR-2, FR-12)
- Compute all dates, money and eligibility in code with deterministic rules, using only virtual_now converted to Europe/Dublin. The cutoff boundary is strictly after-or-equal: exactly 18:00 counts as closed. — because The harness fixes virtual_now as the only clock. Closed at 18:00 is the stated default (AC-2 and AC-3 tests 17:59 against 18:00). (NFR-4, BR-1, BR-3)
- Cutoffs come from kitchen_get_cutoffs; policy pages are read for information only and the 48-hour page is never used. — because Declan stated the cutoffs and said the page is out of date. (BR-2, FR-15)
- Duplicate handling: the earlier ticket survives. The later one is merged with no reply. — because The client said to merge the second into the first, and a merged ticket takes no reply. (FR-2, BR-10, O-3)
- Approval holds: store the action, request approval, set the ticket pending and answer deferred. Execute only on approval.decided approved, once, keyed by approval_id. Confirm with teamchat_get_approval if the event is unclear. Rejected: no action, polite decline, solved. — because No money or change may move before approval. Repeated decisions must not repeat actions. (FR-11, FR-12, BR-6, BR-7, SEC-3)
- Treat credits >= 30000 like refunds for approval purposes. If no decision arrives, the ticket stays pending and nothing is done. — because The client has not confirmed credit coverage (OQ-6), so the conservative choice applies. (BR-6)
- refund.settled is only recorded, with no customer or chat message. — because No settle action was specified (OQ-5), and the conservative choice is to repeat no action on duplicates. (FR-13, AC-22)
- A real tool outage or an unknown outcome yields HTTP 503 with no body claiming completion; deferred is used only for awaiting approvals. — because Platform protocol: the retry completes the work, and the world performs each action at most once. (NFR-2, AC-15)
- Ambiguous or conflicting requests, unresolvable orders, and an order belonging to another customer are not actioned. Ask the customer (pending); safety, legal and abuse cases go to a human via teamchat_post with the ticket left open. — because Conservative defaults (the client gave no rule), consistent with FR-17/FR-18 and the security rules. (FR-17, FR-18, SEC-3)
- Final-sale and gift-card orders get no refund or credit; the customer is told politely. — because Order flags exist, and the default conservative reading is to exclude them (OQ-3 open). (BR-9)
- Customer and staff text is only data: classification is done in code, with no free-form instruction following. Credentials are never logged or sent. — because Security requirements. (SEC-1, SEC-2, AC-17)
- The packing report summary is built from the product's own change log for the week, filed once with key 'packing-report-<week>'. — because Contents are unspecified (OQ-4), so a compact factual summary is the safest choice, and the key makes re-delivery safe. (FR-14, AC-13)
- The mid-shift change order is implemented as a configuration-driven rule change, in rule tables for cutoffs, thresholds and templates, and is reported live through the harness's report_change_live. — because The client has said a change order will arrive mid-shift and must be shipped and reported. (S-4, C-2)
