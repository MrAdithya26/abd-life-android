// ABD Control Center bot – v2.5.0 (1 Jan 2027) – Money Phase 3: quick entry, /balance /week /month, Sunday summary (quick.ts)
// v2.3.0 (1 Dec 2026) – Money: loans, cards, EMIs, people, shop (finance.ts)
// v2.2.0 (5 Nov 2026) – Library (PDF/Word guides) and APK delivery to Telegram
// One Supabase Edge Function that does five jobs:
//   1. Telegram webhook  – POST from Telegram (checked with the secret-token header)
//   2. ?job=monitor      – website uptime check (pg_cron every 10 min)
//   3. ?job=tick         – Life OS alerts (pg_cron every 5 min): 6:00 am brief, routine block alerts, 9:45 pm review
//   4. ?job=morning / ?job=evening – v1 summaries (kept; no longer scheduled – the brief and review replace them)
//   5. ?job=setup        – registers the webhook and the command menu with Telegram
// Jobs need the header x-abd-key = settings.cron_key.
// Secret needed (set by Adithya in Supabase › Edge Functions › Secrets): TELEGRAM_BOT_TOKEN
import { createClient } from "npm:@supabase/supabase-js@2";
import * as Life from "./life.ts";
import * as Vault from "./vault.ts";
import * as App from "./app.ts";
import * as Lib from "./lib.ts";
import * as Fin from "./finance.ts";
import * as Q from "./quick.ts";

const VERSION = "2.5.0";
const SHEET_URL = "https://docs.google.com/spreadsheets/d/1yBRT2fieFZd7zGkXC4fg7Jgpcda2tX_3MGcHi9NXzI8/edit";
const APP_URL = "https://claude.ai/artifact/PBriDC2YdsGFXnHbDxXj4c";
const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);
// Read the token on every call, so a newly added secret works without a redeploy.
const token = () => (Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "").trim();
const PROJECTS = ["ags", "aih", "adyzio", "adygeek", "abd", "personal", "inbox"];

// ---------- helpers ----------
const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function istDate(offsetDays = 0): string {
  const d = new Date(Date.now() + 5.5 * 3600_000 + offsetDays * 86400_000);
  return d.toISOString().slice(0, 10);
}
function prettyDate(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const mon = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][m - 1];
  return `${d} ${mon}${y !== Number(istDate().slice(0, 4)) ? " " + y : ""}`;
}
const rupees = (n: number) => "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

async function setting(key: string): Promise<string | null> {
  const { data } = await db.from("settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

async function tg(method: string, body: Record<string, unknown>) {
  const t = token();
  if (!t) throw new Error("TELEGRAM_BOT_TOKEN secret is not set");
  const r = await fetch(`https://api.telegram.org/bot${t}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return await r.json();
}
async function send(chatId: string | number, text: string, extra: Record<string, unknown> = {}) {
  return tg("sendMessage", {
    chat_id: chatId, text: text.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true, ...extra,
  });
}
// send a file: a Telegram file_id (fast resend) or a Blob (upload)
async function sendDoc(chatId: string | number, doc: string | Blob, fileName: string, caption: string, extra: Record<string, unknown> = {}) {
  if (typeof doc === "string") return tg("sendDocument", { chat_id: chatId, document: doc, caption: caption.slice(0, 1000), parse_mode: "HTML", ...extra });
  const fd = new FormData();
  fd.append("chat_id", String(chatId)); fd.append("caption", caption.slice(0, 1000)); fd.append("parse_mode", "HTML");
  for (const [k, v] of Object.entries(extra)) fd.append(k, typeof v === "string" ? v : JSON.stringify(v));
  fd.append("document", doc, fileName);
  const r = await fetch(`https://api.telegram.org/bot${token()}/sendDocument`, { method: "POST", body: fd });
  return await r.json();
}
async function sendLibItem(chatId: string | number, id: number) {
  const { data: row } = await db.from("library").select("*").eq("id", id).maybeSingle();
  if (!row) return send(chatId, `No file #${id} in the Library.`);
  const cap = `${Lib.ICON[row.category] || "📄"} <b>${esc(row.title)}</b>\n${esc(row.category)} · #${row.id}`;
  if (row.tg_file_id) { const r = await sendDoc(chatId, row.tg_file_id, row.file_name, cap); if (r?.ok) return r; }
  const { data: blob } = await db.storage.from("library").download(row.path);
  if (!blob) return send(chatId, "Could not read that file from storage.");
  const r = await sendDoc(chatId, blob, row.file_name, cap);
  const fid = r?.result?.document?.file_id; if (fid) await db.from("library").update({ tg_file_id: fid }).eq("id", id);
  return r;
}
function catButtons(id: number, current: string) {
  const b = Lib.CATS.map((c) => ({ text: `${c === current ? "✅ " : ""}${Lib.ICON[c]} ${c}`, callback_data: `libcat:${id}:${c}` }));
  return [b.slice(0, 3), b.slice(3)];
}
async function saveDocument(chatId: string, doc: any, caption: string) {
  if (doc.file_size && doc.file_size > Lib.MAX) return send(chatId, "⚠️ Telegram lets bots fetch files up to 20 MB. Split the PDF, or compress it, then send it again.");
  const f = await tg("getFile", { file_id: doc.file_id });
  if (!f?.ok) return send(chatId, "Could not fetch the file from Telegram. Send it again.");
  const r = await fetch(`https://api.telegram.org/file/bot${token()}/${f.result.file_path}`);
  if (!r.ok) return send(chatId, "Could not download the file from Telegram.");
  const blob = await r.blob();
  const name = doc.file_name || f.result.file_path.split("/").pop() || "file";
  const meta = Lib.parseCaption(caption, name);
  const row = await Lib.storeFile(db, blob, { file_name: name, mime: doc.mime_type, title: meta.title, category: meta.category, tags: meta.tags, source: "telegram", tg_file_id: doc.file_id });
  return send(chatId, `${Lib.ICON[row.category]} Saved to the Library as <b>${esc(row.title)}</b> (#${row.id}, ${(blob.size / 1048576).toFixed(1)} MB).\n${meta.category ? "" : "Pick a folder:"}`,
    kb(catButtons(row.id, row.category)));
}

async function sendOwner(text: string, extra: Record<string, unknown> = {}) {
  const owner = await setting("owner_chat_id");
  if (owner) await send(owner, text, extra);
}

// Parse "ags: call vendor tomorrow" → project, title, due
function parseDue(word: string): string | null {
  const last = (word ?? "").toLowerCase();
  if (last === "today") return istDate();
  if (last === "tomorrow" || last === "tmrw") return istDate(1);
  const iso = last.match(/^@?(\d{4}-\d{2}-\d{2})$/);
  if (iso) return iso[1];
  const m = last.match(/^@(\d{1,2})[\/\-.]?([a-z]{3}|\d{1,2})$/);
  if (!m) return null;
  const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
  const mon = isNaN(Number(m[2])) ? months.indexOf(m[2]) + 1 : Number(m[2]);
  const day = Number(m[1]);
  if (mon < 1 || mon > 12 || day < 1 || day > 31) return null;
  let y = Number(istDate().slice(0, 4));
  const cand = `${y}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (cand < istDate()) y += 1;
  return `${y}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
function parseTask(raw: string) {
  let text = raw.trim();
  let project = "inbox";
  const pm = text.match(/^([a-zA-Z]+)\s*:\s*(.*)$/s);
  if (pm && PROJECTS.includes(pm[1].toLowerCase())) {
    project = pm[1].toLowerCase();
    text = pm[2].trim();
  }
  const words = text.split(/\s+/);
  const due = parseDue(words[words.length - 1] ?? "");
  if (due) words.pop();
  return { project, title: words.join(" ").trim(), due };
}

function itemLine(t: { id: number; project: string; title: string; due: string | null }) {
  const today = istDate();
  const flag = t.due && t.due < today ? " ⚠️ overdue" : t.due === today ? " • today" : t.due ? ` • ${prettyDate(t.due)}` : "";
  return `<b>#${t.id}</b> [${esc(t.project)}] ${esc(t.title)}${flag}`;
}

async function openTasks(onlyToday: boolean) {
  let q = db.from("items").select("id,project,title,due").eq("kind", "task").eq("status", "open")
    .order("due", { ascending: true, nullsFirst: false }).order("id").limit(40);
  if (onlyToday) q = q.or(`due.lte.${istDate()},due.is.null`);
  const { data } = await q;
  return data ?? [];
}

function doneButtons(rows: { id: number }[]) {
  const btns = rows.slice(0, 12).map((r) => ({ text: `✅ #${r.id}`, callback_data: `done:${r.id}` }));
  const keyboard: unknown[][] = [];
  for (let i = 0; i < btns.length; i += 4) keyboard.push(btns.slice(i, i + 4));
  return keyboard;
}
const kb = (rows: unknown[][]) => (rows.length ? { reply_markup: { inline_keyboard: rows } } : {});

async function markDone(id: number) {
  const { data } = await db.from("items")
    .update({ status: "done", done_at: new Date().toISOString() })
    .eq("id", id).eq("status", "open").select("id,title").maybeSingle();
  return data;
}

async function sitesText() {
  const { data } = await db.from("sites").select("*").order("id");
  if (!data?.length) return "No sites set.";
  return data.map((s) => {
    const icon = !s.active ? "⏸" : s.last_ok === null ? "…" : s.last_ok ? "🟢" : "🔴";
    const extra = !s.active ? " (monitor off)" :
      s.last_checked ? ` ${s.last_code ?? "-"} · ${s.last_ms ?? "-"} ms` : " not checked yet";
    return `${icon} <b>${esc(s.name)}</b> ${esc(s.url)}${extra}`;
  }).join("\n");
}

async function monthSpend() {
  const start = istDate().slice(0, 8) + "01";
  const { data } = await db.from("items").select("amount").eq("kind", "expense")
    .gte("created_at", start + "T00:00:00+05:30");
  return (data ?? []).reduce((a, r) => a + Number(r.amount ?? 0), 0);
}

// ---------- Life OS ----------
const MODE_LABEL: Record<string, string> = { work: "Office day", late: "Late at office", leave: "On leave", holiday: "Holiday", off: "Sunday" };
function habitKeyboard(S: any, d: string) {
  const D = S.days[d] || {}, H = Life.lifeCfg(S.life).habits;
  const rows: unknown[][] = [];
  for (let i = 0; i < H.length; i += 2) rows.push(H.slice(i, i + 2).map((h: any) =>
    ({ text: `${D.habits?.[h.k] ? "✅" : "⬜"} ${h.n}`, callback_data: `hab:${d}:${h.k}` })));
  return rows;
}
function planText(S: any, d: string, nowMin: number | null) {
  const D = S.days[d] || {}, P = Life.dayPlan(S.life, D, d);
  return P.blocks.filter((b) => b.a !== "rest").map((b) => {
    const s = Life.toMin(b.s), e0 = Life.toMin(b.e), e = e0 <= s ? e0 + 1440 : e0;
    const mark = b.skip ? "⏭" : D.blocks?.[b.k] ? "✅" : nowMin != null && nowMin >= s && nowMin < e ? "▶️" : "▫️";
    return `${mark} <code>${Life.t12(b.s).padStart(8)}</code> ${Life.AREA_ICON[b.a] || ""} ${esc(b.t)}`;
  }).join("\n");
}
function datesSoon(S: any, today: string, n: number) {
  const to = Life.addDays(today, n);
  return S.dates.map((x: any) => ({ x, on: Life.nextOcc(x.date, x.repeat, today) }))
    .filter((o: any) => o.on && o.on <= to).sort((a: any, b: any) => a.on.localeCompare(b.on));
}
function officeDue(S: any, today: string, n: number) {
  const to = Life.addDays(today, n);
  return S.office.filter((o: any) => !o.done && o.due && o.due <= to).sort((a: any, b: any) => a.due.localeCompare(b.due));
}
async function overdueCount() {
  const { count } = await db.from("items").select("id", { count: "exact", head: true })
    .eq("kind", "task").eq("status", "open").lt("due", istDate());
  return count ?? 0;
}

async function brief(S: any) {
  const today = istDate(), D = S.days[today] || {}, P = Life.dayPlan(S.life, D, today);
  const parts: string[] = [];
  parts.push(`☀️ <b>Good morning, Adithya</b> – ${prettyDate(today)} · ${MODE_LABEL[P.mode] || P.mode}`);
  parts.push(`📚 Learning today: <b>${esc(Life.trackName(S.life, Life.trackOf(S.life, today)))}</b>`);
  parts.push(D.top3?.filter(Boolean).length ? "🎯 <b>Top 3</b>\n" + D.top3.filter(Boolean).map((t: string, i: number) => `${i + 1}. ${esc(t)}`).join("\n")
    : "🎯 Set today's top 3: <code>/top task one; task two; family item</code>");
  const rows = await openTasks(true);
  if (rows.length) parts.push(`💼 <b>Tasks due (${rows.length})</b>\n` + rows.slice(0, 8).map(itemLine).join("\n"));
  const ds = datesSoon(S, today, 3), od = officeDue(S, today, 1);
  if (ds.length) parts.push("📅 <b>Coming up</b>\n" + ds.map((o: any) => `${o.on === today ? "<b>Today</b>" : prettyDate(o.on)} – ${esc(o.x.title)}`).join("\n"));
  if (od.length) parts.push("🏛 <b>Office follow-ups</b>\n" + od.map((o: any) => `${o.due < today ? "⚠️ overdue" : o.due === today ? "today" : "tomorrow"} – ${esc(o.title)}`).join("\n"));
  try { parts.push(Fin.briefLine(await Fin.overview(db), today)); } catch (e) { console.error("fin brief", e); }
  parts.push("🗓 <b>Today's plan</b>\n" + planText(S, today, null));
  const rec = Life.recommend(S, today, await overdueCount());
  if (rec.length) parts.push("💡 <b>Suggestions</b>\n" + rec.join("\n"));
  const { data: y } = await db.from("posts_log").select("*").eq("day", istDate(-1)).maybeSingle();
  parts.push(`📰 AIH yesterday: ${y ? `${y.posted}${y.planned ? " of " + y.planned : ""} posted` : "not logged"}\n` + await sitesText());
  const day = new Date(Date.now() + 5.5 * 3600_000);
  if (day.getUTCDay() === 0 && day.getUTCDate() <= 7) parts.push("💾 First Sunday – monthly HDD backup today. Send /backup monthly_hdd when done.");
  parts.push(`Late at office? Send <code>/late 8pm</code>. On leave? <code>/leave</code>.`);
  await sendOwner(parts.join("\n\n"), kb([...habitKeyboard(S, today), ...doneButtons(rows.slice(0, 8))]));
}

async function review(S: any) {
  const today = istDate(), D = S.days[today] || {}, { min } = Life.istNow();
  const P = Life.dayPlan(S.life, D, today), sc = Life.dayScore(S.life, D, today);
  const open = P.blocks.filter((b) => Life.checkable(b) && !D.blocks?.[b.k] && Life.toMin(b.s) <= min);
  const parts: string[] = [`🌙 <b>Evening review</b> – ${prettyDate(today)}`, `Day score <b>${sc.pct}%</b> (${sc.done} of ${sc.tot})`];
  if (open.length) parts.push("<b>Not ticked yet</b> – tap what you did:\n" + open.map((b) => `▫️ ${Life.t12(b.s)} ${esc(b.t)}`).join("\n"));
  const { data: done } = await db.from("items").select("id,project,title").eq("kind", "task").eq("status", "done")
    .gte("done_at", today + "T00:00:00+05:30");
  parts.push(`✅ ABD and inbox tasks done today: <b>${done?.length ?? 0}</b>` + (done?.length ? "\n" + done.slice(0, 8).map((r) => `#${r.id} ${esc(r.title)}`).join("\n") : ""));
  const { data: p } = await db.from("posts_log").select("*").eq("day", today).maybeSingle();
  parts.push(`📰 AIH today: ${p ? `${p.posted}${p.planned ? " of " + p.planned : ""} posted` : "not logged – send /posted N"}`);
  const spentToday = S.fin.filter((f: any) => f.date === today && (f.type === "expense" || f.type === "emi")).reduce((a: number, f: any) => a + Number(f.amount || 0), 0);
  parts.push(D.habits?.money ? `💰 Spent today (personal): ${rupees(spentToday)}` : "💰 Money not logged today. Send <code>/spend 250 groceries</code> for each spend, or tap \"Money logged\" if nothing was spent.");
  try { parts.push(Fin.reviewLine(await Fin.overview(db))); } catch (e) { console.error("fin review", e); }
  const tm = Life.addDays(today, 1), PT = Life.dayPlan(S.life, S.days[tm], tm);
  parts.push(`➡️ Tomorrow: ${MODE_LABEL[PT.mode] || PT.mode}, learning <b>${esc(Life.trackName(S.life, Life.trackOf(S.life, tm)))}</b>. Set tomorrow's top 3 now with <code>/top a; b; c</code>.`);
  parts.push("Write one line about today: <code>/win what went well</code> · <code>/lesson what to change</code>");
  const rows: unknown[][] = open.slice(0, 10).map((b) => [{ text: `✅ ${b.t.slice(0, 40)}`, callback_data: `blk:${today}:${b.k}` }]);
  await sendOwner(parts.join("\n\n"), kb([...rows, ...habitKeyboard(S, today)]));
}

async function tick() {
  const { date, min } = Life.istNow();
  const S = await Life.loadLife(db, 14);
  const sent = S.sent[date] || {}, D = S.days[date] || {};
  const sp: any = { blocks: {} };
  if (min >= 360 && min < 720 && !sent.brief) { await brief(S); sp.brief = true; }
  if (min >= 1305 && !sent.review) { await review(S); sp.review = true; }
  const P = Life.dayPlan(S.life, D, date);
  const nearBriefOrReview = (s: number) => Math.abs(s - 360) < 5 || Math.abs(s - 1305) < 5;
  let tasks: any[] | null = null;
  for (const b of P.blocks) {
    if (b.skip || b.a === "rest") continue;
    const s = Life.toMin(b.s);
    if (nearBriefOrReview(s) || s > min || min - s >= 15 || sent.blocks?.[b.k] || D.blocks?.[b.k]) continue;
    let extra = "";
    if (b.a === "abd") { tasks = tasks ?? await openTasks(true); if (tasks.length) extra = "\n\n" + tasks.slice(0, 5).map(itemLine).join("\n"); }
    if (b.a === "office") { const od = officeDue(S, date, 0); if (od.length) extra = "\n\nDue: " + od.map((o: any) => esc(o.title)).join(" · "); }
    if (b.a === "learn") extra = `\n\nLog it after: <code>/learn ${Life.trackOf(S.life, date)} 45</code>`;
    const buttons = Life.checkable(b) ? [[{ text: "✅ Done", callback_data: `blk:${date}:${b.k}` }, { text: "⏭ Skip", callback_data: `skip:${date}:${b.k}` }]] : [];
    await sendOwner(`⏰ <b>${Life.t12(b.s)} · ${esc(b.t)}</b> ${Life.AREA_ICON[b.a] || ""}${b.note ? "\n" + esc(b.note) : ""}${extra}`,
      kb([...buttons, ...(b.a === "abd" && tasks?.length ? doneButtons(tasks.slice(0, 4)) : [])]));
    sp.blocks[b.k] = true;
  }
  if (min >= 540 && min < 1320) {
    try {
      const F = await Fin.overview(db);
      const fin: Record<string, boolean> = {};
      for (const a of Fin.dueAlerts(F, date, (sent as any).fin || {})) { await sendOwner(a.text, kb(a.kb)); fin[a.key] = true; }
      if (Object.keys(fin).length) sp.fin = fin;
    } catch (e) { console.error("fin alerts", e); }
  }
  if (min >= 1230 && new Date(date + "T00:00:00Z").getUTCDay() === 0 && !(sent as any).wsum) { // Sunday 8:30 pm
    try { await sendOwner(await Q.weeklySummary(db, date)); (sp as any).wsum = true; } catch (e) { console.error("week summary", e); }
  }
  if (sp.brief || sp.review || sp.fin || (sp as any).wsum || Object.keys(sp.blocks).length) await Life.patch(db, `sent/${date}`, sp);
  const vault = await Vault.flush(db);
  return { ok: true, date, min, sent: sp, vault };
}

function parseTime(s: string): string | null {
  const m = (s || "").trim().toLowerCase().match(/^(\d{1,2})(?::|\.)?(\d{2})?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]); const mi = Number(m[2] || 0);
  if (m[3] === "pm" && h < 12) h += 12; if (m[3] === "am" && h === 12) h = 0;
  if (!m[3] && h < 10) h += 12; // "/late 8" means 8 pm
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

async function saveLinksReply(chatId: string, urls: string[], text: string) {
  const res = await Vault.saveLinks(db, urls, text);
  const f = await Vault.flush(db);
  const lines = res.map((r) => r.error ? `⚠️ Could not save ${esc(r.url)}` : r.dup
    ? `↩️ Already saved on ${prettyDate(new Date(Date.parse(r.created_at) + 5.5 * 3600_000).toISOString().slice(0, 10))}: <b>${esc(r.title)}</b>`
    : `${r.kind === "repo" ? "🐙" : r.kind === "skill" ? "🧩" : "🌐"} <b>${esc(r.title)}</b> → ${Vault.TAB[r.kind]}` +
      `${r.stars != null ? ` · ⭐ ${Number(r.stars).toLocaleString("en-IN")}` : ""}${r.language ? ` · ${esc(r.language)}` : ""} · ${esc(r.category)}` +
      `${r.description ? "\n<i>" + esc(r.description.slice(0, 160)) + "</i>" : ""}`);
  const tail = f.reason === "not connected" ? "\n\n⏳ Kept safely. It goes to the sheet once you connect it (/vault)." : f.reason ? "\n\n⏳ Sheet busy; will retry in 5 minutes." : "";
  return send(chatId, lines.join("\n\n") + tail);
}
async function saveIdeaReply(chatId: string, text: string) {
  await Vault.saveIdea(db, text);
  const f = await Vault.flush(db);
  return send(chatId, `💡 Idea saved to Tech Ideas · ${esc(Vault.category(text))}${f.reason === "not connected" ? "\n⏳ Goes to the sheet once it is connected." : ""}`);
}

const HELP = `<b>ABD Control Center</b> v${VERSION}

<b>My day</b>
/day – today's plan (▶️ now, ✅ done)
/late 8pm · /office · /leave · /holiday – change today's office plan
/habits – tick habits
/top a; b; c – top 3 (after 6 pm it sets tomorrow's)
/learn python 30 – log study minutes
/spend 250 groceries · /income 50000 salary · /save 5000 sip
/follow send AC report @7nov – office follow-up
/date 10dec Anniversary yearly – birthdays, bills (yearly, monthly or once)
/win … · /lesson … – evening notes
/tips – suggestions now · /review – evening review now · /app – open the planner
/pair – connect the Android app · /unpair – disconnect all phones

${Q.HELP}

${Fin.HELP}

<b>Knowledge Vault</b> (Google Sheet)
Just send or share a link – GitHub repos, skills, websites are sorted and described for you.
Add #tags and a few words; they are saved too. Text without a link asks: Idea, Task or Note.
/idea text · /find word · /vault

<b>Library</b> (PDF, Word, Excel guides)
Send any file here with an optional caption: <code>#guide WordPress backup steps</code>
Folders: #instructions #guide #reference #office #personal
/library · /lib guides · /library word · /get 12

/apk – send the latest Android app

<b>Business</b>
/task ags: call vendor tomorrow
/note idea for Adygeek reel
/exp 499 hosting renewal (ABD costs)
/today · /tasks · /notes · /spent · /sites
/done 12 · /posted 3 of 5 · /backup github
/siteon ags · /siteoff ags

Plain text: a link goes to the Vault; other text asks Idea, Task or Note.
Alerts: 6:00 am brief, each routine block as it starts, 9:45 pm review.`;

// ---------- Telegram ----------
// ---------- quick money entry (Phase 3) ----------
async function quickFinish(chatId: string, d: Q.Draft, accs: any[], editId?: number) {
  const id = await Q.save(db, d);
  const text = `✅ Saved: ${Q.describe(d, accs)}${d.date !== istDate() ? ` · ${prettyDate(d.date)}` : ""}\n` + await Q.balanceLine(db, [d.account, d.toAccount]);
  const markup = { reply_markup: { inline_keyboard: [[{ text: "↩️ Undo", callback_data: `qu:${id}` }]] } };
  if (editId) return tg("editMessageText", { chat_id: chatId, message_id: editId, text, parse_mode: "HTML", ...markup });
  return send(chatId, text, markup);
}
async function quickStart(chatId: string, d: Q.Draft, accs: any[]) {
  if (!d.ask) return quickFinish(chatId, d, accs);
  const did = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  await Life.patch(db, `qdraft/${did}`, { ...d, at: new Date().toISOString() });
  const q = d.type === "transfer" ? (d.ask === "account" ? "Paid <b>from</b> which account?" : "Paid <b>to</b> which account?") : d.type === "income" ? "Received in which account?" : "Paid from which account?";
  return send(chatId, `${Q.describe(d, accs)}\n${q}`, kb(Q.askButtons(did, d, accs)));
}
async function quickPick(chatId: string, did: string, accId: string, msgId?: number): Promise<string> {
  const { data: row } = await db.from("life_store").select("data").eq("path", `qdraft/${did}`).maybeSingle();
  const edit = (t: string) => msgId ? tg("editMessageText", { chat_id: chatId, message_id: msgId, text: t, parse_mode: "HTML", reply_markup: { inline_keyboard: [] } }) : null;
  if (!row) { await edit("This entry was already saved or cancelled."); return "Already done"; }
  if (accId === "-") { await db.from("life_store").delete().eq("path", `qdraft/${did}`); await edit("✖ Cancelled. Nothing saved."); return "Cancelled"; }
  const accs = await Q.accounts(db), d = row.data as Q.Draft;
  if (!(d.options || []).includes(accId) || !accs.some((a: any) => a.id === accId)) return "Not one of the choices";
  (d as any)[d.ask!] = accId;
  if (d.type === "transfer" && d.ask === "account" && !d.toAccount) {
    d.ask = "toAccount"; d.options = accs.filter((a: any) => a.kind !== "loan" && a.id !== accId).map((a: any) => a.id);
    await db.from("life_store").update({ data: { ...d, at: new Date().toISOString() } }).eq("path", `qdraft/${did}`);
    if (msgId) await tg("editMessageText", { chat_id: chatId, message_id: msgId, text: `${Q.describe(d, accs)}\nPaid <b>to</b> which account?`, parse_mode: "HTML", ...kb(Q.askButtons(did, d, accs)) });
    return "Now pick where it went";
  }
  if (d.type === "transfer") d.cat = accs.find((a: any) => a.id === d.toAccount)?.kind === "card" ? "Card bill payment" : "Transfer";
  delete d.ask; delete d.options; delete (d as any).at;
  await db.from("life_store").delete().eq("path", `qdraft/${did}`);
  await quickFinish(chatId, d, accs, msgId);
  return "Saved ✅";
}

async function handleUpdate(update: any) {
  // Button tap
  if (update.callback_query) {
    const cq = update.callback_query;
    const owner = await setting("owner_chat_id");
    if (!owner || String(cq.message?.chat?.id) !== owner) return;
    const data = String(cq.data ?? "");
    let msg = "Nothing to do.";
    let m = data.match(/^done:(\d+)$/);
    if (m) {
      const row = await markDone(Number(m[1]));
      msg = row ? `Done: #${row.id}` : `#${m[1]} was already done or not found.`;
      if (row) await send(owner, `✅ <b>#${row.id}</b> ${esc(row.title)}`);
    }
    m = data.match(/^(blk|skip):(\d{4}-\d{2}-\d{2}):([a-z0-9]+)$/);
    if (m) {
      if (m[1] === "blk") { await Life.patch(db, `days/${m[2]}`, { date: m[2], blocks: { [m[3]]: true } }); msg = "Ticked ✅"; }
      else msg = "Skipped";
      if (cq.message?.message_id && cq.message.text?.startsWith("⏰")) {
        await tg("editMessageReplyMarkup", { chat_id: owner, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: m[1] === "blk" ? "✅ Done" : "⏭ Skipped", callback_data: "noop" }]] } });
      }
    }
    m = data.match(/^fp:([A-Za-z0-9]{2,12}):(\d{4}-\d{2})$/);
    if (m) {
      msg = await Fin.payTap({ db, today: istDate() }, m[1], m[2]);
      if (cq.message?.message_id && cq.message.text?.startsWith("⏰")) {
        await tg("editMessageReplyMarkup", { chat_id: owner, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: "✓ " + msg.slice(0, 50), callback_data: "noop" }]] } });
      } else if (msg.startsWith("Paid")) await send(owner, "✅ " + Fin.esc(msg));
    }
    m = data.match(/^qa:([a-z0-9]{6,20}):([A-Za-z0-9_-]{1,40})$/); // quick entry: account chosen
    if (m) msg = await quickPick(owner, m[1], m[2], cq.message?.message_id);
    m = data.match(/^qu:([A-Za-z0-9_-]{4,40})$/); // quick entry: undo
    if (m) {
      const { data: row } = await db.from("life_store").select("data").eq("path", `fin/${m[1]}`).maybeSingle();
      if (row && row.data?.by === "telegram") { await db.from("life_store").delete().eq("path", `fin/${m[1]}`); msg = "Removed ↩️"; }
      else msg = row ? "Only entries made here can be undone here." : "Already removed.";
      if (cq.message?.message_id) await tg("editMessageText", { chat_id: owner, message_id: cq.message.message_id, parse_mode: "HTML", text: (row ? "↩️ <s>" : "↩️ ") + esc(String(cq.message.text || "").split("\n")[0].slice(0, 200)) + (row ? "</s> removed" : ""), reply_markup: { inline_keyboard: [] } });
    }
    if (data === "fdue") { const F = await Fin.overview(db); await send(owner, Fin.dueText(F), kb(Fin.dueButtons(F))); msg = "Dues sent"; }
    m = data.match(/^libcat:(\d+):(\w+)$/);
    if (m && Lib.CATS.includes(m[2])) {
      await db.from("library").update({ category: m[2] }).eq("id", Number(m[1]));
      msg = "Moved to " + m[2];
      if (cq.message?.message_id) await tg("editMessageReplyMarkup", { chat_id: owner, message_id: cq.message.message_id, reply_markup: { inline_keyboard: catButtons(Number(m[1]), m[2]) } });
    }
    m = data.match(/^cap:(idea|task|note):(\d+)$/);
    if (m) {
      const id = Number(m[2]);
      const { data: c } = await db.from("captures").select("id,note,kind").eq("id", id).maybeSingle();
      if (!c || c.kind !== "pending") msg = "Already filed.";
      else if (m[1] === "idea") { await Vault.saveIdea(db, c.note || "", id); await Vault.flush(db); msg = "Saved to Tech Ideas 💡"; }
      else {
        const p = parseTask(c.note || "");
        const { data: it } = await db.from("items").insert(m[1] === "task"
          ? { kind: "task", project: p.project, title: p.title.slice(0, 500), due: p.due, source: "telegram" }
          : { kind: "note", project: p.project, title: (c.note || "").slice(0, 500), source: "telegram" }).select("id").single();
        await db.from("captures").delete().eq("id", id);
        msg = m[1] === "task" ? `Task #${it?.id} added` : `Note #${it?.id} saved`;
      }
      if (cq.message?.message_id) await tg("editMessageReplyMarkup", { chat_id: owner, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [[{ text: "✓ " + msg, callback_data: "noop" }]] } });
    }
    m = data.match(/^hab:(\d{4}-\d{2}-\d{2}):([a-z0-9_]+)$/);
    if (m) {
      const S = await Life.loadLife(db, 2);
      const on = !S.days[m[1]]?.habits?.[m[2]];
      await Life.patch(db, `days/${m[1]}`, { date: m[1], habits: { [m[2]]: on } });
      S.days[m[1]] = { ...(S.days[m[1]] || {}), habits: { ...(S.days[m[1]]?.habits || {}), [m[2]]: on } };
      msg = on ? "Habit ticked ✅" : "Habit unticked";
      // refresh the habit buttons in place, keep any other buttons
      const old: any[][] = cq.message?.reply_markup?.inline_keyboard ?? [];
      const others = old.filter((row) => !row.some((b: any) => String(b.callback_data || "").startsWith("hab:")));
      if (cq.message?.message_id) await tg("editMessageReplyMarkup", { chat_id: owner, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [...others, ...habitKeyboard(S, m[1])] } });
    }
    await tg("answerCallbackQuery", { callback_query_id: cq.id, text: msg });
    return;
  }

  const msg = update.message;
  const body: string = (msg?.text ?? msg?.caption ?? "").trim();
  if (!msg?.chat || (!body && !msg.document)) return;
  const chatId = String(msg.chat.id);
  const text: string = body;
  const entities = msg.entities ?? msg.caption_entities ?? [];
  const owner = await setting("owner_chat_id");

  // First-time claim: /start CODE
  if (!owner) {
    const code = await setting("claim_code");
    const m = text.match(/^\/start(?:@\w+)?\s+(\S+)/);
    if (m && code && m[1].toUpperCase() === code) {
      await db.from("settings").upsert({ key: "owner_chat_id", value: chatId });
      await send(chatId, "✅ This chat is now the owner of ABD Control Center.\n\n" + HELP);
    } else {
      await send(chatId, "Private bot. Send /start followed by your setup code.");
    }
    return;
  }
  if (chatId !== owner) return; // ignore everyone else
  if (msg.document) return saveDocument(chatId, msg.document, msg.caption || "");

  const cmdMatch = text.match(/^\/(\w+)(?:@\w+)?\s*(.*)$/s);
  const cmd = cmdMatch ? cmdMatch[1].toLowerCase() : "";
  const arg = cmdMatch ? cmdMatch[2].trim() : text;
  const today = istDate();

  if (Fin.COMMANDS.includes(cmd)) {
    try {
      const r = await Fin.handle(cmd, arg, { db, today });
      if (r) return send(chatId, r.text, r.kb ? kb(r.kb) : {});
    } catch (e) { console.error("fin cmd", e); return send(chatId, "⚠️ Money command failed: " + esc(String((e as Error).message || e).slice(0, 200))); }
  }
  switch (cmd) {
    case "balance": case "bal": return send(chatId, await Q.balanceText(db));
    case "week": case "month": return send(chatId, await Q.periodText(db, cmd as "week" | "month", today, /^(last|prev)/i.test(arg) ? -1 : 0));
    case "start":
    case "help":
      return send(chatId, HELP);

    // ----- Life OS -----
    case "day":
    case "plan": {
      const S = await Life.loadLife(db, 7), D = S.days[today] || {}, P = Life.dayPlan(S.life, D, today), sc = Life.dayScore(S.life, D, today);
      return send(chatId, `🗓 <b>${prettyDate(today)}</b> · ${MODE_LABEL[P.mode] || P.mode} · score ${sc.pct}%\n\n` + planText(S, today, Life.istNow().min), kb(habitKeyboard(S, today)));
    }
    case "late": {
      const end = parseTime(arg || "8pm");
      if (!end) return send(chatId, "Use: /late 8pm  or  /late 19:30");
      await Life.patch(db, `days/${today}`, { date: today, office: { mode: "late", end } });
      const S = await Life.loadLife(db, 2);
      return send(chatId, `🏛 Office until ${Life.t12(end)}. Evening moved:\n\n` + planText(S, today, Life.istNow().min));
    }
    case "office":
    case "normal":
    case "leave":
    case "holiday": {
      const mode = cmd === "office" || cmd === "normal" ? "work" : cmd;
      await Life.patch(db, `days/${today}`, { date: today, office: { mode } });
      const S = await Life.loadLife(db, 2);
      return send(chatId, `✅ Today is set to <b>${MODE_LABEL[mode]}</b>.\n\n` + planText(S, today, Life.istNow().min));
    }
    case "habits":
    case "hab": {
      const S = await Life.loadLife(db, 2);
      return send(chatId, "Tap to tick today's habits:", kb(habitKeyboard(S, today)));
    }
    case "top": {
      const items = arg.split(/;|\n/).map((s) => s.trim()).filter(Boolean).slice(0, 3);
      if (!items.length) return send(chatId, "Use: /top finish SIR report; AIH 2 posts; park with kids");
      const d = Life.istNow().min >= 18 * 60 ? istDate(1) : today;
      await Life.patch(db, `days/${d}`, { date: d, top3: [...items, "", "", ""].slice(0, 3) });
      return send(chatId, `🎯 Top 3 for ${d === today ? "today" : "tomorrow"}:\n` + items.map((t, i) => `${i + 1}. ${esc(t)}`).join("\n"));
    }
    case "learn": {
      const m = arg.match(/^(\w+)\s+(\d+)/);
      const S = await Life.loadLife(db, 2), C = Life.lifeCfg(S.life);
      const tr = m && C.tracks.find((t: any) => t.k === m[1].toLowerCase() || t.n.toLowerCase().startsWith(m[1].toLowerCase()));
      if (!m || !tr) return send(chatId, "Use: /learn python 30\nSubjects: " + C.tracks.map((t: any) => t.k).join(", "));
      const D = S.days[today] || {}, nv = (Number(D.learn?.[tr.k]) || 0) + Number(m[2]);
      const tot = Object.entries(D.learn || {}).reduce((a: number, [k, v]) => a + (k === tr.k ? 0 : Number(v) || 0), 0) + nv;
      await Life.patch(db, `days/${today}`, { date: today, learn: { [tr.k]: nv }, ...(tot >= 45 ? { habits: { learn: true } } : {}) });
      return send(chatId, `📚 ${m[2]} min of ${tr.n} logged. Today: ${tot} min${tot >= 45 ? " ✅" : ""}.`);
    }
    case "spend":
    case "income":
    case "save": {
      const type = cmd === "spend" ? "expense" : cmd;
      const m = arg.match(/^₹?\s*(\d+(?:\.\d{1,2})?)\s*(.*)$/s);
      if (!m) return send(chatId, `Use: /${cmd} 250 ${cmd === "spend" ? "groceries" : cmd === "income" ? "salary" : "sip"}`);
      const note = m[2].trim(), cat = Life.finCat(type, note);
      const realType = type === "expense" && /EMI|Credit card/.test(cat) ? "emi" : type;
      await Life.addDoc(db, "fin", { date: today, type: realType, cat, amount: Number(m[1]), note });
      if (type === "expense") await Life.patch(db, `days/${today}`, { date: today, habits: { money: true } });
      const S = await Life.loadLife(db, 2), mon = today.slice(0, 7);
      const spent = S.fin.filter((f: any) => (f.date || "").startsWith(mon) && (f.type === "expense" || f.type === "emi")).reduce((a: number, f: any) => a + Number(f.amount || 0), 0);
      return send(chatId, `💰 ${rupees(Number(m[1]))} · ${esc(cat)}${note ? " · " + esc(note) : ""}\nPersonal spending this month: <b>${rupees(spent)}</b>`);
    }
    case "follow": {
      if (!arg) return send(chatId, "Use: /follow send AC-wise report @7nov");
      const words = arg.split(/\s+/), due = parseDue(words[words.length - 1] ?? "");
      if (due) words.pop();
      await Life.addDoc(db, "office", { title: words.join(" ").slice(0, 140), due, done: false, doneAt: null });
      return send(chatId, `🏛 Follow-up saved${due ? " for " + prettyDate(due) : ""}. Reminders only – keep voter data out.`);
    }
    case "date": {
      const m = arg.match(/^(\S+)\s+(.+?)(?:\s+(yearly|monthly|once))?$/i);
      const dt = m && (parseDue(m[1].startsWith("@") ? m[1] : "@" + m[1]) ?? null);
      if (!m || !dt) return send(chatId, "Use: /date 10dec Wedding anniversary yearly\n(or 2026-12-10; repeat: yearly, monthly or once)");
      const repeat = (m[3] || "yearly").toLowerCase().replace("once", "none");
      await Life.addDoc(db, "dates", { title: m[2].slice(0, 120), date: dt, repeat, area: /bill|fee|emi|insur|rent|tax/i.test(m[2]) ? "fin" : "family" });
      return send(chatId, `📅 Saved: ${esc(m[2])} – ${prettyDate(dt)}${repeat !== "none" ? ", every " + (repeat === "yearly" ? "year" : "month") : ""}.`);
    }
    case "win":
    case "lesson": {
      if (!arg) return send(chatId, `Use: /${cmd} your line`);
      await Life.patch(db, `days/${today}`, { date: today, [cmd === "win" ? "wins" : "lesson"]: arg.slice(0, 600) });
      return send(chatId, "📝 Saved to today's review.");
    }
    case "tips": {
      const S = await Life.loadLife(db, 14), rec = Life.recommend(S, today, await overdueCount());
      return send(chatId, rec.length ? "💡 <b>Suggestions</b>\n" + rec.join("\n") : "💡 Nothing to flag. You're on track.");
    }
    case "review": {
      await review(await Life.loadLife(db, 14));
      return;
    }
    case "app":
      return send(chatId, `📱 ABCD Planner: ${APP_URL}\nAndroid app: send /pair to connect it.`);
    case "pair": {
      const code = await App.newPairCode(db);
      return send(chatId, `📱 Pairing code: <code>${code}</code>\nType it in the ABD Life app within 10 minutes. Never share this code.`);
    }
    case "unpair": {
      await db.from("settings").upsert({ key: "app_tokens", value: "[]" });
      return send(chatId, "🔒 All phones are disconnected. Send /pair to connect again.");
    }

    // ----- Library -----
    case "library":
    case "lib":
    case "docs": {
      let q = db.from("library").select("id,title,category,file_name,size").order("id", { ascending: false }).limit(20);
      const cat = Lib.CATS.find((c) => c.toLowerCase() === arg.toLowerCase());
      if (cat) q = q.eq("category", cat);
      else if (arg) { const w = arg.replace(/[%_,()]/g, " ").trim(); q = q.or(`title.ilike.%${w}%,file_name.ilike.%${w}%,tags.ilike.%${w}%`); }
      const { data } = await q;
      if (!data?.length) return send(chatId, arg ? `Nothing in the Library matches “${esc(arg)}”.` : "📂 The Library is empty. Send any PDF or Word file here, with an optional caption like  #guide WordPress backup steps.");
      return send(chatId, `📂 <b>Library${cat ? " · " + cat : arg ? " · " + esc(arg) : ""}</b>\n` + data.map((r) => `${Lib.ICON[r.category] || "📄"} ${esc(r.title)} · /get_${r.id}`).join("\n") + "\n\nFolders: " + Lib.CATS.map((c) => "/lib " + c.toLowerCase()).join(" · "));
    }
    case "get": {
      const id = Number((arg.match(/\d+/) || [])[0]);
      if (!id) return send(chatId, "Use: /get 12  (numbers are shown in /library)");
      return sendLibItem(chatId, id);
    }
    case "apk": {
      const raw = await setting("latest_apk");
      if (!raw) return send(chatId, "No app build has been delivered yet.");
      const a = JSON.parse(raw);
      const cap = `📲 <b>ABD Life ${esc(a.v)}</b> – tap to install. It updates the app already on your phone.`;
      if (a.fid) { const r = await sendDoc(chatId, a.fid, a.name, cap); if (r?.ok) return; }
      const { data: blob } = await db.storage.from("apk").download(a.path);
      if (!blob) return send(chatId, "The APK file is missing in storage.");
      const r = await sendDoc(chatId, blob, a.name, cap);
      if (r?.result?.document?.file_id) await db.from("settings").upsert({ key: "latest_apk", value: JSON.stringify({ ...a, fid: r.result.document.file_id }) });
      return;
    }

    // ----- Knowledge Vault -----
    case "": {
      const urls = Vault.extractUrls(text, entities);
      if (urls.length) return saveLinksReply(chatId, urls, text);
      try { const accs = await Q.accounts(db), d = Q.parse(text, accs, today); if (d) return quickStart(chatId, d, accs); }
      catch (e) { console.error("quick", e); return send(chatId, "⚠️ Could not read that money entry: " + esc(String((e as Error).message || e).slice(0, 150))); }
      if (/^idea\s*:/i.test(text)) return saveIdeaReply(chatId, text);
      const { data: c } = await db.from("captures").insert({ kind: "pending", note: text.slice(0, 1000) }).select("id").single();
      return send(chatId, `What is this?\n<i>${esc(text.slice(0, 200))}</i>`, kb([[
        { text: "💡 Idea", callback_data: `cap:idea:${c!.id}` }, { text: "📝 Task", callback_data: `cap:task:${c!.id}` }, { text: "🗒 Note", callback_data: `cap:note:${c!.id}` }]]));
    }
    case "idea":
    case "i": {
      if (!arg) return send(chatId, "Use: /idea Telugu voice bot for GSWS FAQs #aih");
      return saveIdeaReply(chatId, arg);
    }
    case "link": {
      const urls = Vault.extractUrls(arg, entities);
      if (!urls.length) return send(chatId, "Send the link itself, e.g. https://github.com/owner/repo");
      return saveLinksReply(chatId, urls, arg);
    }
    case "vault": {
      const { data } = await db.from("captures").select("kind,synced").neq("kind", "pending");
      const by: Record<string, number> = {}; let waiting = 0;
      for (const r of data ?? []) { by[r.kind] = (by[r.kind] || 0) + 1; if (!r.synced) waiting++; }
      const hook = await setting("vault_hook");
      return send(chatId, `📚 <b>Knowledge Vault</b>\nGitHub repos: ${by.repo || 0}\nSkills & AI agents: ${by.skill || 0}\nWebsites & tools: ${by.website || 0}\nTech ideas: ${by.idea || 0}\n\n${hook ? (waiting ? `⏳ ${waiting} waiting to reach the sheet` : "✅ Sheet is up to date") : "⚠️ Sheet not connected yet – see the How to use tab, then send /vaulthook URL"}\n${SHEET_URL}`);
    }
    case "find": {
      if (arg.length < 2) return send(chatId, "Use: /find whisper");
      const q = arg.replace(/[%_,()]/g, " ").trim();
      const { data } = await db.from("captures").select("id,kind,title,url,description").neq("kind", "pending")
        .or(`title.ilike.%${q}%,description.ilike.%${q}%,tags.ilike.%${q}%,note.ilike.%${q}%,url.ilike.%${q}%`).order("id", { ascending: false }).limit(10);
      if (!data?.length) return send(chatId, `Nothing saved matches “${esc(arg)}”.`);
      return send(chatId, `🔎 <b>${data.length} found</b>\n` + data.map((r) => `• [${Vault.TAB[r.kind] || r.kind}] <b>${esc(r.title)}</b>${r.url ? "\n  " + esc(r.url) : ""}`).join("\n"));
    }
    case "vaulthook": {
      const u = arg.trim();
      if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) return send(chatId, "Send the Web app URL from Apps Script › Deploy. It looks like https://script.google.com/macros/s/…/exec");
      let ok = false; try { const r = await fetch(u, { redirect: "follow" }); ok = (await r.text()).includes('"ok":true'); } catch { /* */ }
      if (!ok) return send(chatId, "That link did not answer. Check the deployment is set to Execute as: Me and Who has access: Anyone, then send it again.");
      await db.from("settings").upsert({ key: "vault_hook", value: u });
      const f = await Vault.flush(db);
      return send(chatId, `✅ Vault sheet connected.${f.pushed ? ` ${f.pushed} saved item(s) sent to the sheet.` : ""}\nFrom now on, just send links or ideas here.`);
    }

    // ----- business (v1) -----
    case "task":
    case "t": {
      if (!arg) return send(chatId, "Write the task after /task, e.g. /task ags: call vendor tomorrow");
      const p = parseTask(arg);
      if (!p.title) return send(chatId, "The task text is empty.");
      const { data, error } = await db.from("items")
        .insert({ kind: "task", project: p.project, title: p.title.slice(0, 500), due: p.due, source: "telegram" })
        .select("id").single();
      if (error) return send(chatId, "Could not save: " + esc(error.message));
      return send(chatId, `📝 Task <b>#${data.id}</b> [${p.project}] ${esc(p.title)}${p.due ? " • " + prettyDate(p.due) : ""}`,
        { reply_markup: { inline_keyboard: [[{ text: "✅ Done", callback_data: `done:${data.id}` }]] } });
    }

    case "note":
    case "n": {
      if (!arg) return send(chatId, "Write the note after /note");
      const p = parseTask(arg);
      const noteText = p.project === "inbox" ? arg : arg.replace(/^[a-zA-Z]+\s*:\s*/, "");
      const { data, error } = await db.from("items")
        .insert({ kind: "note", project: p.project, title: noteText.slice(0, 500), source: "telegram" })
        .select("id").single();
      if (error) return send(chatId, "Could not save: " + esc(error.message));
      return send(chatId, `🗒 Note #${data.id} saved.`);
    }

    case "exp":
    case "e": {
      const m = arg.match(/^₹?\s*(\d+(?:\.\d{1,2})?)\s+(.+)$/s);
      if (!m) return send(chatId, "Use: /exp 499 hosting renewal  (personal spends: /spend)");
      const p = parseTask(m[2]);
      const { data, error } = await db.from("items")
        .insert({ kind: "expense", project: p.project, title: p.title.slice(0, 500), amount: Number(m[1]), source: "telegram" })
        .select("id").single();
      if (error) return send(chatId, "Could not save: " + esc(error.message));
      const total = await monthSpend();
      return send(chatId, `💸 ${rupees(Number(m[1]))} – ${esc(p.title)} (#${data.id})\nABD costs this month: <b>${rupees(total)}</b>`);
    }

    case "done":
    case "d": {
      const ids = (arg.match(/\d+/g) ?? []).map(Number);
      if (!ids.length) return send(chatId, "Use: /done 12  (or /done 12 15)");
      const out: string[] = [];
      for (const id of ids) {
        const row = await markDone(id);
        out.push(row ? `✅ #${row.id} ${esc(row.title)}` : `#${id} already done or not found`);
      }
      return send(chatId, out.join("\n"));
    }

    case "today": {
      const rows = await openTasks(true);
      if (!rows.length) return send(chatId, "🎉 Nothing due today.");
      return send(chatId, `<b>Today (${prettyDate(istDate())})</b>\n` + rows.map(itemLine).join("\n"), kb(doneButtons(rows)));
    }

    case "tasks": {
      const rows = await openTasks(false);
      if (!rows.length) return send(chatId, "No open tasks.");
      return send(chatId, `<b>Open tasks (${rows.length}${rows.length === 40 ? "+" : ""})</b>\n` + rows.map(itemLine).join("\n"), kb(doneButtons(rows)));
    }

    case "notes": {
      const { data } = await db.from("items").select("id,title,created_at").eq("kind", "note")
        .order("id", { ascending: false }).limit(10);
      if (!data?.length) return send(chatId, "No notes yet.");
      return send(chatId, "<b>Last notes</b>\n" + data.map((r) => `#${r.id} ${esc(r.title)}`).join("\n"));
    }

    case "spent": {
      const total = await monthSpend();
      const S = await Life.loadLife(db, 2), mon = today.slice(0, 7);
      const personal = S.fin.filter((f: any) => (f.date || "").startsWith(mon) && (f.type === "expense" || f.type === "emi")).reduce((a: number, f: any) => a + Number(f.amount || 0), 0);
      return send(chatId, `💸 This month\nABD costs: <b>${rupees(total)}</b>\nPersonal: <b>${rupees(personal)}</b>`);
    }

    case "sites":
      return send(chatId, await sitesText());

    case "siteon":
    case "siteoff": {
      const name = arg.toLowerCase();
      const { data } = await db.from("sites").update({ active: cmd === "siteon", fail_count: 0, alerted_down: false })
        .eq("name", name).select("name").maybeSingle();
      return send(chatId, data ? `${data.name}: monitoring ${cmd === "siteon" ? "on" : "off"}.` : "Unknown site. Sites: aih, ags, adyzio.");
    }

    case "posted": {
      const m = arg.match(/^(\d+)(?:\s*(?:of|\/)\s*(\d+))?/);
      if (!m) return send(chatId, "Use: /posted 3  or  /posted 3 of 5");
      const row: Record<string, unknown> = { day: istDate(), posted: Number(m[1]), updated_at: new Date().toISOString() };
      if (m[2]) row.planned = Number(m[2]);
      await db.from("posts_log").upsert(row);
      return send(chatId, `📰 AIH today: ${m[1]} posted${m[2] ? " of " + m[2] + " planned" : ""}.`);
    }

    case "backup": {
      const [kindRaw, ...rest] = arg.split(/\s+/);
      const kind = ["monthly_hdd", "github", "drive"].includes((kindRaw ?? "").toLowerCase()) ? kindRaw.toLowerCase() : null;
      if (!kind) return send(chatId, "Use: /backup monthly_hdd  (or github, drive) plus an optional note");
      await db.from("backup_log").insert({ kind, note: rest.join(" ").slice(0, 300) || null });
      return send(chatId, `💾 Backup logged: ${kind} on ${prettyDate(istDate())}.`);
    }

    default: {
      const g = cmd.match(/^get_(\d+)$/);
      if (g) return sendLibItem(chatId, Number(g[1]));
      return send(chatId, "Unknown command. Send /help");
    }
  }
}

// ---------- jobs ----------
async function monitor() {
  const { data: sites } = await db.from("sites").select("*").eq("active", true);
  const results: unknown[] = [];
  for (const s of sites ?? []) {
    const t0 = Date.now();
    let ok = false, code: number | null = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 15000);
      const r = await fetch(s.url, { redirect: "follow", signal: ctrl.signal, headers: { "user-agent": "ABD-Monitor/1.0" } });
      clearTimeout(timer);
      code = r.status;
      ok = r.status < 400;
      await r.body?.cancel();
    } catch { ok = false; }
    const ms = Date.now() - t0;
    await db.from("site_checks").insert({ site_id: s.id, ok, code, ms });

    const fail = ok ? 0 : s.fail_count + 1;
    let alerted = s.alerted_down;
    if (!ok && fail >= 2 && !s.alerted_down) {
      await sendOwner(`🔴 <b>${esc(s.name)} is DOWN</b>\n${esc(s.url)}\nCode: ${code ?? "no response"} (2 checks in a row)`);
      alerted = true;
    }
    if (ok && s.alerted_down) {
      await sendOwner(`🟢 <b>${esc(s.name)} is back up</b> (${ms} ms)`);
      alerted = false;
    }
    await db.from("sites").update({
      last_ok: ok, fail_count: fail, alerted_down: alerted, last_code: code, last_ms: ms, last_checked: new Date().toISOString(),
    }).eq("id", s.id);
    results.push({ site: s.name, ok, code, ms });
  }
  return results;
}

async function summary(kind: "morning" | "evening") {
  const S = await Life.loadLife(db, 14);
  if (kind === "morning") await brief(S); else await review(S);
  return { ok: true };
}

async function setup() {
  const secret = await setting("tg_secret");
  const url = `${Deno.env.get("SUPABASE_URL")}/functions/v1/abd-bot`;
  const hook = await tg("setWebhook", { url, secret_token: secret, allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
  const cmds = await tg("setMyCommands", {
    commands: [
      { command: "day", description: "Today's plan" },
      { command: "habits", description: "Tick today's habits" },
      { command: "late", description: "Late at office – /late 8pm" },
      { command: "top", description: "Top 3 – /top a; b; c" },
      { command: "spend", description: "Personal spend – /spend 250 groceries" },
      { command: "money", description: "Money this month – short, debt, EMI load" },
      { command: "due", description: "EMIs and card bills with Paid buttons" },
      { command: "emi", description: "Log an EMI – /emi L07 or /emi icici" },
      { command: "debt", description: "All loans, cards and people" },
      { command: "balance", description: "Account balances and card limits" },
      { command: "week", description: "This week: income, spending, net" },
      { command: "month", description: "This month: income, spending, net" },
      { command: "learn", description: "Log study – /learn python 30" },
      { command: "follow", description: "Office follow-up – /follow text @7nov" },
      { command: "date", description: "Birthday or bill – /date 10dec Title yearly" },
      { command: "today", description: "Tasks due today" },
      { command: "task", description: "Add a task – /task ags: text tomorrow" },
      { command: "done", description: "Finish a task – /done 12" },
      { command: "vault", description: "Knowledge Vault – counts and sheet link" },
      { command: "idea", description: "Save a tech idea – /idea text" },
      { command: "find", description: "Search saved links and ideas" },
      { command: "library", description: "Guides and documents" },
      { command: "apk", description: "Latest Android app" },
      { command: "tips", description: "Suggestions now" },
      { command: "review", description: "Evening review now" },
      { command: "help", description: "All commands" },
    ],
  });
  const me = await tg("getMe", {});
  return { webhook: hook, commands: cmds, bot: me?.result?.username ?? null };
}

// ---------- router ----------
Deno.serve(async (req) => {
  const url = new URL(req.url);
  const job = url.searchParams.get("job");
  const appOp = url.searchParams.get("app");
  try {
    if (appOp) return await App.handleApp(req, appOp, { db, parseTask, notify: (t: string) => sendOwner(t),
      sendLib: async (id: number) => { const o = await setting("owner_chat_id"); return o ? sendLibItem(o, id) : null; } });
    if (job === "apk") {
      await Lib.verifyGithub(req); // throws unless the call comes from this repo's own GitHub Actions build on main
      const fd = await req.formData();
      const file = fd.get("apk") as File | null;
      const v = String(fd.get("version") || "").replace(/[^\w.]/g, "").slice(0, 20) || "new";
      if (!file || file.size < 100_000) return new Response("no apk", { status: 400 });
      const name = `ABD-Life-${v}.apk`, path = name;
      const { error } = await db.storage.from("apk").upload(path, file, { contentType: "application/vnd.android.package-archive", upsert: true });
      if (error) return new Response("storage: " + error.message, { status: 500 });
      const owner = await setting("owner_chat_id");
      let fid: string | null = null;
      if (owner) {
        const r = await sendDoc(owner, file, name, `📲 <b>ABD Life ${esc(v)}</b> is ready.\nTap the file to install – it updates the app already on your phone. First time: Android asks to allow installs from Telegram once.`);
        fid = r?.result?.document?.file_id ?? null;
      }
      await db.from("settings").upsert({ key: "latest_apk", value: JSON.stringify({ v, name, path, fid, at: new Date().toISOString() }) });
      return Response.json({ ok: true, v, sent: Boolean(fid) });
    }
    if (job) {
      const key = await setting("cron_key");
      if (!key || req.headers.get("x-abd-key") !== key) return new Response("forbidden", { status: 403 });
      let out: unknown;
      if (job === "monitor") out = await monitor();
      else if (job === "tick") out = await tick();
      else if (job === "morning" || job === "evening") out = await summary(job);
      else if (job === "setup") out = await setup();
      else if (job === "ping") out = {
        ok: true, version: VERSION, token: Boolean(token()),
        similar: Object.keys(Deno.env.toObject()).filter((k) => /tele|bot|token/i.test(k) && !k.startsWith("SUPABASE")),
      };
      else return new Response("unknown job", { status: 400 });
      return Response.json(out);
    }
    if (req.method !== "POST") return new Response("ok");
    const secret = await setting("tg_secret");
    if (!secret || req.headers.get("x-telegram-bot-api-secret-token") !== secret) {
      return new Response("forbidden", { status: 403 });
    }
    const update = await req.json();
    await handleUpdate(update);
    return new Response("ok");
  } catch (e) {
    console.error(e);
    if (appOp) return new Response(JSON.stringify({ error: "Server error: " + String(e).slice(0, 200) }), { status: 500, headers: { ...App.CORS, "content-type": "application/json" } });
    // Always 200 to Telegram so it does not retry forever; errors are in the function logs.
    return new Response(job ? JSON.stringify({ error: String(e) }) : "ok", { status: job ? 500 : 200 });
  }
});
