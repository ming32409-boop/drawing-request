// dev-archive 函式測試：用假的 Supabase 回應，不連真正的服務。
// 執行：DEV_ARCHIVE_TEST=1 deno test --allow-env --allow-net=127.0.0.1 supabase/functions/dev-archive/
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { createClient } from "npm:@supabase/supabase-js@2";
import { handle, type Deps } from "./index.ts";

const URL_ = "https://example-project.supabase.co";
const CASE = "11111111-2222-4333-8444-555555555555";
const ITEM = {
  case_id: CASE, case_no: "DEV-20261101-001", sample_name: "示範輔助桿", status: "已簽認", rev: 1, closed_at: "2026-11-01T00:00:00Z",
  pdf_path: `dev/${CASE}/signed-r1-abc123.pdf`, pdf_sha256: "a".repeat(64),
  drawing_path: `dev/${CASE}/drawing-r1-def456.pdf`, drawing_name: "示範圖面.pdf", drawing_sha256: "b".repeat(64),
  drawings: [
    { item_no: 1, sample_name: "示範輔助桿", path: `dev/${CASE}/drawing-r1-def456.pdf`, name: "示範圖面.pdf", sha256: "b".repeat(64) },
    { item_no: 2, sample_name: "示範插銷座", path: `dev/${CASE}/drawing-r1-i2-ghi789.pdf`, name: "示範圖面2.pdf", sha256: "c".repeat(64) },
  ],
};

function makeDeps(opts: { listError?: string; doneError?: string } = {}) {
  const rpcs: { name: string; body: Record<string, unknown> }[] = [];
  const removed: string[][] = [];
  const env: Record<string, string> = { SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: "svc" };
  const fakeFetch: typeof fetch = async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    const text = req.body ? await req.text() : "";
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    const u = new URL(req.url);
    if (u.pathname === "/rest/v1/rpc/dev_archive_list") {
      rpcs.push({ name: "list", body: JSON.parse(text) });
      return opts.listError ? j({ code: "28000", message: opts.listError }, 401) : j([ITEM]);
    }
    if (u.pathname === "/rest/v1/rpc/dev_archive_done") {
      rpcs.push({ name: "done", body: JSON.parse(text) });
      return opts.doneError ? j({ code: "22023", message: opts.doneError }, 400)
        : j({ case_no: ITEM.case_no, paths: [ITEM.pdf_path, ITEM.drawing_path, `dev/${CASE}/sig-sales-r1-x.png`] });
    }
    if (u.pathname.startsWith("/storage/v1/object/sign/dev-files/")) {
      return j({ signedURL: "/object/sign/dev-files/" + u.pathname.split("/dev-files/")[1] + "?token=t" });
    }
    if (u.pathname === "/storage/v1/object/dev-files" && req.method === "DELETE") {
      const p = JSON.parse(text).prefixes as string[];
      removed.push(p);
      return j(p.map((name) => ({ name })));
    }
    return j({ message: "unexpected " + req.method + " " + u.pathname }, 500);
  };
  const deps: Deps = { env: (n) => env[n], fetch: fakeFetch, createClient };
  return { deps, rpcs, removed };
}
const post = (body: unknown) => new Request("https://fn.local/dev-archive", { method: "POST", body: JSON.stringify(body) });

Deno.test("list_returns_signed_urls", async () => {
  const { deps, rpcs } = makeDeps();
  const res = await handle(post({ action: "list", token: "bk_x" }), deps);
  assertEquals(res.status, 200);
  const b = await res.json();
  assertEquals(b.items.length, 1);
  assertStringIncludes(b.items[0].pdf_url, "/storage/v1/object/sign/dev-files/dev/");
  assertStringIncludes(b.items[0].drawing_url, "drawing-r1-def456.pdf");
  assertEquals(b.items[0].drawings.length, 2);
  assertStringIncludes(b.items[0].drawings[1].url, "drawing-r1-i2-ghi789.pdf");
  assertEquals(rpcs[0].body, { p_token: "bk_x", p_days: 30 });
});

Deno.test("wrong_token_is_401", async () => {
  const { deps } = makeDeps({ listError: "備份碼錯誤或已失效" });
  const res = await handle(post({ action: "list", token: "bk_bad" }), deps);
  assertEquals(res.status, 401);
  assertStringIncludes((await res.json()).error, "備份碼");
});

Deno.test("missing_token_or_bad_request", async () => {
  const { deps, rpcs } = makeDeps();
  assertEquals((await handle(post({ action: "list" }), deps)).status, 401);
  assertEquals((await handle(new Request("https://fn.local/dev-archive"), deps)).status, 405);
  assertEquals((await handle(post({ action: "other", token: "bk_x" }), deps)).status, 400);
  assertEquals(rpcs.length, 0);
});

Deno.test("done_marks_and_deletes_case_files", async () => {
  const { deps, rpcs, removed } = makeDeps();
  const res = await handle(post({ action: "done", token: "bk_x", case_id: CASE, pdf_sha256: "a".repeat(64), pdf_drive_id: "drive-1",
    drawing_sha256: "b".repeat(64), drawing_drive_id: "drive-2" }), deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { case_no: ITEM.case_no, deleted: 3 });
  assertEquals(rpcs[0].body.p_pdf_drive_id, "drive-1");
  assertEquals(removed[0].length, 3);
  assert(removed[0].every((p) => p.startsWith(`dev/${CASE}/`)));
});

Deno.test("done_passes_every_drawing", async () => {
  const { deps, rpcs } = makeDeps();
  const drawings = [{ item_no: 1, sha256: "b".repeat(64), drive_id: "drive-2" }, { item_no: 2, sha256: "c".repeat(64), drive_id: "drive-3" }];
  const res = await handle(post({ action: "done", token: "bk_x", case_id: CASE, pdf_sha256: "a".repeat(64), pdf_drive_id: "drive-1", drawings }), deps);
  assertEquals(res.status, 200);
  assertEquals(rpcs[0].body.p_drawings, drawings);
  assertEquals(rpcs[0].body.p_drawing_sha256, undefined);
});

Deno.test("done_refused_deletes_nothing", async () => {
  const { deps, removed } = makeDeps({ doneError: "SHA-256 不同" });
  const res = await handle(post({ action: "done", token: "bk_x", case_id: CASE }), deps);
  assertEquals(res.status, 400);
  assertEquals(removed.length, 0);
});
