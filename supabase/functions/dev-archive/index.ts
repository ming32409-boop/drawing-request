// 開發確認：結案 PDF 封存到 Google 雲端硬碟（由每天的自動備份 Apps Script 呼叫）
//
// POST {"action":"list","token":"bk_…"}
//   → 結案超過 30 天、已有結案 PDF、還沒封存的開發案，附上 10 分鐘有效的下載網址（PDF、最後一版圖面）
// POST {"action":"done","token":"bk_…","case_id":…,"pdf_sha256":…,"pdf_drive_id":…,"drawing_sha256":…,"drawing_drive_id":…}
//   → 資料庫核對 SHA-256 與備份碼後記下雲端硬碟檔案 ID，再刪掉這個案子在 Supabase Storage 上的所有檔案
//
// 權限：要「備份碼」（只存雜湊；在管理設定 → 系統產生）。資料庫函式只開放給後端（service_role）。
// 部署設定：關閉「Verify JWT」（Apps Script 沒有登入）。
// 機密：只用 Supabase 自動提供的 SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY，不需要另外設定。
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const BUCKET = "dev-files";
const DAYS = 30;

export type Deps = {
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
  createClient: typeof createClient;
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

function secretKey(env: Deps["env"]): string | undefined {
  const v = env("SUPABASE_SERVICE_ROLE_KEY");
  if (v) return v;
  const keys = env("SUPABASE_SECRET_KEYS");
  if (!keys) return undefined;
  try {
    const parsed = JSON.parse(keys);
    return parsed.default ?? (Object.values(parsed)[0] as string | undefined);
  } catch {
    return undefined;
  }
}

type Item = {
  case_id: string; case_no: string; sample_name: string; status: string; rev: number; closed_at: string;
  pdf_path: string; pdf_sha256: string; drawing_path: string; drawing_name: string; drawing_sha256: string;
};

async function list(admin: SupabaseClient, token: string): Promise<Response> {
  const { data, error } = await admin.rpc("dev_archive_list", { p_token: token, p_days: DAYS });
  if (error) return json({ error: error.message }, error.code === "28000" ? 401 : 400);
  const out = [];
  for (const it of (data ?? []) as Item[]) {
    const pdf = await admin.storage.from(BUCKET).createSignedUrl(it.pdf_path, 600);
    const drw = await admin.storage.from(BUCKET).createSignedUrl(it.drawing_path, 600);
    if (pdf.error || drw.error) {
      console.error(`signed url failed for ${it.case_no}: ${(pdf.error ?? drw.error)?.message}`);
      continue;   // 這件下次再試
    }
    out.push({ ...it, pdf_url: pdf.data.signedUrl, drawing_url: drw.data.signedUrl });
  }
  return json({ items: out });
}

async function done(admin: SupabaseClient, token: string, b: Record<string, unknown>): Promise<Response> {
  const { data, error } = await admin.rpc("dev_archive_done", {
    p_token: token, p_case: b.case_id, p_pdf_sha256: b.pdf_sha256, p_pdf_drive_id: b.pdf_drive_id,
    p_drawing_sha256: b.drawing_sha256, p_drawing_drive_id: b.drawing_drive_id,
  });
  if (error) return json({ error: error.message }, error.code === "28000" ? 401 : 400);
  const paths = ((data as { paths?: string[] })?.paths ?? []).filter((p) => typeof p === "string" && p.startsWith("dev/"));
  let deleted = 0;
  if (paths.length) {
    const rm = await admin.storage.from(BUCKET).remove(paths);
    if (rm.error) console.error(`remove failed for ${b.case_id}: ${rm.error.message}`);   // 資料庫已記封存；檔案下次手動清
    else deleted = rm.data?.length ?? 0;
  }
  return json({ case_no: (data as { case_no?: string })?.case_no, deleted });
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json({ error: "只接受 POST" }, 405);
  const url = deps.env("SUPABASE_URL");
  const secret = secretKey(deps.env);
  if (!url || !secret) return json({ error: "伺服器設定不完整" }, 500);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ error: "格式錯誤" }, 400); }
  const token = typeof b.token === "string" ? b.token.trim() : "";
  if (!token) return json({ error: "缺少備份碼" }, 401);
  const admin = deps.createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: deps.fetch },
  });
  if (b.action === "list") return list(admin, token);
  if (b.action === "done") return done(admin, token, b);
  return json({ error: "不明的動作" }, 400);
}

// 測試時（設定 DEV_ARCHIVE_TEST=1）不啟動伺服器
if (Deno.env.get("DEV_ARCHIVE_TEST") !== "1") {
  Deno.serve((req) => handle(req, { env: (n) => Deno.env.get(n), fetch, createClient }));
}
