// Quick money entry, /balance, /week, /month and the Sunday summary – v1.0.0 (Phase 3, 1 Jan 2027)
// Rules: card bill payments and transfers are never spending; EMIs are counted once; Family accounts stay separate;
// accounts are shown by name and the last 4 digits only.
import * as Life from "./life.ts";
import * as Fin from "./finance.ts";

type Acc = { id: string; name: string; kind: string; last4?: string; owner?: string; grp?: string; aliases?: string | string[]; active?: boolean };
const { esc, inr } = Fin;
const GENERIC = new Set(["bank", "card", "current", "rupay", "visa", "mastercard", "the", "of", "in", "and", "adithya", "services", "center", "centre", "internet", "online", "csc", "salary"]);
const STORES: [RegExp, string][] = [[/\b(amazon|amzn)\b/i, "Amazon"], [/\b(flipkart|fk)\b/i, "Flipkart"], [/\b(local|shop nearby|kirana)\b/i, "Local"]];
const SOURCES: [RegExp, string][] = [[/\b(salary|pay ?slip)\b/i, "Salary"], [/\b(service|services|csc|online work)\b/i, "Service"], [/\b(shop|xerox|sale)\b/i, "Shop"]];
const STORE_WORDS = new Set(["amazon", "flipkart"]);
const VERB = /^(spent|spend|paid|pay|bought|got|received|recd|earned|income|transfer(?:red)?|moved|sent)\b/i;

export const accLabel = (a?: Acc | null) => a ? esc(a.name) + (a.last4 ? " ••" + esc(String(a.last4).slice(-4)) : "") : "No account";

export async function accounts(db: any): Promise<Acc[]> {
  const { data } = await db.from("life_store").select("path,data").eq("coll", "accounts");
  return (data ?? []).map((r: any) => ({ id: r.path.split("/")[1], ...r.data })).filter((a: Acc) => a.active !== false);
}

function tokensOf(a: Acc): Set<string> {
  const t = new Set<string>();
  const add = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !GENERIC.has(w)).forEach(w => t.add(w));
  add(a.name || ""); t.add(a.id.toLowerCase());
  if (a.last4) t.add(String(a.last4));
  if (a.owner && a.owner !== "Adithya") add(a.owner);
  if (a.owner === "Mother") ["mom", "amma", "mother"].forEach(w => t.add(w));
  if (a.owner === "Wife") t.add("wife");
  if (a.kind === "cash") ["cash", "hand"].forEach(w => t.add(w));
  for (const x of [a.aliases].flat()) if (x) add(String(x));
  return t;
}

// Score every usable account against the words; card/bank words break ties.
export function pick(words: string[], accs: Acc[], hint?: "card" | "bank") {
  const W = words.map(w => w.toLowerCase());
  const scored = accs.filter(a => a.kind !== "loan").map(a => {
    const t = tokensOf(a); let s = 0, st = 0; const used: number[] = [], stUsed: number[] = [];
    // store words (amazon, flipkart) only help an account that is also named another way
    W.forEach((w, i) => { if (!t.has(w)) return; if (STORE_WORDS.has(w)) { st += 0.5; stUsed.push(i); } else { s++; used.push(i); } });
    if (s) { s += st; used.push(...stUsed); }
    if (s && hint && a.kind === hint) s += 0.5;
    return { a, s, used };
  }).filter(x => x.s > 0).sort((x, y) => y.s - x.s);
  if (!scored.length) return { acc: null, options: [] as Acc[], used: [] as number[] };
  let top = scored.filter(x => x.s === scored[0].s);
  if (top.length > 1) { const own = top.filter(x => x.a.grp !== "family"); if (own.length) top = own; } // family only when named
  return top.length === 1 ? { acc: top[0].a, options: [], used: top[0].used } : { acc: null, options: top.map(x => x.a), used: top[0].used };
}

export type Draft = { type: "expense" | "income" | "transfer"; amount: number; date: string; account?: string; toAccount?: string; cat?: string; store?: string; source?: string; note: string; ask?: "account" | "toAccount"; options?: string[] };

export function parse(text: string, accs: Acc[], today: string): Draft | null {
  const t = text.trim().replace(/\s+/g, " ");
  const vm = t.match(VERB); if (!vm) return null;
  const verb = vm[1].toLowerCase();
  const am = t.match(/(?:₹|rs\.?\s*)?(\d[\d,]*(?:\.\d{1,2})?)\s*(k)?\b/i); if (!am) return null;
  let amount = Number(am[1].replace(/,/g, "")); if (am[2]) amount *= 1000;
  if (!(amount > 0) || amount > 1e8) return null;
  let rest = (t.slice(vm[0].length, am.index) + " " + t.slice((am.index ?? 0) + am[0].length)).trim();
  let date = today;
  if (/\byesterday\b/i.test(rest)) { date = Life.addDays(today, -1); rest = rest.replace(/\byesterday\b/i, " "); }
  const dm = rest.match(/\bon (\d{1,2})[\/.-](\d{1,2})\b/i);
  if (dm) { const d = `${today.slice(0, 4)}-${dm[2].padStart(2, "0")}-${dm[1].padStart(2, "0")}`; if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d)) date = d > today ? `${Number(today.slice(0, 4)) - 1}${d.slice(4)}` : d; rest = rest.replace(dm[0], " "); }

  const isTransfer = /^(transfer|moved|sent)/.test(verb) || (/^(paid|pay)$/.test(verb) && /\bfrom\b/i.test(rest));
  if (isTransfer) {
    const m = rest.match(/^(.*?)\bfrom\b(.*?)(?:\bto\b(.*))?$/i);
    let toPart = m ? (m[3] ?? m[1]) : rest, fromPart = m ? m[2] : "";
    if (m && m[3] === undefined) toPart = m[1]; // "paid 5000 hdfc card from sbi"
    const tw = toPart.split(/\s+/).filter(Boolean), fw = fromPart.split(/\s+/).filter(Boolean);
    const to = pick(tw, accs, /\bcard\b/i.test(toPart) ? "card" : /\bbank\b/i.test(toPart) ? "bank" : undefined);
    const fr = pick(fw, accs, /\bcard\b/i.test(fromPart) ? "card" : "bank");
    const d: Draft = { type: "transfer", amount, date, note: "", account: fr.acc?.id, toAccount: to.acc?.id };
    const toAcc = accs.find(a => a.id === d.toAccount);
    d.cat = toAcc?.kind === "card" ? "Card bill payment" : "Transfer";
    d.note = [...tw.filter((_, i) => !to.used.includes(i)), ...fw.filter((_, i) => !fr.used.includes(i))].filter(w => !/^(card|bank|to|bill|a\/c|ac)$/i.test(w)).join(" ");
    if (!d.account) { d.ask = "account"; d.options = (fr.options.length ? fr.options : accs.filter(a => a.kind !== "loan" && a.kind !== "card")).map(a => a.id); }
    else if (!d.toAccount) { d.ask = "toAccount"; d.options = (to.options.length ? to.options : accs.filter(a => a.kind !== "loan" && a.id !== d.account)).map(a => a.id); }
    return d;
  }
  const type = /^(got|received|recd|earned|income)$/.test(verb) ? "income" : "expense";
  const words = rest.replace(/\b(from|in|into|via|using|by|with|on|for|to)\b/gi, " ").split(/\s+/).filter(Boolean);
  const p = pick(words, accs, /\bcard\b/i.test(rest) ? "card" : /\bbank\b/i.test(rest) ? "bank" : undefined);
  const noteWords = words.filter((w, i) => !p.used.includes(i) && !/^(card|bank)$/i.test(w));
  const note = noteWords.join(" ");
  const d: Draft = { type, amount, date, note, account: p.acc?.id };
  if (type === "expense") {
    d.store = (STORES.find(([re]) => re.test(rest)) || [, "Local"])[1] as string;
    d.cat = Life.finCat("expense", note);
    if (/EMI|Credit card/.test(d.cat)) d.cat = "Other"; // EMIs use /emi, card bills are transfers
  } else {
    d.source = (SOURCES.find(([re]) => re.test(note)) || [, "Other"])[1] as string;
    d.cat = "Income";
  }
  if (!d.account) { d.ask = "account"; d.options = (p.options.length ? p.options : accs.filter(a => a.kind !== "loan" && (type === "income" ? a.kind !== "card" : true))).map(a => a.id); }
  return d;
}

export function describe(d: Draft, accs: Acc[]) {
  const A = (id?: string) => accLabel(accs.find(a => a.id === id));
  if (d.type === "transfer") return `🔁 <b>${inr(d.amount)}</b> ${A(d.account)} → ${A(d.toAccount)}${d.cat === "Card bill payment" ? " (card bill, not spending)" : ""}`;
  if (d.type === "income") return `➕ <b>${inr(d.amount)}</b> into ${A(d.account)} · ${esc(d.source)}${d.note ? " · " + esc(d.note) : ""}`;
  return `➖ <b>${inr(d.amount)}</b> from ${A(d.account)} · ${esc(d.cat)} · ${esc(d.store)}${d.note ? " · " + esc(d.note) : ""}`;
}

export function askButtons(draftId: string, d: Draft, accs: Acc[]) {
  const opts = (d.options || []).map(id => accs.find(a => a.id === id)).filter(Boolean) as Acc[];
  const rows: any[] = [];
  for (let i = 0; i < opts.length && i < 16; i += 2) rows.push(opts.slice(i, i + 2).map(a => ({ text: (a.name + (a.last4 ? " ••" + a.last4 : "")).slice(0, 30), callback_data: `qa:${draftId}:${a.id}` })));
  rows.push([{ text: "✖ Cancel", callback_data: `qa:${draftId}:-` }]);
  return rows;
}

export async function save(db: any, d: Draft) {
  const { ask: _a, options: _o, ...e } = d as any;
  if (!e.note) delete e.note;
  return await Life.addDoc(db, "fin", e);
}

export async function balanceLine(db: any, ids: (string | undefined)[]) {
  const { data } = await db.rpc("abd_accounts", { p: {} });
  const out: string[] = [];
  for (const id of ids.filter(Boolean)) {
    const a = (data?.accounts || []).find((x: any) => x.id === id); if (!a) continue;
    if (a.kind === "card") { const g = (data.groups || []).find((x: any) => x.id === (a.limitGroup || a.id)); out.push(`${accLabel(a)}: used ${inr(a.balance)}${g ? ` · available ${inr(g.available)}` : ""}`); }
    else out.push(`${accLabel(a)}: ${a.balance == null ? "balance not set (add the opening balance in the app)" : inr(a.balance)}`);
  }
  return out.join("\n");
}

export async function balanceText(db: any) {
  const { data: M, error } = await db.rpc("abd_accounts", { p: {} });
  if (error) throw new Error(error.message);
  const A = M.accounts || [], T = M.totals || {}, D = M.debt || {};
  const sec = (title: string, list: any[], f: (a: any) => string) => list.length ? `<b>${title}</b>\n` + list.map(f).join("\n") : "";
  const bal = (a: any) => `${accLabel(a)}: ${a.balance == null ? "not set" : inr(a.balance)}`;
  const grpShared = (M.groups || []).filter((g: any) => A.filter((a: any) => a.limitGroup === g.id).length > 1);
  return [
    `🏦 <b>Balances</b> · ${Fin.esc(M.asOf || "")}`,
    `Bank + cash: <b>${inr(T.bankCash)}</b>${+T.notSet ? ` (${T.notSet} not set)` : ""}`,
    sec("Bank and cash", A.filter((a: any) => (a.kind === "bank" || a.kind === "cash") && a.grp !== "family"), bal),
    sec("Cards", A.filter((a: any) => a.kind === "card"), (a: any) => `${accLabel(a)}: used ${inr(a.balance)}${a.available != null ? ` · available ${inr(a.available)}` : ""}${+a.loanPart ? ` · loan part ${inr(a.loanPart)}` : ""}`)
      + (grpShared.length ? "\n" + grpShared.map((g: any) => `Shared ${esc(g.id)}: available <b>${inr(g.available)}</b> of ${inr(g.limit)} · loan part ${inr(g.loanPart)} · purchases ${inr(g.purchasesPart)}`).join("\n") : ""),
    `Card outstanding ${inr(T.cardUsed)} = loan part ${inr(T.cardLoanPart)} + purchases ${inr(T.cardPurchases)}`,
    `Loans left ${inr(D.loans)} · total debt (counted once) <b>${inr(D.total)}</b>`,
    sec("👪 Family", A.filter((a: any) => (a.kind === "bank" || a.kind === "cash") && a.grp === "family"), bal),
  ].filter(Boolean).join("\n\n");
}

// Same rules as the app dashboard
export function period(mode: "week" | "month", off: number, today: string) {
  if (mode === "week") { const dow = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7, from = Life.addDays(today, -dow + 7 * off); return { from, to: Life.addDays(from, 6) }; }
  const t = new Date(today.slice(0, 7) + "-01T00:00:00Z"); t.setUTCMonth(t.getUTCMonth() + off); const from = t.toISOString().slice(0, 10); t.setUTCMonth(t.getUTCMonth() + 1);
  return { from, to: Life.addDays(t.toISOString().slice(0, 10), -1) };
}
export function sumUp(list: any[], fam: Set<string>) {
  const r: any = { inc: 0, exp: 0, emi: 0, famIn: 0, famOut: 0, byCat: {}, bySrc: {} }, add = (o: any, k: string, v: number) => { o[k] = (o[k] || 0) + v; };
  for (const x of list) {
    const a = Number(x.amount) || 0, f = x.account && fam.has(x.account);
    if (x.type === "income" || x.type === "shop_sale") { if (f) { r.famIn += a; continue; } r.inc += a; add(r.bySrc, x.source || (x.type === "shop_sale" ? "Shop" : x.cat || "Other"), a); }
    else if (x.type === "expense" || x.type === "shop_exp") { if (f) { r.famOut += a; continue; } r.exp += a; add(r.byCat, x.cat || "Other", a); }
    else if (x.type === "emi") r.emi += a;
  }
  r.net = r.inc - r.exp - r.emi; return r;
}
async function finBetween(db: any, from: string, to: string) {
  const { data } = await db.from("life_store").select("path,data").eq("coll", "fin").gte("data->>date", from).lte("data->>date", to).limit(5000);
  return (data ?? []).map((r: any) => ({ id: r.path.split("/")[1], ...r.data }));
}
const chg = (now: number, prev: number, goodUp: boolean) => { const d = now - prev; if (!d) return ""; const pct = prev ? Math.round(Math.abs(d) / Math.abs(prev) * 100) : null; return ` ${(goodUp ? d > 0 : d < 0) ? "🟢" : "🔴"}${d > 0 ? "▲" : "▼"}${inr(Math.abs(d))}${pct != null ? ` ${pct}%` : ""}`; };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dm = (s: string) => `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1]}`;

export async function periodText(db: any, mode: "week" | "month", today: string, off = 0) {
  const p = period(mode, off, today), pp = period(mode, off - 1, today);
  const accs = await accounts(db), fam = new Set(accs.filter(a => a.grp === "family").map(a => a.id));
  const all = await finBetween(db, pp.from, p.to);
  const R = sumUp(all.filter((x: any) => x.date >= p.from), fam), P = sumUp(all.filter((x: any) => x.date <= pp.to), fam);
  const top = (o: any) => Object.entries(o).sort((a: any, b: any) => b[1] - a[1]).slice(0, 5).map(([k, v]: any) => `• ${esc(k)} ${inr(v)}`).join("\n");
  return [
    `📊 <b>${mode === "week" ? "This week" : "This month"}</b> · ${dm(p.from)} – ${dm(p.to)}`,
    `➕ Income ${inr(R.inc)}${chg(R.inc, P.inc, true)}`,
    `➖ Spending ${inr(R.exp)}${chg(R.exp, P.exp, false)}`,
    `🏦 EMIs paid ${inr(R.emi)}${chg(R.emi, P.emi, false)}`,
    `${R.net < 0 ? "🔴" : "🟢"} Net <b>${inr(R.net)}</b>${chg(R.net, P.net, true)}`,
    Object.keys(R.byCat).length ? `<b>Top spending</b>\n${top(R.byCat)}` : "",
    Object.keys(R.bySrc).length ? `<b>Income by source</b>\n${top(R.bySrc)}` : "",
    R.famIn || R.famOut ? `👪 Family accounts: in ${inr(R.famIn)} · out ${inr(R.famOut)}` : "",
    `<i>Arrows compare with the previous ${mode}. Card bills and transfers are not spending.</i>`,
  ].filter(Boolean).join("\n");
}

export async function weeklySummary(db: any, today: string) {
  const F = await Fin.overview(db), to = Life.addDays(today, 7);
  const next = (F.checklist || []).filter((i: any) => i.state !== "paid" && i.dueDate && i.dueDate <= to).sort((a: any, b: any) => a.dueDate.localeCompare(b.dueDate));
  return `🗓 <b>Sunday money summary</b>\n\n` + await periodText(db, "week", today) +
    `\n\n<b>Due in the next 7 days</b>\n` + (next.map((i: any) => `${i.dueDate < today ? "❗" : "⏳"} ${dm(i.dueDate)} ${esc(i.name)} ${inr(Math.max(i.amount - (i.paid || 0), 0) || i.amount)}`).join("\n") || "Nothing with a date.") + `\n\n/balance · /month`;
}

export const HELP = `<b>Quick money entry</b> (no slash needed)
spent 500 fuel sbi · spent 1200 amazon icici amazon
got 2000 service cash · got 21000 salary sbi
paid 5000 hdfc card from sbi (card bill = transfer)
transfer 1000 from sbi to cash · add "yesterday" for yesterday
/balance · /week · /month`;
