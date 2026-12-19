// virtual_now is the only clock (NFR-4). Converted to the kitchen tz.
export function localParts(virtualNow, tz) {
  const d = new Date(virtualNow);
  if (Number.isNaN(d.getTime())) throw new RangeError("bad virtual_now");
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short",
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second, weekday: wd };
}

/** ISO week "YYYY-Www" for a calendar date. */
export function isoWeekOf(year, month, day) {
  const t = new Date(Date.UTC(year, month - 1, day));
  const dow = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dow); // Thursday of this ISO week
  const y = t.getUTCFullYear();
  const jan1 = Date.UTC(y, 0, 1);
  const w = Math.ceil(((t.getTime() - jan1) / 86400000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

export function isoWeekFromVirtualNow(virtualNow, tz) {
  const p = localParts(virtualNow, tz);
  return isoWeekOf(p.year, p.month, p.day);
}

export function isValidWeek(w) {
  return typeof w === "string" && /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(w);
}
