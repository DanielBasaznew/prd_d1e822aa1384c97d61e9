// Config-driven rule table (BR-1, BR-6, BR-7, BR-11, S-4, C-2).
// The mid-shift change order is applied by editing this table only.
export const RULES = {
  fallbackTz: "Europe/Dublin",
  // delivery day -> cutoff (local weekday 0=Sun..6=Sat, hour, minute) (BR-1, BR-3: exactly at cutoff = closed)
  cutoffs: {
    tuesday: { day: 0, hour: 18, minute: 0 },
    thursday: { day: 2, hour: 18, minute: 0 },
    saturday: { day: 4, hour: 18, minute: 0 },
  },
  thresholds: {
    approvalMinor: 30000, // BR-6: refunds (and credits) >= this need #accounts approval
    accountsChannel: "#accounts",
    officeChannel: "#office-orders", // BR-7
    officePrefix: "office-",
    supportChannel: "#support",
  },
  retry: { attempts: 3, delayMs: 20 }, // NFR-2
  packingSummaryMax: 2000,
  signature: "The Larkspur Pantry team", // BR-11
  templates: {
    skipped: "Hi, your box for {week} is skipped.",
    needPhoto: "Sorry about that. Could you send us a photo of the item so we can sort it out?",
  },
};

export function render(template, vars = {}) {
  const body = String(template).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
  return `${body}\n\n${RULES.signature}`;
}
