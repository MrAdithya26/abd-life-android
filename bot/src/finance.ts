// Finance (loans, cards, EMIs, people, shop) for the ABD bot – v1.0.0 (1 Dec 2026)
// All numbers come from one database function, public.abd_finance(), so the bot, the Android app and the
// planner page always agree. Every write goes through public.abd_fin_add() or life_patch().
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export const VERSION = "1.0.0";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const inr = (n: unknown) => {
  const v = Math.round(Number(n) || 0);
  return (v < 0 ? "-₹" : "₹") + Math.abs(v).toLocaleString("en-IN");
};
const ym = (s: string | null | undefined) => (s ? `${MON[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}` : "–");
const dmy = (s: string | null | undefined) => (s ? `${Number(s.slice(8, 10))} ${MON[Number(s.slice(5, 7)) - 1]}` : "");
const addDays = (s: string, n: number) => new Date(Date.parse(s + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
const title = (s: string) => s.trim().replace(/\s+/g, " ").replace(/\b\p{L}/gu, (c) => c.toUpperCase()).slice(0, 60);

export type Reply = { text: string; kb?: unknown[][] };
type Ctx = { db: SupabaseClient; today: string };

// ---------- data ----------
export async function overview(db: SupabaseClient, month?: string) {
  const { data, error } = await db.rpc("abd_finance", { p: month ? { month } : {} });
  if (error) throw new Error("abd_finance: " + error.message);
  return data as any;
}
async function add(db: SupabaseClient, p: Record<string, unknown>) {
  const { data, error } = await db.rpc("abd_fin_add", { p: { ...p, by: "telegram" } });
  if (error) throw new Error(error.message);
  return (data as any)?.id as string;
}
function amountFirst(arg: string) {
  const m = arg.match(/^₹?\s*(\d+(?:[.,]\d{1,2})?)\s*k?\b\s*(.*)$/is);
  if (!m) return null;
  let a = Number(m[1].replace(",", "."));
  if (/^\d+(?:[.,]\d+)?\s*k\b/i.test(arg.replace(/^₹\s*/, ""))) a *= 1000;
  return { amount: a, rest: m[2].trim() };
}
function matchLoans(F: any, q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  const active = (F.loans as any[]).filter((l) => l.status === "active");
  const byId = active.filter((l) => l.id.toLowerCase() === s);
  if (byId.length) return byId;
  return active.filter((l) => String(l.lender).toLowerCase().includes(s) || String(l.type || "").toLowerCase().includes(s));
}
function matchCards(F: any, q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  const byId = (F.cards as any[]).filter((c) => c.id.toLowerCase() === s);
  if (byId.length) return byId;
  return (F.cards as any[]).filter((c) => String(c.name).toLowerCase().includes(s));
}
const stateIcon = (st: string) => (st === "paid" ? "✅" : st === "overdue" ? "❗" : "⏳");
export const payButton = (it: any, month: string) =>
  ({ text: `✅ Paid ${it.name} ${inr(Math.max(it.amount - it.paid, 0) || it.amount)}`.slice(0, 60), callback_data: `fp:${it.id}:${month}` });

// ---------- text blocks ----------
export function moneyText(F: any) {
  const t = F.totals, d = F.debt, b = F.burden, u = F.unpaid;
  const lines = [
    `💰 <b>Money · ${ym(F.month)}</b>`,
    `${t.left < 0 ? "🔴" : "🟢"} This month: <b>${t.left < 0 ? "short " + inr(-t.left) : inr(t.left) + " left"}</b>`,
    `   In ${inr(t.moneyIn)} (salary/other ${inr(t.income)}, shop ${inr(t.shopProfit)}) · Out ${inr(t.moneyOut)} (spends ${inr(t.expenses)}, EMIs/cards ${inr(t.emiPaid)})`,
    t.borrowed ? `   Borrowed this month: ${inr(t.borrowed)}` : "",
    `⏳ Still to pay this month: <b>${inr(u.amount)}</b> (${u.count} of ${u.of})`,
    `🏦 Total debt: <b>${inr(d.total)}</b> · loans ${inr(d.loans)} · cards ${inr(d.cards)}${d.people ? " · people " + inr(d.people) : ""}`,
    `📉 EMIs ${inr(b.emis)}/month = <b>${b.pct ?? "–"}%</b> of income ${inr(b.income)}`,
    `🎯 EMIs fall below income: <b>${ym(b.dropsBelowIncome)}</b> · last EMI: ${ym(b.debtFree)}${(b.openEnded || []).length ? ` (+ ${b.openEnded.join(", ")} with no end date yet)` : ""}`,
    d.othersOweYou ? `🤝 Others owe you: ${inr(d.othersOweYou)}` : "",
  ];
  return lines.filter(Boolean).join("\n");
}
export function dueText(F: any) {
  const rows = (F.checklist as any[]).map((it) =>
    `${stateIcon(it.state)} <code>${String(it.dueDay ?? "–").padStart(2)}</code> ${esc(it.name)} <code>${it.id}</code> ${inr(it.amount)}${it.paid > 0 && it.state !== "paid" ? ` (paid ${inr(it.paid)})` : ""}`);
  return `📋 <b>EMIs & card bills · ${ym(F.month)}</b>\n${rows.join("\n") || "Nothing due."}\n\nUnpaid: <b>${inr(F.unpaid.amount)}</b>. Tap a button after paying, or send <code>/emi L07</code>.`;
}
export function dueButtons(F: any) {
  return (F.checklist as any[]).filter((it) => it.state !== "paid").slice(0, 12).map((it) => [payButton(it, F.month)]);
}
export function debtText(F: any) {
  const loans = (F.loans as any[]).filter((l) => l.status === "active").map((l) =>
    `<code>${l.id}</code> ${esc(l.lender)} · ${inr(l.principalLeft)} left${l.left != null ? ` · ${l.left} EMIs · ends ${ym(l.endMonth)}` : " · no end date"}${l.ratePa ? ` · ${l.ratePa}%` : ""}`);
  const cards = (F.cards as any[]).map((c) => `<code>${c.id}</code> ${esc(c.name)} · ${inr(c.outstanding)}${c.minDue ? ` · min ${inr(c.minDue)}` : ""}${c.dueDay ? ` · due ${c.dueDay}th` : ""}`);
  const people = (F.people as any[]).filter((p) => p.youOwe || p.theyOwe).map((p) =>
    `${esc(p.person)}: ${p.youOwe > 0 ? "you owe " + inr(p.youOwe) : ""}${p.youOwe > 0 && p.theyOwe > 0 ? " · " : ""}${p.theyOwe > 0 ? "owes you " + inr(p.theyOwe) : ""}`);
  const top = (F.payoff as any[])[0];
  return [`🏦 <b>Debt: ${inr(F.debt.total)}</b> (future interest on loans ${inr(F.debt.interestLeft)})`,
    "<b>Loans</b>\n" + (loans.join("\n") || "none"),
    "<b>Cards</b>\n" + (cards.join("\n") || "none"),
    people.length ? "<b>People</b>\n" + people.join("\n") : "",
    top ? `🎯 Extra money goes to <b>${esc(top.lender)} ${top.id}</b> first (${top.ratePa}%, the costliest).` : "",
    "Change a loan: <code>/loanset L10 status closed</code> · <code>/loanset L12 tenure 36 paidBefore 10</code>"].filter(Boolean).join("\n\n");
}

// ---------- alerts (called from tick) ----------
// Returns what to send now. `sent` is today's sent/<date>.fin map, so each item alerts at most once a day.
export function dueAlerts(F: any, today: string, sent: Record<string, boolean>) {
  const out: { key: string; text: string; kb: unknown[][] }[] = [];
  const dom = Number(today.slice(8, 10));
  for (const it of F.checklist as any[]) {
    if (it.state === "paid" || sent[it.id]) continue;
    let why = "";
    if (it.dueDate) {
      const n = daysBetween(today, it.dueDate);
      if (n === 3 || n === 1) why = `due ${dmy(it.dueDate)} (${n === 1 ? "tomorrow" : "in 3 days"})`;
      else if (n === 0) why = "<b>due today</b>";
      else if (n === -1 || n === -3) why = `❗ <b>overdue</b> since ${dmy(it.dueDate)}`;
    } else if (dom === 1 || dom === 25) why = "due any day this month";
    if (!why) continue;
    const left = Math.max(it.amount - it.paid, 0) || it.amount;
    out.push({ key: it.id, text: `⏰ <b>${esc(it.name)} ${it.kind === "card" ? "card bill" : "EMI"} ${inr(left)}</b> – ${why}\nAfter paying, tap the button so the tracker updates.`,
      kb: [[payButton(it, F.month)], [{ text: "📋 All dues", callback_data: "fdue" }]] });
  }
  return out;
}
export function briefLine(F: any, today: string) {
  const next = (F.checklist as any[]).filter((it) => it.state !== "paid" && it.dueDate && it.dueDate >= today).sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
  const over = (F.checklist as any[]).filter((it) => it.state === "overdue");
  return `💳 <b>Money</b>: ${inr(F.unpaid.amount)} of EMIs/cards unpaid this month (${F.unpaid.count} of ${F.unpaid.of}).` +
    (over.length ? `\n❗ Overdue: ${over.map((o) => esc(o.name) + " " + inr(o.amount)).join(" · ")}` : "") +
    (next ? `\nNext: ${esc(next.name)} ${inr(next.amount)} on ${dmy(next.dueDate)}.` : "") + " /due";
}
export function reviewLine(F: any) {
  const t = F.totals;
  return `💳 Month so far: in ${inr(t.moneyIn)} · out ${inr(t.moneyOut)} · ${t.left < 0 ? "short " + inr(-t.left) : inr(t.left) + " left"}. Unpaid EMIs/cards ${inr(F.unpaid.amount)}.`;
}

// ---------- button tap ----------
export async function payTap(ctx: Ctx, id: string, month: string): Promise<string> {
  const F = await overview(ctx.db, month);
  const it = (F.checklist as any[]).find((x) => x.id === id);
  if (!it) return "Not found";
  if (it.state === "paid") return "Already marked paid ✅";
  const amount = Math.max(it.amount - it.paid, 0) || it.amount;
  const date = month === ctx.today.slice(0, 7) ? ctx.today : `${month}-${String(Math.min(it.dueDay || 28, 28)).padStart(2, "0")}`;
  await add(ctx.db, it.kind === "card" ? { type: "card", card: id, amount, date, cat: "Credit card bill", note: it.name }
    : { type: "emi", loan: id, amount, date, cat: "Loan EMI", note: it.name });
  return `Paid ${it.name} ${inr(amount)} ✅`;
}

// ---------- commands ----------
const LOAN_KEYS: Record<string, "n" | "s"> = { emi: "n", tenure: "n", dueday: "n", paidbefore: "n", ratepa: "n", manualoutstanding: "n", amount: "n", order: "n",
  status: "s", baseline: "s", note: "s", lender: "s", type: "s" };
const CARD_KEYS: Record<string, "n" | "s"> = { outstanding: "n", mindue: "n", limit: "n", dueday: "n", ratepm: "n", name: "s", note: "s" };
const SET_KEYS: Record<string, "n" | "s"> = { income: "n", cash: "n", bank: "n", baseline: "s" };
const CANON: Record<string, string> = { dueday: "dueDay", paidbefore: "paidBefore", ratepa: "ratePa", manualoutstanding: "manualOutstanding", mindue: "minDue", ratepm: "ratePm" };
function parseKV(s: string, keys: Record<string, "n" | "s">) {
  const out: Record<string, unknown> = {};
  const re = /([a-zA-Z]+)\s+("[^"]*"|\S+)/g; let m;
  while ((m = re.exec(s))) {
    const k = m[1].toLowerCase(); if (!keys[k]) return { error: `Unknown field "${m[1]}". Use: ${Object.keys(keys).join(", ")}` };
    const raw = m[2].replace(/^"|"$/g, "");
    if (keys[k] === "n") {
      if (/^(none|clear|-)$/i.test(raw)) { out[CANON[k] || k] = null; continue; }
      const v = Number(raw.replace(/[₹,]/g, "")); if (!isFinite(v)) return { error: `${m[1]} needs a number` };
      out[CANON[k] || k] = v;
    } else out[CANON[k] || k] = k === "baseline" && !/^\d{4}-\d{2}$/.test(raw) ? (() => { throw new Error("baseline must be YYYY-MM"); })() : raw;
  }
  return Object.keys(out).length ? { out } : { error: "Nothing to change." };
}

export const COMMANDS = ["emi", "card", "borrow", "repay", "lend", "got", "sale", "shop", "money", "fin", "due", "debt", "loans", "undo", "loanset", "cardset", "finset"];

export async function handle(cmd: string, arg: string, ctx: Ctx): Promise<Reply | null> {
  const { db, today } = ctx;
  switch (cmd) {
    case "money": case "fin": {
      const month = /^\d{4}-\d{2}$/.test(arg) ? arg : undefined;
      return { text: moneyText(await overview(db, month)) };
    }
    case "due": {
      const F = await overview(db);
      return { text: dueText(F), kb: dueButtons(F) };
    }
    case "debt": case "loans":
      return { text: debtText(await overview(db)) };

    case "emi": {
      const F = await overview(db);
      if (!arg) return { text: dueText(F), kb: dueButtons(F) };
      const parts = arg.split(/\s+/);
      const amt = parts.length > 1 ? Number(parts[1].replace(/[₹,]/g, "")) : NaN;
      const list = matchLoans(F, parts[0]);
      if (!list.length) return { text: `No active loan matches "${esc(parts[0])}". Send /debt for the IDs (L01…).` };
      if (list.length > 1) return { text: `Which ${esc(parts[0])} loan did you pay?`, kb: list.map((l) => [{ text: `${l.id} ${l.lender} ${inr(l.emi)}`, callback_data: `fp:${l.id}:${F.month}` }]) };
      const l = list[0], amount = isFinite(amt) && amt > 0 ? amt : l.emi;
      if (!amount) return { text: `${l.id} has no EMI amount. Use: /emi ${l.id} 7200` };
      await add(db, { type: "emi", loan: l.id, amount, date: today, cat: "Loan EMI", note: parts.slice(isFinite(amt) ? 2 : 1).join(" ") || l.lender });
      const G = await overview(db), gl = (G.loans as any[]).find((x) => x.id === l.id);
      return { text: `✅ EMI logged: <b>${esc(l.lender)} ${l.id} ${inr(amount)}</b>${gl?.left != null ? `\n${gl.left} EMIs left · ends ${ym(gl.endMonth)} · principal left ${inr(gl.principalLeft)}` : ""}\nStill unpaid this month: ${inr(G.unpaid.amount)}` };
    }
    case "card": {
      const F = await overview(db);
      const parts = arg.split(/\s+/).filter(Boolean);
      if (!parts.length) return { text: "Use: /card neo 5000 · /card CC3 5670\nCards: " + (F.cards as any[]).map((c) => `${c.id} ${esc(c.name)}`).join(" · ") };
      const list = matchCards(F, parts[0]);
      if (list.length !== 1) return { text: `Card "${esc(parts[0])}" not found or not clear. Cards: ` + (F.cards as any[]).map((c) => `${c.id} ${esc(c.name)}`).join(" · ") };
      const c = list[0], amt = Number((parts[1] || "").replace(/[₹,]/g, "")), amount = amt > 0 ? amt : c.minDue;
      if (!amount) return { text: `Add the amount: /card ${c.id} 5000` };
      await add(db, { type: "card", card: c.id, amount, date: today, cat: "Credit card bill", note: parts.slice(2).join(" ") || c.name });
      return { text: `✅ Card payment logged: <b>${esc(c.name)} ${inr(amount)}</b>\nUpdate the balance from the next statement: <code>/cardset ${c.id} outstanding 90000 minDue 4500</code>` };
    }
    case "borrow": case "repay": case "lend": case "got": {
      const a = amountFirst(arg);
      const words = (a?.rest || "").replace(/^(from|to)\s+/i, "").split(/\s+/).filter(Boolean);
      if (!a || !words.length) return { text: `Use: /${cmd} 5000 Ravi ${cmd === "borrow" ? "for ICICI EMI" : ""}`.trim() };
      const person = title(words[0]), note = words.slice(1).join(" ");
      const type = cmd === "got" ? "recv" : cmd;
      await add(db, { type, amount: a.amount, person, note, date: today, cat: { borrow: "Borrowed", repay: "Repaid", lend: "Lent", recv: "Got back" }[type] });
      const F = await overview(db), p = (F.people as any[]).find((x) => x.person === person);
      const bal = p ? (cmd === "borrow" || cmd === "repay" ? `You now owe ${esc(person)} <b>${inr(p.youOwe)}</b>` : `${esc(person)} now owes you <b>${inr(p.theyOwe)}</b>`) : "";
      const verb = { borrow: "Borrowed from", repay: "Repaid", lend: "Lent to", got: "Got back from" }[cmd];
      return { text: `✅ ${verb} ${esc(person)}: ${inr(a.amount)}\n${bal}${cmd === "borrow" ? `\nTotal borrowed this month: ${inr(F.totals.borrowed)}` : ""}` };
    }
    case "sale": case "shop": {
      const a = amountFirst(arg);
      if (!a) return { text: cmd === "sale" ? "Use: /sale 1200 xerox and printing" : "Use: /shop 500 paper stock" };
      await add(db, { type: cmd === "sale" ? "shop_sale" : "shop_exp", amount: a.amount, note: a.rest, date: today, cat: cmd === "sale" ? "Sales" : "Shop cost" });
      const F = await overview(db);
      return { text: `🏪 Shop ${cmd === "sale" ? "sale" : "cost"} ${inr(a.amount)}${a.rest ? " · " + esc(a.rest) : ""}\nShop profit this month: <b>${inr(F.totals.shopProfit)}</b>` };
    }
    case "undo": {
      const since = new Date(Date.now() - 48 * 3600_000).toISOString();
      const { data } = await db.from("life_store").select("path,data").eq("coll", "fin").gte("updated_at", since).order("updated_at", { ascending: false }).limit(20);
      const last = (data ?? []).find((r: any) => r.data?.by === "telegram");
      if (!last) return { text: "Nothing from Telegram in the last 48 hours to undo." };
      await db.from("life_store").delete().eq("path", last.path);
      const d = last.data;
      return { text: `↩️ Removed: ${esc(d.type)} ${inr(d.amount)}${d.loan ? " " + d.loan : ""}${d.card ? " " + d.card : ""}${d.person ? " " + esc(d.person) : ""}${d.note ? " · " + esc(d.note) : ""} (${dmy(d.date)})` };
    }
    case "loanset": case "cardset": case "finset": {
      const m = cmd === "finset" ? ["", "main", arg] : arg.match(/^(\S+)\s+(.+)$/s);
      if (!m) return { text: cmd === "loanset" ? "Use: /loanset L10 status closed · /loanset L12 tenure 36 paidBefore 10 dueDay 7\nFields: emi tenure dueDay paidBefore ratePa manualOutstanding status baseline lender note"
        : cmd === "cardset" ? "Use: /cardset CC1 outstanding 95000 minDue 4800 limit 120000" : "Use: /finset income 21000 cash 90000 bank 100000" };
      const id = cmd === "finset" ? "main" : m[1].toUpperCase();
      const coll = cmd === "loanset" ? "loans" : cmd === "cardset" ? "cards" : "finset";
      if (!/^[A-Z0-9]{2,12}$/i.test(id)) return { text: "IDs look like L14 or CC4." };
      let r; try { r = parseKV(m[2], cmd === "loanset" ? LOAN_KEYS : cmd === "cardset" ? CARD_KEYS : SET_KEYS); } catch (e) { return { text: String((e as Error).message) }; }
      if ("error" in r) return { text: String(r.error) };
      const { data: exists } = await db.from("life_store").select("path").eq("path", `${coll}/${id}`).maybeSingle();
      if (!exists && cmd !== "finset" && !(r.out as any).lender && !(r.out as any).name) return { text: `${id} is new. Add a ${cmd === "loanset" ? "lender" : "name"} too, e.g. <code>/${cmd} ${id} ${cmd === "loanset" ? "lender SBI emi 5000 tenure 24 dueDay 10" : "name \"SBI card\" outstanding 20000 dueDay 15"}</code>` };
      // nulls clear a field: jsonb_deep_merge keeps keys, so write them as null explicitly
      const { error } = await db.rpc("life_patch", { p_path: `${coll}/${id}`, p_patch: r.out });
      if (error) return { text: "Could not save: " + esc(error.message) };
      return { text: `✅ ${id} updated: ${Object.entries(r.out as any).map(([k, v]) => `${k} ${v ?? "cleared"}`).join(", ")}\nSee it with /debt` };
    }
  }
  return null;
}

export const HELP = `<b>Money</b> (loans, cards, people, shop)
/money – this month: in, out, short, debt, EMI load
/due – EMI & card checklist with ✅ Paid buttons
/emi L07 · /emi icici · /emi L12 7200 – log an EMI
/card neo 5000 – card bill paid
/borrow 5000 Ravi · /repay 2000 Ravi
/lend 1000 Suresh · /got 500 Suresh
/sale 1200 xerox · /shop 500 paper – shop
/debt – every loan, card and person
/undo – remove the last money entry
/loanset L10 status closed · /cardset CC1 outstanding 95000 · /finset income 21000
Alerts: 3 days and 1 day before each EMI and card bill, on the day, and if it is overdue.`;
