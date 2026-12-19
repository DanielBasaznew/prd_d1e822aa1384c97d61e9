// Reply templates: short, warm, signed (FR-10, BR-11). No tokens or internal data.
import { render } from "./config.js";

const money = (m) => `€${(m / 100).toFixed(2)}`;
const lateNote = (a, what) => (a.after_cutoff ? ` The cutoff for your next box has passed, so this applies from the following week's box (${a.week}).` : ` It applies to your box for ${a.week}.`) || what;

const DONE = {
  skip: (a) => `Hi! Your box is skipped.${lateNote(a)}`,
  pause: (a) => `Hi! Your subscription is paused until ${a.until_week}.${a.after_cutoff ? " The cutoff for your next box has passed, so the pause starts from the following week's box." : ""}`,
  cancel: (a) => `Hi! Your subscription is cancelled.${a.after_cutoff ? ` The cutoff for your next box has passed, so it applies from the following week's box (${a.week}).` : ""} We're sorry to see you go.`,
  swap: (a) => `Hi! We've swapped your meal to ${a.meal}.${lateNote(a)}`,
  address: (a) => `Hi! We've updated your delivery address.${a.after_cutoff ? ` The cutoff for your next box has passed, so it applies from the following week's box (${a.week}).` : ` It applies to your box for ${a.week}.`}`,
  missing: (a) => `Hi, we're so sorry about the missing item. We've refunded ${money(a.amount)} to your card; it can take a few days to show.`,
  spoiled: (a) => `Hi, we're so sorry about that. We've added ${money(a.amount)} of store credit to your account.`,
};

const TEXT = {
  swap_refused: () => "Hi! We're sorry, we can't swap to that meal because it may contain an allergen declared on your subscription (or we can't confirm its allergens). Please pick another meal and we'll gladly help.",
  need_photo: () => "Sorry about that. Could you send us a photo of the item so we can sort it out?",
  declined_sale: () => "Hi, thanks for getting in touch. Sadly refunds and credits aren't available for final-sale or gift-card orders, so we can't offer one here. We're happy to help with anything else.",
  nothing_to_refund: () => "Hi, thanks for letting us know. This order has already been refunded in full, so there is nothing further we can send. Please reply if something looks wrong.",
  clarify: () => "Hi, thanks for your message. We want to get this right: could you tell us exactly what you'd like us to do (and which order or box it is for)?",
  clarify_missing: (a) => `Hi, thanks for your message. Could you tell us ${a.need}? Then we'll sort it right away.`,
  handoff: () => "Hi, thanks for your message. We've passed this to a teammate who will look into it and get back to you shortly.",
  awaiting_approval: () => "Hi, thanks for your message. We've asked a colleague to approve this and will update you as soon as we hear back.",
  rejected: () => "Hi, thanks for your patience. After checking, we're unable to go ahead with this request. Please reply if you'd like to talk it through.",
};

export function replyText(kind, action = {}) {
  const body = (DONE[kind] ?? TEXT[kind])(action);
  return render(body);
}
export const isDoneKind = (k) => k in DONE;
