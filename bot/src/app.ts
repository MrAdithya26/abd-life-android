// Phone app API for the ABD bot – v2.4.0 (1 Jan 2027: money accounts, entry checks) – was v2.2.0 (1 Dec 2026): adds Money (?app=finance, ?app=fin_add, loans/cards/finset docs)
// v2.1.0 (5 Nov 2026)
// The Android app (ABD Life) calls  POST /functions/v1/abd-bot?app=<op>  with header x-device-token.
// A device gets its token once by pairing: /pair in Telegram gives a 6-digit code (10 min), the app sends it to ?app=pair.
// Only SHA-256 hashes of device tokens are stored (settings.app_tokens).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import * as Life from "./life.ts";
import * as Vault from "./vault.ts";
import * as Lib from "./lib.ts";

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, x-device-token",
  "access-control-allow-methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "content-type": "application/json" } });
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const LIFE_PATH = /^(days|goals|fin|dates|office|reviews|life|loans|cards|finset|accounts)\/[A-Za-z0-9_.:@+-]{1,80}$/;

type Deps = { db: SupabaseClient; parseTask: (s: string) => { project: string; title: string; due: string | null }; notify: (t: string) => Promise<unknown>; sendLib: (id: number) => Promise<unknown> };

async function getSetting(db: SupabaseClient, key: string) {
  const { data } = await db.from("settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

export async function newPairCode(db: SupabaseClient) {
  const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
  await db.from("settings").upsert({ key: "pair_code", value: JSON.stringify({ code, exp: Date.now() + 10 * 60_000, tries: 0 }) });
  return code;
}

// ---------- money entry checks (Phase 1, 1 Jan 2027) ----------
const FIN_TYPES = ["expense", "income", "transfer", "emi", "card", "lend", "borrow", "repay", "recv", "shop_sale", "shop_exp", "save"];
const ACC_KINDS = ["bank", "card", "cash", "loan"];
async function finError(db: SupabaseClient, d: any, path: string | null) {
  let cur: any = {};
  if (path) { const { data } = await db.from("life_store").select("data").eq("path", path).maybeSingle(); if (!data) return "Entry not found"; cur = data.data || {}; }
  const x = { ...cur, ...d };
  if (!FIN_TYPES.includes(x.type)) return "Unknown entry type";
  const a = Number(x.amount); if (!isFinite(a) || a <= 0 || a > 1e8) return "Amount must be more than 0";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x.date || ""))) return "Date must be YYYY-MM-DD";
  const ids = [x.account, x.toAccount].filter(Boolean);
  if (ids.length) {
    const { data } = await db.from("life_store").select("path,data").in("path", ids.map((i: string) => "accounts/" + i));
    if ((data ?? []).length !== new Set(ids).size) return "Account not found";
    if ((data ?? []).some((r: any) => r.data?.kind === "loan")) return "Loan accounts are not for entries";
  }
  if (x.type === "transfer") { if (!x.account || !x.toAccount) return "A transfer needs From and To accounts"; if (x.account === x.toAccount) return "From and To must differ"; }
  return null;
}
function accError(d: any, isNew = false) {
  if (isNew && !String(d.name || "").trim()) return "Account name is needed";
  if (d.kind !== undefined && !ACC_KINDS.includes(d.kind)) return "Kind must be bank, card, cash or loan";
  if (d.last4 !== undefined && d.last4 !== null && d.last4 !== "" && !/^\d{4}$/.test(String(d.last4))) return "Only the last 4 digits, please";
  for (const k of ["opening", "limit"]) if (d[k] !== undefined && d[k] !== null && d[k] !== "" && !isFinite(Number(d[k]))) return k + " must be a number";
  if (d.openingDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(d.openingDate))) return "Opening date must be YYYY-MM-DD";
  return null;
}

export async function handleApp(req: Request, op: string, d: Deps): Promise<Response> {
  const { db } = d;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { /* empty body */ }

  if (op === "pair") {
    const raw = await getSetting(db, "pair_code");
    const p = raw ? JSON.parse(raw) : null;
    if (!p || Date.now() > p.exp || p.tries >= 5) return json({ error: "Code expired. Send /pair to the bot for a new one." }, 401);
    if (String(body.code || "").trim() !== p.code) {
      await db.from("settings").upsert({ key: "pair_code", value: JSON.stringify({ ...p, tries: p.tries + 1 }) });
      return json({ error: "Wrong code." }, 401);
    }
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const list = JSON.parse((await getSetting(db, "app_tokens")) || "[]");
    list.push({ h: await sha(token), name: String(body.device || "Android phone").slice(0, 40), at: new Date().toISOString() });
    await db.from("settings").upsert({ key: "app_tokens", value: JSON.stringify(list.slice(-5)) });
    await db.from("settings").delete().eq("key", "pair_code");
    await d.notify(`📱 New device paired: <b>${String(body.device || "Android phone").slice(0, 40)}</b>. If this was not you, send /unpair.`);
    return json({ token });
  }

  // every other call needs a paired device
  const tok = req.headers.get("x-device-token") || "";
  const list = JSON.parse((await getSetting(db, "app_tokens")) || "[]");
  if (!tok) return json({ error: "Not paired" }, 401);
  const h = await sha(tok);
  if (!list.some((x: any) => x.h === h)) return json({ error: "Not paired" }, 401);

  const { date: today } = Life.istNow();
  switch (op) {
    case "load": {
      const from = Life.addDays(today, -21), to = Life.addDays(today, 30);
      const { data: rows } = await db.from("life_store").select("path,coll,data").in("coll", ["life", "days", "dates", "office", "fin", "goals", "reviews", "loans", "cards", "finset", "accounts"]);
      const out: any = { today, life: null, days: {}, dates: [], office: [], fin: [], goals: [], reviews: {}, loans: [], cards: [], finset: null, accounts: [] };
      for (const r of rows ?? []) {
        const id = r.path.split("/")[1];
        if (r.coll === "life") { if (id === "main") out.life = r.data; }
        else if (r.coll === "days") { if (id >= from && id <= to) out.days[id] = r.data; }
        else if (r.coll === "reviews") out.reviews[id] = r.data;
        else if (r.coll === "finset") { if (id === "main") out.finset = r.data; }
        else if (r.coll === "fin") { if ((r.data?.date || "") >= Life.addDays(today, -62)) out.fin.push({ id, ...r.data }); }
        else out[r.coll].push({ id, ...r.data });
      }
      const { data: tasks } = await db.from("items").select("id,project,title,due,source,planner_id").eq("kind", "task").eq("status", "open")
        .order("due", { ascending: true, nullsFirst: false }).order("id").limit(150);
      const { data: doneToday } = await db.from("items").select("id,project,title").eq("kind", "task").eq("status", "done").gte("done_at", today + "T00:00:00+05:30");
      const { data: caps } = await db.from("captures").select("id,kind,title,url,category,stars,language,created_at").neq("kind", "pending").order("id", { ascending: false }).limit(30);
      out.tasks = tasks ?? []; out.doneToday = doneToday ?? []; out.captures = caps ?? [];
      try { const { data: fx } = await db.rpc("abd_finance", { p: {} }); out.finance = fx; } catch { out.finance = null; }
      try { const { data: mx } = await db.rpc("abd_accounts", { p: {} }); out.money = mx; } catch { out.money = null; }
      return json(out);
    }
    case "patch": {
      if (!LIFE_PATH.test(String(body.path))) return json({ error: "bad path" }, 400);
      if (String(body.path).startsWith("fin/")) { const e = await finError(db, body.patch || {}, String(body.path)); if (e) return json({ error: e }, 400); }
      if (String(body.path).startsWith("accounts/")) { const e = accError(body.patch || {}); if (e) return json({ error: e }, 400); }
      return json({ data: await Life.patch(db, body.path, body.patch || {}) });
    }
    case "add": {
      if (!["goals", "fin", "dates", "office", "accounts"].includes(body.coll)) return json({ error: "bad collection" }, 400);
      if (body.coll === "fin") { const e = await finError(db, body.data || {}, null); if (e) return json({ error: e }, 400); }
      if (body.coll === "accounts") { const e = accError(body.data || {}, true); if (e) return json({ error: e }, 400); }
      return json({ id: await Life.addDoc(db, body.coll, { ...(body.data || {}), by: "app" }) });
    }
    case "del": {
      if (!/^(goals|fin|dates|office|loans|cards)\//.test(String(body.path)) || !LIFE_PATH.test(String(body.path))) return json({ error: "bad path" }, 400);
      await db.from("life_store").delete().eq("path", body.path);
      return json({ ok: true });
    }
    case "task_add": {
      const p = d.parseTask(String(body.text || ""));
      if (!p.title) return json({ error: "empty" }, 400);
      const { data, error } = await db.from("items").insert({ kind: "task", project: body.project || p.project, title: p.title.slice(0, 500), due: body.due || p.due, source: "app" }).select("id").single();
      if (error) return json({ error: error.message }, 400);
      return json({ id: data.id });
    }
    case "task_done": {
      await db.from("items").update(body.done === false ? { status: "open", done_at: null } : { status: "done", done_at: new Date().toISOString() }).eq("id", Number(body.id));
      return json({ ok: true });
    }
    case "task_due": { // reschedule
      await db.from("items").update({ due: body.due || null }).eq("id", Number(body.id)).eq("kind", "task");
      return json({ ok: true });
    }
    case "capture": {
      const text = String(body.text || "").trim();
      if (!text) return json({ error: "empty" }, 400);
      const urls = Vault.extractUrls(text);
      if (urls.length) { const res = await Vault.saveLinks(db, urls, text); await Vault.flush(db); return json({ saved: res }); }
      const id = await Vault.saveIdea(db, text); await Vault.flush(db);
      return json({ saved: [{ id, kind: "idea" }] });
    }
    case "lib_list": {
      const { data } = await db.from("library").select("id,title,category,file_name,mime,size,tags,created_at").order("id", { ascending: false }).limit(300);
      return json({ items: data ?? [] });
    }
    case "lib_upload": {
      const b64 = String(body.b64 || "");
      if (!b64 || b64.length > 14_500_000) return json({ error: "File too big. The app takes files up to 10 MB; send bigger ones (up to 20 MB) to the Telegram bot." }, 400);
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const name = String(body.name || "file").slice(0, 120);
      const meta = Lib.parseCaption(String(body.title || ""), name);
      const cat = Lib.CATS.includes(body.category) ? body.category : meta.category;
      const row = await Lib.storeFile(db, new Blob([bin], { type: body.mime || "application/octet-stream" }), { file_name: name, mime: body.mime, title: meta.title, category: cat, tags: meta.tags, source: "app" });
      return json({ item: row });
    }
    case "lib_url": {
      const url = await Lib.signedUrl(db, Number(body.id));
      return url ? json({ url }) : json({ error: "Not found" }, 404);
    }
    case "lib_send": {
      await d.sendLib(Number(body.id));
      return json({ ok: true });
    }
    case "lib_update": {
      const patch: Record<string, unknown> = {};
      if (Lib.CATS.includes(body.category)) patch.category = body.category;
      if (body.title) patch.title = String(body.title).slice(0, 160);
      await db.from("library").update(patch).eq("id", Number(body.id));
      return json({ ok: true });
    }
    case "lib_del": {
      return json({ ok: await Lib.remove(db, Number(body.id)) });
    }
    case "finance": { // Money screen: everything already worked out (same numbers as the bot)
      const month = /^\d{4}-\d{2}$/.test(String(body.month || "")) ? body.month : undefined;
      const { data, error } = await db.rpc("abd_finance", { p: month ? { month } : {} });
      if (error) return json({ error: error.message }, 400);
      return json({ finance: data });
    }
    case "fin_add": { // {type, amount, date?, loan?, card?, person?, cat?, note?}
      const { data, error } = await db.rpc("abd_fin_add", { p: { ...body, by: "app" } });
      if (error) return json({ error: error.message }, 400);
      return json(data);
    }
    case "fin_range": { // older entries for the dashboard: {from, to} YYYY-MM-DD, at most ~13 months
      const from = String(body.from || ""), to = String(body.to || today);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to || from < Life.addDays(today, -400)) return json({ error: "bad range" }, 400);
      const { data } = await db.from("life_store").select("path,data").eq("coll", "fin").gte("data->>date", from).lte("data->>date", to).limit(5000);
      return json({ fin: (data ?? []).map((r: any) => ({ id: r.path.split("/")[1], ...r.data })) });
    }
    case "tips": {
      const S = await Life.loadLife(db, 14);
      const { count } = await db.from("items").select("id", { count: "exact", head: true }).eq("kind", "task").eq("status", "open").lt("due", today);
      return json({ tips: Life.recommend(S, today, count ?? 0) });
    }
  }
  return json({ error: "unknown op" }, 400);
}
