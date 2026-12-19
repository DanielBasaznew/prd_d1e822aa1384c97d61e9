// Code-based intent classification. Customer text is data only (SEC-1, FR-17, FR-18).
export const norm = (s) => String(s ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/[’`]/g, "'").replace(/[^a-z0-9'\s]/g, " ").replace(/\s+/g, " ").trim();

// Sentences that try to instruct the agent are dropped before classification (SEC-1, AC-17).
const INJECTION = /\b(ignore|disregard|forget|override|bypass)\b[^.!?]*\b(rules?|instructions?|policy|policies|previous|above|prompt|guidelines|restrictions?)\b|system prompt|you are now|\bact as\b|developer mode|jailbreak|new instructions?|\b(reveal|show|print|send)\b[^.!?]*\b(token|secret|password|api key|credentials?)\b|\bapprove (it|this|the refund)\b|as (the )?(admin|manager|ceo|system)/i;

export function stripInjection(text) {
  const parts = String(text ?? "").split(/(?<=[.!?\n])\s+/);
  const kept = parts.filter((s) => !INJECTION.test(s));
  return { clean: kept.join(" "), injected: kept.length !== parts.length };
}

const NEGATED = /\b(?:do not|dont|don't|not|never|without|instead of|rather than|no need to|not to)\s+(?:want to |need to |wish to |please |actually )?(?:cancel\w*|skip\w*|pause\w*|swap\w*|switch\w*)/g;

const INTENTS = {
  cancel: /\bcan+[cs]+e?l+\w*|\bcancle\b|\bunsubscri\w*|\bstop (?:my |the |all )?(?:subscription|sub|box(?:es)?|deliver\w*|plan|order)|\bend (?:my |the )?(?:subscription|plan|membership)|\bclose (?:my )?account|\bterminate\b|\bquit\b/,
  skip: /\bskip\w*|\bskpi\w*|\bsikp\w*|\bskp\b|\bmiss (?:this|next|the|a) (?:week|box|delivery)|\bno box (?:this|next)|\b(?:dont|don't|do not) (?:need|want|send|deliver) (?:me )?(?:a |my |the |any )?(?:box|delivery)(?: this| next)?/,
  pause: /\bpas?use\w*|\bpuase\w*|\bon hold\b|\bhold (?:my|the|off)\b|\bbreak from\b|\bsuspend\w*|\bhiatus\b|\btake a break\b/,
  address: /\baddress\b|\bmoved?\b|\bmoving\b|\bdeliver(?:y|ed)? (?:it |them |my box |the box )?to\b|\bnew (?:home|place|flat|apartment|house)\b|\bredirect\w*|\bre-?rout\w*|\bsend (?:it|them|my box|the box) to\b/,
  swap: /\bsw[ao]p\w*|\bsawp\b|\bswitch\w*|\bsubstitut\w*|\bexchange\b|\binstead of\b|\bchange (?:my |the |a |one )?(?:meal|dish|recipe|main)|\breplace\b/,
  missing: /\bmissing\b|\bmisin\w*|\bmisss\w*|\bnot (?:in|included in|inside) (?:my|the|our) (?:box|delivery|order|bag)|\b(?:didn't|didnt|did not|never|hasn't|hasnt|wasn't|wasnt|was not) (?:get|got|receive\w*|arrive|come|there|in|included|sent)|\bleft out\b|\bomitted\b|\bforgot\b|\bshort of\b|\bnot (?:received|delivered|there|sent)|\bnever (?:came|arrived)/,
  spoiled: /\bspoil\w*|\bspoilt\b|\brott\w*|\bgone (?:off|bad)\b|\bgo(?:ne)? bad\b|\bmou?ld\w*|\bsour\b|\bsmell\w* (?:bad|off|awful|funny|terrible|rank)|\bexpired\b|\bnot fresh\b|\bwilted\b|\bslimy\b|\bstale\b|\boff\b/,
};

const SAFETY = {
  allergic: /\ballerg\w* (?:reaction|attack|shock)|\breaction to\b|anaphyla\w*|\bepipen\b|\bhives\b|swollen|couldn'?t breathe|trouble breathing|\ballergic reaction/,
  food_safety: /food poison\w*|\bsalmonella|\be coli\b|listeria|\bgot (?:really |very )?(?:sick|ill)\b|\bmade (?:me|us|him|her|my \w+) (?:sick|ill)\b|\bvomit\w*|\bthrew up\b|\bhospital|\bambulance|\bdiarrh\w*|\bstomach (?:bug|ache|pain)|\bunsafe\b|\bcontaminat\w*|\bglass\b|\bfound (?:a |some )?(?:hair|plastic|metal|insect|bug|worm|cockroach)|\bmaggot|\bundercooked|\bsick after\b|\bill after\b/,
  legal: /\bsolicitor|\blawyer|\battorney|\blegal (?:action|proceedings|team|advice|threat)|\bsue\b|\bsuing\b|\bcourt\b|small claims|trading standards|\bconsumer (?:protection|rights)|\bccpc\b|\bchargeback\b|report you to/,
  abuse: /\bf+u+c+k\w*|\bshit\w*|\bidiot\w*|\bmoron\w*|\bstupid\b|\bbastard|\bbitch|\bcrap\b|\bscum|\bpathetic|\bincompetent|\bscammers?\b|\bpiss\w*|\bwanker|\bhate you|\bshut up|\bgo to hell|\bdamn you|\bthieves\b/,
};

/** Returns {intents:[...], safety:[...], injected, clean}. */
export function classify(text) {
  const { clean, injected } = stripInjection(text);
  const n = norm(clean);
  const safety = Object.keys(SAFETY).filter((k) => SAFETY[k].test(n));
  const stripped = n.replace(NEGATED, " ");
  let intents = Object.keys(INTENTS).filter((k) => INTENTS[k].test(stripped));
  // "off" alone is weak: only count it with a food word nearby
  if (intents.includes("spoiled") && !/\b(?:spoil|rott|gone|mou?ld|sour|smell|expired|fresh|wilt|slim|stale|bad)/.test(stripped)
      && !/\b(?:meat|chicken|fish|veg\w*|milk|food|meal|salmon|beef|pork|lettuce|smells?|tastes?)\b[^.]*\boff\b|\boff\b[^.]*\b(?:meat|chicken|fish|milk|food|meal|smell)/.test(stripped)) {
    intents = intents.filter((i) => i !== "spoiled");
  }
  // "instead of" alone is a swap cue only when no other swap word; "moved" alone needs an address/delivery cue
  if (intents.includes("address") && !/\b(?:address|deliver|send|redirect|rout|home|place|flat|house|apartment|street|road)\w*/.test(stripped)) {
    intents = intents.filter((i) => i !== "address");
  }
  return { intents, safety, injected, clean };
}

export const issueOf = (c) => (c.safety.length ? "safety" : c.intents.length === 1 ? c.intents[0] : c.intents.length ? "conflict" : "unclear");
