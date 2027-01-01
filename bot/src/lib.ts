// Library (guides, instructions, references) and APK delivery for the ABD bot – v2.2.0 (5 Nov 2026)
// Files live in the private Supabase Storage bucket "library"; rows in public.library.
// New Android builds arrive from GitHub Actions at ?job=apk, proven by GitHub's own OIDC token (no stored secret).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";

export const CATS = ["Instructions", "Guides", "References", "Office", "Personal"];
const TAG_CAT: Record<string, string> = { instructions: "Instructions", instruction: "Instructions", howto: "Instructions", sop: "Instructions",
  guide: "Guides", guides: "Guides", tutorial: "Guides", reference: "References", references: "References", ref: "References",
  office: "Office", govt: "Office", personal: "Personal", family: "Personal" };
export const ICON: Record<string, string> = { Instructions: "🧾", Guides: "📘", References: "📚", Office: "🏛", Personal: "🏠" };
export const MAX = 20 * 1024 * 1024; // Telegram bots can download files up to 20 MB

export function parseCaption(caption: string, fileName: string) {
  const tags = [...(caption || "").matchAll(/#([\p{L}\p{N}_-]{2,30})/gu)].map((m) => m[1].toLowerCase());
  const cat = tags.map((t) => TAG_CAT[t]).find(Boolean) || null;
  const title = (caption || "").replace(/#[\p{L}\p{N}_-]+/gu, " ").replace(/\s+/g, " ").trim() || fileName.replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[_-]+/g, " ");
  return { title: title.slice(0, 160), category: cat, tags: tags.filter((t) => !TAG_CAT[t]).join(", ") };
}
const safeName = (n: string) => n.normalize("NFKD").replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "_").slice(-90) || "file";

export async function storeFile(db: SupabaseClient, blob: Blob, meta: { file_name: string; mime?: string; title: string; category?: string | null; tags?: string; source: string; tg_file_id?: string | null; note?: string }) {
  const path = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID().slice(0, 8)}-${safeName(meta.file_name)}`;
  const { error } = await db.storage.from("library").upload(path, blob, { contentType: meta.mime || "application/octet-stream", upsert: false });
  if (error) throw new Error("Storage: " + error.message);
  const { data, error: e2 } = await db.from("library").insert({ title: meta.title, category: meta.category || "References", file_name: meta.file_name,
    mime: meta.mime || null, size: blob.size, path, tg_file_id: meta.tg_file_id || null, tags: meta.tags || null, note: meta.note || null, source: meta.source }).select("*").single();
  if (e2) throw new Error(e2.message);
  return data;
}

export async function signedUrl(db: SupabaseClient, id: number) {
  const { data: row } = await db.from("library").select("path,file_name").eq("id", id).maybeSingle();
  if (!row) return null;
  const { data } = await db.storage.from("library").createSignedUrl(row.path, 3600, { download: row.file_name });
  return data?.signedUrl ?? null;
}

export async function remove(db: SupabaseClient, id: number) {
  const { data: row } = await db.from("library").select("path").eq("id", id).maybeSingle();
  if (!row) return false;
  await db.storage.from("library").remove([row.path]);
  await db.from("library").delete().eq("id", id);
  return true;
}

// ---------- GitHub Actions → APK ----------
const JWKS = createRemoteJWKSet(new URL("https://token.actions.githubusercontent.com/.well-known/jwks"));
export async function verifyGithub(req: Request) {
  const auth = req.headers.get("authorization") || "";
  const tok = auth.replace(/^Bearer\s+/i, "");
  if (!tok) throw new Error("no token");
  const { payload } = await jwtVerify(tok, JWKS, { issuer: "https://token.actions.githubusercontent.com", audience: "abd-bot" });
  if (String(payload.repository || "").toLowerCase() !== "mradithya26/abd-life-android") throw new Error("wrong repository");
  if (payload.ref !== "refs/heads/main") throw new Error("wrong branch");
  return payload;
}
