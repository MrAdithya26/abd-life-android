// Knowledge Vault for the ABD bot – v2.1.0 (5 Nov 2026)
// Plain messages with links → classified, enriched and appended to the "ABD Knowledge Vault" Google Sheet
// through a small Apps Script web app (settings.vault_hook). Rows are kept in public.captures first,
// so nothing is lost if the sheet is not connected yet; unsynced rows are pushed on every tick.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

const VENTURES = ["aih", "ags", "adyzio", "adygeek", "abd"];
const SKILL_RE = /\b(skills?|claude|mcp|agents?|agentic|prompts?|copilot|cursor|llm[- ]?tools?|gpts?|plugins?|subagents?)\b/i;
const CATS: [RegExp, string][] = [
  [/\b(ai|llm|gpt|claude|gemini|openai|ollama|rag|agent|ml|machine learning|diffusion|transformer|chatbot)\b/i, "AI & LLM"],
  [/\b(n8n|automation|workflow|zapier|scraper|scraping|crawler|bot|cron)\b/i, "Automation"],
  [/\b(sql|pandas|excel|sheets|power ?bi|tableau|dashboard|analytics|data)\b/i, "Data & analytics"],
  [/\b(wordpress|woocommerce|seo|cms|blog|theme|plugin)\b/i, "WordPress & SEO"],
  [/\b(react|next\.?js|vue|svelte|tailwind|css|html|frontend|web ?app|website builder)\b/i, "Web dev"],
  [/\b(android|ios|flutter|react native|capacitor|kotlin|mobile)\b/i, "Mobile"],
  [/\b(security|cyber|pentest|vulnerab|owasp|privacy|encrypt)\b/i, "Security"],
  [/\b(docker|kubernetes|devops|deploy|hosting|server|self-?host|vps|supabase|firebase)\b/i, "Hosting & DevOps"],
  [/\b(affiliate|amazon|flipkart|deal|coupon|e-?commerce|shop)\b/i, "E-commerce"],
  [/\b(govt|government|scheme|notification|recruitment|exam|scholarship|gsws|apcfss)\b/i, "Govt & jobs"],
  [/\b(course|tutorial|learn|roadmap|cheat ?sheet|book|guide|interview)\b/i, "Learning"],
  [/\b(design|figma|icons?|fonts?|ui kit|canva|logo)\b/i, "Design"],
];
export const category = (s: string) => (CATS.find(([re]) => re.test(s)) || [, "Other"])[1] as string;

export function extractUrls(text: string, entities: any[] = []): string[] {
  const out = new Set<string>();
  for (const e of entities || []) if (e.type === "text_link" && e.url) out.add(e.url);
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>"')]+/gi)) out.add(m[0].replace(/[.,;:!?]+$/, ""));
  for (const m of text.matchAll(/(?:^|\s)((?:www\.|github\.com\/)[^\s<>"')]+)/gi)) out.add("https://" + m[1].replace(/[.,;:!?]+$/, ""));
  return [...out].slice(0, 5);
}
export function tagsOf(text: string) {
  const tags = [...text.matchAll(/#([\p{L}\p{N}_-]{2,30})/gu)].map((m) => m[1].toLowerCase());
  return { tags: tags.filter((t) => !VENTURES.includes(t)).join(", "), venture: tags.filter((t) => VENTURES.includes(t)).join(", ") };
}
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/\s+/g, " ").trim();

async function fetchText(url: string, ms = 8000, headers: Record<string, string> = {}) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { redirect: "follow", signal: ctrl.signal, headers: { "user-agent": "Mozilla/5.0 (ABD-Vault/1.0)", ...headers } });
    const reader = r.body?.getReader(); let txt = "", n = 0;
    if (reader) { const dec = new TextDecoder(); while (n < 250_000) { const { done, value } = await reader.read(); if (done) break; n += value.length; txt += dec.decode(value, { stream: true }); } try { await reader.cancel(); } catch { /* */ } }
    return { ok: r.ok, status: r.status, url: r.url, text: txt };
  } finally { clearTimeout(t); }
}

export async function enrich(url: string) {
  const gh = url.match(/^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(\/[^?#]*)?/i);
  if (gh && !["orgs", "topics", "settings", "marketplace", "features", "sponsors"].includes(gh[1].toLowerCase())) {
    const repo = gh[2].replace(/\.git$/, "");
    try {
      const r = await fetchText(`https://api.github.com/repos/${gh[1]}/${repo}`, 8000, { accept: "application/vnd.github+json" });
      if (r.ok) {
        const j = JSON.parse(r.text);
        const blob = [j.full_name, j.description, (j.topics || []).join(" "), gh[3] || ""].join(" ");
        const skill = SKILL_RE.test(blob) || /SKILL\.md/i.test(gh[3] || "");
        return { kind: skill ? "skill" : "repo", title: j.full_name, url: j.html_url + (gh[3] && gh[3] !== "/" ? gh[3] : ""),
          description: (j.description || "").slice(0, 400), stars: j.stargazers_count ?? null, language: j.language || "",
          category: category(blob), extraTags: (j.topics || []).slice(0, 5).join(", ") };
      }
    } catch { /* fall through */ }
    return { kind: SKILL_RE.test(url) ? "skill" : "repo", title: `${gh[1]}/${repo}`, url, description: "", stars: null, language: "", category: category(url), extraTags: "" };
  }
  let title = "", desc = "";
  try {
    const r = await fetchText(url);
    const h = r.text;
    const meta = (name: string) => (h.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']*)`, "i")) ||
      h.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["']${name}["']`, "i")) || [])[1] || "";
    title = decode(meta("og:title") || (h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
    desc = decode(meta("description") || meta("og:description"));
  } catch { /* site blocked or slow: keep the link */ }
  const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } })();
  const blob = `${title} ${desc} ${url}`;
  return { kind: SKILL_RE.test(blob) && /skill|mcp|agent|prompt/i.test(blob) ? "skill" : "website", title: (title || host).slice(0, 200), url,
    description: desc.slice(0, 400), stars: null, language: "", category: category(blob), extraTags: "" };
}

export async function flush(db: SupabaseClient) {
  const { data: s } = await db.from("settings").select("key,value").in("key", ["vault_hook", "sheet_secret"]);
  const hook = s?.find((x) => x.key === "vault_hook")?.value, secret = s?.find((x) => x.key === "sheet_secret")?.value;
  if (!hook || !secret) return { pushed: 0, reason: "not connected" };
  const { data: rows } = await db.from("captures").select("*").eq("synced", false).neq("kind", "pending").order("id").limit(25);
  if (!rows?.length) return { pushed: 0 };
  const added = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
  const payload = { secret, rows: rows.map((r) => ({ ...r, added: added(r.created_at) })) };
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 25000);
  try {
    const r = await fetch(hook, { method: "POST", body: JSON.stringify(payload), headers: { "content-type": "text/plain;charset=utf-8" }, redirect: "follow", signal: ctrl.signal });
    const txt = await r.text(); let j: any = {}; try { j = JSON.parse(txt); } catch { /* */ }
    if (!j.ok) return { pushed: 0, reason: j.error || `sheet answered ${r.status}` };
    const ids = (j.ids || []).map(Number);
    if (ids.length) await db.from("captures").update({ synced: true }).in("id", ids);
    return { pushed: ids.length };
  } catch (e) { return { pushed: 0, reason: String(e) }; } finally { clearTimeout(t); }
}

export async function saveLinks(db: SupabaseClient, urls: string[], text: string) {
  const { tags, venture } = tagsOf(text);
  let note = text; for (const u of urls) note = note.replace(u, " ").replace(u.replace(/^https:\/\//, ""), " ");
  note = note.replace(/#[\p{L}\p{N}_-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 500);
  const res: any[] = [];
  for (const u of urls) {
    const { data: dup } = await db.from("captures").select("id,kind,title,created_at").eq("url", u).maybeSingle();
    if (dup) { res.push({ dup: true, ...dup }); continue; }
    const e = await enrich(u);
    const row = { kind: e.kind, title: e.title, url: e.url, category: e.category, description: e.description,
      tags: [tags, e.extraTags].filter(Boolean).join(", "), venture, stars: e.stars, language: e.language, note };
    const { data, error } = await db.from("captures").insert(row).select("id").single();
    if (error) { const { data: d2 } = await db.from("captures").select("id,kind,title,created_at").eq("url", e.url).maybeSingle(); res.push(d2 ? { dup: true, ...d2 } : { error: error.message, url: u }); continue; }
    res.push({ id: data.id, ...row });
  }
  return res;
}

export async function saveIdea(db: SupabaseClient, text: string, pendingId?: number) {
  const { tags, venture } = tagsOf(text);
  const clean = text.replace(/^idea\s*:\s*/i, "").trim();
  const row = { kind: "idea", title: clean.replace(/#[\p{L}\p{N}_-]+/gu, "").trim().slice(0, 90), description: clean.slice(0, 1000),
    category: category(clean), tags, venture, note: "" };
  if (pendingId) { const { data } = await db.from("captures").update(row).eq("id", pendingId).select("id").maybeSingle(); return data?.id; }
  const { data } = await db.from("captures").insert(row).select("id").single();
  return data?.id;
}

export const TAB: Record<string, string> = { repo: "GitHub Repos", skill: "Skills & AI Agents", website: "Websites & Tools", idea: "Tech Ideas" };
