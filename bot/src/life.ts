// Life OS for the ABD bot – v2.0.0 (5 Nov 2026)
// Same routine rules as the ABCD Planner page (My day tab). Data lives in public.life_store.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export const AREA_ICON: Record<string, string> = {
  office: "🏛", abd: "💼", learn: "📚", health: "💪", family: "👨‍👩‍👧", fin: "💰", self: "🧭", rest: "☕",
};
export const DEF = {
  work: ["06:00-06:15|health|Wake up, water, freshen up|A glass of water before the phone",
    "06:15-06:45|health|Exercise or brisk walk|30 minutes. Yoga indoors on rainy days",
    "06:45-07:30|learn|Learning block|Today: {track}",
    "07:30-08:30|family|Family morning|Children ready, breakfast together",
    "08:30-09:00|self|Plan the day|Set the top 3, check the calendar and office follow-ups",
    "09:00-10:00|rest|Get ready and commute|",
    "10:00-17:30|office|Collector's Office, Election Cell|Lunch around 1:30 pm. Staying late? Tap \"Late at office\" above",
    "17:30-18:15|rest|Commute and tea break|No work calls",
    "18:15-19:15|family|Family time|Homework with the children, time with the family",
    "19:15-21:00|abd|ABD Innovations work|Today's planner tasks are listed here",
    "21:00-21:45|family|Dinner with family|Phone away",
    "21:45-22:00|fin|Daily review and money log|Tick the day, log spends, write one line",
    "22:00-22:45|abd|AIH posting check and tomorrow's topics|Light work only",
    "22:45-23:30|health|Wind down|Reading. No screens after 11 pm",
    "23:30-06:00|health|Sleep|"],
  off: ["06:00-06:15|health|Wake up, water, freshen up|",
    "06:15-07:00|health|Exercise, longer session|45 minutes",
    "07:00-08:30|learn|Deep learning block|Today: {track}. 90 minutes, build something small",
    "08:30-09:30|family|Breakfast with family|",
    "09:30-12:30|abd|ABD deep work|Biggest planner task first",
    "12:30-14:00|rest|Lunch and rest|",
    "14:00-17:00|family|Family, outing or home work|Groceries, bills, repairs, visits",
    "17:00-19:00|abd|ABD work block 2|",
    "19:00-21:00|family|Family evening|",
    "21:00-21:45|family|Dinner|",
    "21:45-22:30|self|Weekly review on Sunday, reading other days|Sunday: fill in the Reviews tab",
    "22:30-23:30|health|Wind down|",
    "23:30-06:00|health|Sleep|"],
  habits: [{ k: "water", n: "Water 3 L", a: "health" }, { k: "move", n: "Exercise 30 min", a: "health" }, { k: "learn", n: "Learn 45 min", a: "learn" },
    { k: "family", n: "1 hour family, no phone", a: "family" }, { k: "money", n: "Money logged", a: "fin" }, { k: "sleep", n: "In bed by 11:30", a: "health" }],
  tracks: [{ k: "python", n: "Python" }, { k: "sql", n: "SQL" }, { k: "english", n: "Spoken English" }, { k: "powerbi", n: "Power BI" },
    { k: "ai", n: "Agentic AI" }, { k: "hindi", n: "Spoken Hindi" }, { k: "cyber", n: "Cybersecurity" }],
  rotation: ["cyber", "python", "sql", "english", "powerbi", "ai", "hindi"],
  weeklyLearnMin: 420,
};
export const FIN_CATS: Record<string, [RegExp, string][]> = {
  expense: [[/grocer|household|veg|milk|kirana|rice/i, "Household & groceries"], [/school|fee|kid|child|educat|book|tuition/i, "Children & education"],
    [/medic|health|doctor|hospital|pharma|tablet/i, "Health & medicine"], [/fuel|petrol|diesel|bus|auto|travel|train|cab/i, "Transport & fuel"],
    [/bill|recharge|electric|current|wifi|internet|mobile|gas|dth|water/i, "Bills & recharge"], [/gift|family|function|wedding/i, "Family & gifts"],
    [/emi|loan/i, "Loan EMI"], [/credit|card/i, "Credit card bill"]],
  save: [[/sip|mutual|mf/i, "SIP / mutual fund"], [/insur|lic/i, "Insurance"], [/gold/i, "Gold"], [/ppf|nps/i, "PPF / NPS"]],
  income: [[/salary|pay/i, "Salary"], [/business|aih|ags|adyzio|affiliate|adsense/i, "Business income"]],
};

type Block = { s: string; e: string; a: string; t: string; note: string; k: string; skip?: boolean };
export const toMin = (t: string) => { const p = String(t).split(":"); return Number(p[0]) * 60 + (Number(p[1]) || 0); };
export const fromMin = (m: number) => { m = ((m % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };
export const t12 = (t: string) => { const m = toMin(t), h = Math.floor(m / 60) % 24; return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`; };
const span = (b: Block) => { const x = toMin(b.e) - toMin(b.s); return x <= 0 ? x + 1440 : x; };
export const dow = (d: string) => new Date(d + "T00:00:00Z").getUTCDay();
export const addDays = (s: string, n: number) => new Date(Date.parse(s + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
export function istNow() { const d = new Date(Date.now() + 5.5 * 3600_000); return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() }; }

function parseLine(l: string) {
  const [tm, a, t, note] = String(l).split("|").map((x) => (x || "").trim());
  const m = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(tm || "");
  if (!m || !t) return null;
  const p = (s: string) => s.padStart(5, "0");
  return { s: p(m[1]), e: p(m[2]), a: AREA_ICON[a] ? a : "self", t, note: note || "" };
}
export function lifeCfg(L: any) {
  L = L || {}; const r = L.routine || {};
  const arr = (x: any, d: any) => Array.isArray(x) && x.length ? x : d;
  return { work: arr(r.work, DEF.work), off: arr(r.off, DEF.off), habits: arr(L.habits, DEF.habits), tracks: arr(L.tracks, DEF.tracks),
    rotation: Array.isArray(L.rotation) && L.rotation.length === 7 ? L.rotation : DEF.rotation, weeklyLearnMin: Number(L.weeklyLearnMin ?? DEF.weeklyLearnMin) };
}
export const trackName = (L: any, k: string) => lifeCfg(L).tracks.find((t: any) => t.k === k)?.n || k;
export const trackOf = (L: any, d: string) => lifeCfg(L).rotation[dow(d)];
export function defaultMode(d: string) { const w = dow(d); if (w === 0) return "off"; if (w === 6 && Math.ceil(Number(d.slice(8, 10)) / 7) === 2) return "holiday"; return "work"; }
export function dayPlan(L: any, D: any, d: string) {
  D = D || {}; const C = lifeCfg(L), mode = D.office?.mode || defaultMode(d), offDay = mode !== "work" && mode !== "late";
  const blocks: Block[] = (offDay ? C.off : C.work).map(parseLine).filter(Boolean).map((b: any) =>
    Object.assign(b, { k: b.s.replace(":", "") + b.a, note: b.note.replace("{track}", trackName(L, trackOf(L, d))) }));
  if (mode === "late") {
    const ob = blocks.find((b) => b.a === "office");
    if (ob) {
      const oldEnd = toMin(ob.e), end = D.office?.end || "20:00", resume = toMin(end) + 30; ob.e = end;
      ob.note = "Late day: office until " + t12(end) + ".";
      for (const b of blocks) {
        if (b === ob || toMin(b.s) < oldEnd) continue;
        const s = toMin(b.s); let e = toMin(b.e); if (e <= s) e += 1440;
        if (e <= resume) b.skip = true; else if (s < resume) b.s = fromMin(resume);
      }
    }
  }
  return { mode, blocks };
}
export const checkable = (b: Block) => b.a !== "rest" && !b.skip && toMin(b.e) > toMin(b.s);
export function dayScore(L: any, D: any, d: string) {
  D = D || {}; const bl = dayPlan(L, D, d).blocks.filter(checkable), hb = lifeCfg(L).habits;
  const done = bl.filter((b) => D.blocks?.[b.k]).length + hb.filter((h: any) => D.habits?.[h.k]).length, tot = bl.length + hb.length;
  return { done, tot, pct: tot ? Math.round(done / tot * 100) : 0 };
}
export function nextOcc(dt: string, rep: string, from: string): string | null {
  if (!dt) return null;
  if (rep === "yearly") { let c = from.slice(0, 4) + dt.slice(4); if (c < from) c = (Number(from.slice(0, 4)) + 1) + dt.slice(4); return c; }
  if (rep === "monthly") {
    const day = Number(dt.slice(8, 10));
    for (let i = 0; i < 2; i++) {
      const x = new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1 + i, 1)), yy = x.getUTCFullYear(), mm = x.getUTCMonth() + 1;
      const n = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      const c = `${yy}-${String(mm).padStart(2, "0")}-${String(Math.min(day, n)).padStart(2, "0")}`; if (c >= from) return c;
    }
    return null;
  }
  return dt >= from ? dt : null;
}
export function finCat(type: string, text: string) {
  for (const [re, c] of FIN_CATS[type] || []) if (re.test(text)) return c;
  return type === "expense" ? "Other" : type === "save" ? "Savings" : "Other income";
}

// ---------- store ----------
export async function loadLife(db: SupabaseClient, days = 14) {
  const { date } = istNow();
  const since = addDays(date, -days);
  const { data } = await db.from("life_store").select("path,coll,data").in("coll", ["life", "days", "dates", "office", "fin", "goals", "sent"]);
  const S: any = { life: null, days: {}, dates: [], office: [], fin: [], goals: [], sent: {} };
  for (const r of data ?? []) {
    const id = r.path.split("/")[1];
    if (r.coll === "life" && id === "main") S.life = r.data;
    else if (r.coll === "days") { if (id >= since) S.days[id] = r.data; }
    else if (r.coll === "sent") { if (id >= since) S.sent[id] = r.data; }
    else S[r.coll].push({ id, ...r.data });
  }
  return S;
}
export async function patch(db: SupabaseClient, path: string, p: Record<string, unknown>) {
  const { data, error } = await db.rpc("life_patch", { p_path: path, p_patch: p });
  if (error) throw new Error(error.message);
  return data;
}
export async function addDoc(db: SupabaseClient, coll: string, p: Record<string, unknown>) {
  const id = "tg" + crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  await patch(db, `${coll}/${id}`, { at: new Date().toISOString(), by: "telegram", ...p });
  return id;
}

// ---------- recommendations (rule based, free) ----------
export function recommend(S: any, today: string, plannerOverdue: number) {
  const L = S.life, out: string[] = [];
  const last = (n: number) => [...Array(n)].map((_, i) => addDays(today, -1 - i));
  // only days that were actually tracked count, so a new user is not flooded
  const missed = (k: string, n: number) => last(n).filter((d) => S.days[d] && !S.days[d]?.habits?.[k]).length;
  if (missed("move", 3) >= 2) out.push("💪 Exercise missed on 2 of the last 3 days. Do the 15-minute version today rather than skipping again.");
  const y = addDays(today, -1);
  if (S.days[y]) { const sc = dayScore(L, S.days[y], y); if (sc.pct < 50) out.push(`📉 Yesterday's day score was ${sc.pct}%. Keep today light: finish the top 3, let the rest move.`); }
  // learning pace this ISO week
  const wd = (dow(today) + 6) % 7, ws = addDays(today, -wd);
  let mins = 0; for (let i = 0; i < wd; i++) { const D = S.days[addDays(ws, i)]; for (const v of Object.values(D?.learn || {})) mins += Number(v) || 0; }
  const target = lifeCfg(L).weeklyLearnMin, due = Math.round(target * wd / 7);
  const tracked = [...Array(wd)].some((_, i) => S.days[addDays(ws, i)]);
  if (wd >= 2 && tracked && mins < due - 30) out.push(`📚 Learning is ${due - mins} min behind this week's pace (${mins} of ${due}). Add 20 minutes to tonight's reading slot.`);
  const sl = last(5).map((d) => Number(S.days[d]?.sleepH)).filter((x) => x > 0);
  if (sl.length >= 3 && sl.reduce((a, b) => a + b, 0) / sl.length < 6.3) out.push("😴 Average sleep is under 6.5 h. Aim to be in bed by 11 pm tonight.");
  if (plannerOverdue > 3) out.push(`⏳ ${plannerOverdue} tasks are overdue. Pick 2 to finish today and give the rest new dates.`);
  if (missed("family", 3) >= 2) out.push("👨‍👩‍👧 The family hour was missed on 2 of the last 3 days. Keep 6:15 to 7:15 pm phone-free today.");
  if (dow(today) === 0) out.push("🗓 It's Sunday: do the weekly review tonight (Reviews tab, about 15 minutes).");
  if (addDays(today, 1).slice(8) === "01") out.push("🗓 Last day of the month: do the monthly review and log the remaining spends.");
  return out.slice(0, 4);
}
