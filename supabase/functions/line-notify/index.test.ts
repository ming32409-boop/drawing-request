// line-notify 函式測試：用假的 Supabase 與 LINE 回應，不連真正的服務。
// 執行：LINE_NOTIFY_TEST=1 deno test --allow-env --allow-net=127.0.0.1 supabase/functions/line-notify/
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildDevMessage, buildMessage, devLink, handle, itemsLine, type Deps, type DevNotice, type Notice } from "./index.ts";

const URL_ = "https://example-project.supabase.co";
const ORIGIN = "https://ming32409-boop.github.io";

function notice(over: Partial<Notice> = {}): Notice {
  return {
    id: 1, kind: "待第一關簽核", line_user_id: "U" + "a".repeat(32), doc_no: "DOC-20261113-001",
    applicant: "示範申請人", department: "品管課", data_types: ["圖面", "材質證明"],
    items: "AB-CD-123456-1/示範固定座\nAB-CD-123457-2/示範支架", purpose: "提供給客戶", is_external: true,
    stage1_reason: null, stage2_reason: null, delivery_method: null, ...over,
  };
}

function makeDeps(opts: { notices?: Notice[]; devNotices?: DevNotice[] | "missing"; lineStatus?: number; token?: string | null } = {}) {
  const pushes: { to: string; text: string; auth: string }[] = [];
  const finished: { p_id: number; p_ok: boolean; p_error: string | null }[] = [];
  const devFinished: { p_id: number; p_ok: boolean; p_error: string | null }[] = [];
  const env: Record<string, string> = { SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: "svc" };
  if (opts.token !== null) env.LINE_CHANNEL_ACCESS_TOKEN = opts.token ?? "line-token";
  const fakeFetch: typeof fetch = async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    const body = req.body ? await req.text() : "";
    const j = (o: unknown, status = 200) =>
      new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (req.url === `${URL_}/rest/v1/rpc/claim_notifications`) return j(opts.notices ?? [notice()]);
    if (req.url === `${URL_}/rest/v1/rpc/finish_notification`) { finished.push(JSON.parse(body)); return new Response(null, { status: 204 }); }
    if (req.url === `${URL_}/rest/v1/rpc/claim_dev_notifications`) {
      return opts.devNotices === "missing" ? j({ message: "function claim_dev_notifications does not exist" }, 404) : j(opts.devNotices ?? []);
    }
    if (req.url === `${URL_}/rest/v1/rpc/finish_dev_notification`) { devFinished.push(JSON.parse(body)); return new Response(null, { status: 204 }); }
    if (req.url === "https://api.line.me/v2/bot/message/push") {
      const b = JSON.parse(body);
      pushes.push({ to: b.to, text: b.messages[0].text, auth: req.headers.get("authorization") ?? "" });
      const st = opts.lineStatus ?? 200;
      return st === 200 ? j({}) : j({ message: "The request body has 1 error(s)" }, st);
    }
    return j({ message: "unexpected " + req.url }, 500);
  };
  const deps: Deps = { env: (n) => env[n], fetch: fakeFetch, createClient };
  return { deps, pushes, finished, devFinished };
}

const post = (origin = ORIGIN) => new Request("https://fn.local/line-notify", { method: "POST", headers: { Origin: origin } });

Deno.test("sends_pending_notifications_and_marks_sent", async () => {
  const { deps, pushes, finished } = makeDeps({ notices: [notice(), notice({ id: 2, kind: "已發放", delivery_method: "雲端連結" })] });
  const res = await handle(post(), deps);
  assertEquals(await res.json(), { sent: 2, failed: 0 });
  assertEquals(pushes.length, 2);
  assertEquals(pushes[0].to, "U" + "a".repeat(32));
  assertEquals(pushes[0].auth, "Bearer line-token");
  assertEquals(finished, [{ p_id: 1, p_ok: true, p_error: null }, { p_id: 2, p_ok: true, p_error: null }]);
});

Deno.test("records_line_errors_for_retry", async () => {
  const { deps, finished } = makeDeps({ lineStatus: 400 });
  const res = await handle(post(), deps);
  assertEquals(await res.json(), { sent: 0, failed: 1 });
  assertEquals(finished[0].p_ok, false);
  assertStringIncludes(finished[0].p_error!, "LINE 400");
});

Deno.test("requires_access_token_secret", async () => {
  const { deps, pushes } = makeDeps({ token: null });
  const res = await handle(post(), deps);
  assertEquals(res.status, 500);
  assertEquals(pushes.length, 0);
});

Deno.test("rejects_other_origins_and_methods", async () => {
  const { deps } = makeDeps();
  assertEquals((await handle(post("https://evil.example"), deps)).status, 403);
  assertEquals((await handle(new Request("https://fn.local/line-notify"), deps)).status, 405);
});

Deno.test("message_texts", () => {
  const m1 = buildMessage(notice());
  assertStringIncludes(m1, "【待簽核】");
  assertStringIncludes(m1, "DOC-20261113-001");
  assertStringIncludes(m1, "示範申請人（品管課）");
  assertStringIncludes(m1, "（另 1 筆）");
  assertStringIncludes(m1, "⚠ 外部用途");
  assertStringIncludes(m1, "?tab=review");
  assertStringIncludes(buildMessage(notice({ kind: "待第二關簽核" })), "【待核發】");
  assertStringIncludes(buildMessage(notice({ kind: "待發放" })), "?tab=issue");
  const rej = buildMessage(notice({ kind: "已駁回", stage1_reason: "用途不明" }));
  assertStringIncludes(rej, "原因：用途不明");
  assertStringIncludes(rej, "?tab=mine");
  assert(!buildMessage(notice({ is_external: false })).includes("外部用途"));
});

Deno.test("links_open_the_specific_request", () => {
  assertStringIncludes(buildMessage(notice()), "?tab=review&doc=DOC-20261113-001");
  assertStringIncludes(buildMessage(notice({ kind: "待發放" })), "?tab=issue&doc=DOC-20261113-001");
  assertStringIncludes(buildMessage(notice({ kind: "已發放", delivery_method: "Email" })), "?tab=mine&doc=DOC-20261113-001");
});

Deno.test("delivered_message_includes_link_or_note", () => {
  const m = buildMessage(notice({ kind: "已發放", delivery_method: "雲端連結", delivery_note: "https://drive.example.invalid/abc" }));
  assertStringIncludes(m, "連結／備註：https://drive.example.invalid/abc");
  assert(!buildMessage(notice({ kind: "已發放", delivery_method: "Email", delivery_note: null })).includes("連結／備註"));
});

Deno.test("new_account_message_for_admins", () => {
  const m = buildMessage(notice({
    kind: "新帳號待啟用", subject_name: "示範新人", doc_no: null as unknown as string, data_types: null as unknown as string[],
    items: null as unknown as string,
  }));
  assertStringIncludes(m, "【新帳號待啟用】示範新人");
  assertStringIncludes(m, "?tab=admin");
  assert(!m.includes("單號"));
});

Deno.test("account_activated_message", () => {
  const m = buildMessage(notice({
    kind: "帳號已開通", subject_name: "示範新人", doc_no: null as unknown as string, data_types: null as unknown as string[],
    items: null as unknown as string,
  }));
  assertStringIncludes(m, "【帳號已開通】示範新人 你好");
  assertStringIncludes(m, "?tab=new");
  assert(!m.includes("單號"));
});

// ---------- 管理看板查詢 LINE 用量 ----------
function makeQuotaDeps(opts: { role?: Record<string, boolean> | null; lineOk?: boolean } = {}) {
  const calls: string[] = [];
  const env: Record<string, string> = { SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: "svc", LINE_CHANNEL_ACCESS_TOKEN: "line-token" };
  const fakeFetch: typeof fetch = async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    const u = new URL(req.url);
    calls.push(req.method + " " + u.origin + u.pathname);
    const j = (o: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(status === 204 || req.method === "HEAD" ? null : JSON.stringify(o), { status, headers: { "content-type": "application/json", ...headers } });
    if (u.pathname === "/auth/v1/user") {
      return req.headers.get("authorization") === "Bearer user-jwt" ? j({ id: "user-1", aud: "authenticated" }) : j({ message: "invalid" }, 401);
    }
    if (u.pathname === "/rest/v1/profiles") {
      return opts.role === null ? j({ code: "PGRST116", message: "no rows" }, 406) : j(opts.role ?? { active: true, is_admin: false, is_issuer: true, is_dcc: false });
    }
    if (u.pathname === "/rest/v1/notifications") return j(null, 200, { "content-range": "*/2" });
    if (req.url === "https://api.line.me/v2/bot/message/quota") {
      if (req.headers.get("authorization") !== "Bearer line-token") return j({}, 401);
      return opts.lineOk === false ? j({ message: "error" }, 500) : j({ type: "limited", value: 200 });
    }
    if (req.url === "https://api.line.me/v2/bot/message/quota/consumption") return j({ totalUsage: 170 });
    if (u.pathname === "/rest/v1/rpc/claim_notifications") return j([]);
    return j({ message: "unexpected " + req.url }, 500);
  };
  return { deps: { env: (n: string) => env[n], fetch: fakeFetch, createClient } as Deps, calls };
}
const quotaReq = (jwt: string | null) => new Request("https://fn.local/line-notify", {
  method: "POST", headers: { Origin: ORIGIN, "content-type": "application/json", ...(jwt ? { Authorization: "Bearer " + jwt } : {}) },
  body: JSON.stringify({ action: "quota" }),
});

Deno.test("quota_returns_usage_for_dashboard_roles", async () => {
  const { deps, calls } = makeQuotaDeps();
  const res = await handle(quotaReq("user-jwt"), deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { type: "limited", limit: 200, used: 170, failed: 2 });
  assert(!calls.some((c) => c.includes("claim_notifications")), "quota request must not send notifications");
});

Deno.test("quota_requires_login_and_role", async () => {
  assertEquals((await handle(quotaReq(null), makeQuotaDeps().deps)).status, 401);
  assertEquals((await handle(quotaReq("bad-jwt"), makeQuotaDeps().deps)).status, 401);
  const applicant = makeQuotaDeps({ role: { active: true, is_admin: false, is_issuer: false, is_dcc: false } });
  assertEquals((await handle(quotaReq("user-jwt"), applicant.deps)).status, 403);
  const inactive = makeQuotaDeps({ role: { active: false, is_admin: true, is_issuer: false, is_dcc: false } });
  assertEquals((await handle(quotaReq("user-jwt"), inactive.deps)).status, 403);
});

Deno.test("quota_reports_line_errors", async () => {
  const res = await handle(quotaReq("user-jwt"), makeQuotaDeps({ lineOk: false }).deps);
  assertEquals(res.status, 502);
});

Deno.test("month_start_is_taipei_midnight", async () => {
  const { monthStartTaipei } = await import("./index.ts");
  // 台灣時間 12/1 00:30 ＝ UTC 11/30 16:30，本月起點應是 UTC 11/30 16:00
  assertEquals(monthStartTaipei(new Date("2026-11-30T16:30:00Z")), "2026-11-30T16:00:00.000Z");
  assertEquals(monthStartTaipei(new Date("2026-11-27T03:00:00Z")), "2026-10-31T16:00:00.000Z");
});

Deno.test("source_format_is_flagged_in_review_messages", () => {
  const base = { id: 1, line_user_id: "U" + "1".repeat(32), doc_no: "DOC-20261201-001", applicant: "示範甲", department: "開發部",
    data_types: ["圖面"], items: "A-1/示範", purpose: "設計參考", is_external: false, stage1_reason: null, stage2_reason: null, delivery_method: null };
  const plain = buildMessage({ ...base, kind: "待第一關簽核", formats: ["2D PDF"] });
  assert(plain.includes("格式：2D PDF") && !plain.includes("3D 原始檔"), "plain request shows formats only");
  for (const kind of ["待第一關簽核", "待第二關簽核", "待發放"]) {
    const m = buildMessage({ ...base, kind, formats: ["2D PDF", "3D 原始檔"] });
    const lines = m.split("\n");
    assert(lines[0].includes("【含 3D 原始檔】"), kind + ": title flags source files");
    assert(lines[1].startsWith("⚠ 含 3D 原始檔"), kind + ": warning right under the title");
    assert(m.includes("格式：2D PDF、3D 原始檔"), kind + ": formats listed");
  }
  const old = buildMessage({ ...base, kind: "待第一關簽核" });
  assert(!old.includes("格式："), "older rows without formats still work");
});

Deno.test("text_only_requests_use_application_content_wording", () => {
  assertEquals(itemsLine("A-1/示範\nB-2/示範二"), "品號：A-1/示範（另 1 筆）");
  assertEquals(itemsLine("測試報告/成功大學 φ48.6 圓盤系統施工架 1.8×1.8m（STK500）"), "申請內容：測試報告：成功大學 φ48.6 圓盤系統施工架 1.8×1.8m（STK500）");
  assertEquals(itemsLine("材質證明/平面調整座材質證明\n測試報告/成功大學 示範"), "申請內容：材質證明：平面調整座材質證明（另 1 筆）");
  const m = buildMessage({ id: 1, kind: "待第一關簽核", line_user_id: "U" + "1".repeat(32), doc_no: "DOC-20261201-001", applicant: "示範甲",
    department: "開發部", data_types: ["材質證明"], items: "材質證明/平面調整座材質證明", purpose: "設計參考", is_external: false,
    stage1_reason: null, stage2_reason: null, delivery_method: null, formats: ["2D PDF"] });
  assert(m.includes("申請內容：材質證明：平面調整座材質證明") && !m.includes("品號："), "notice wording for material-only request");
});

// ---------- 開發確認 ----------
function devNotice(over: Partial<DevNotice> = {}): DevNotice {
  return { id: 91, kind: "待業務確認", line_user_id: "U" + "b".repeat(32), case_no: "DEV-20261203-001",
    sample_name: "示範輔助桿 0.25m", sales_name: "示範業務", reason: null, ...over };
}

Deno.test("dev_sends_dev_notifications_after_request_notifications", async () => {
  const { deps, pushes, finished, devFinished } = makeDeps({ devNotices: [devNotice(), devNotice({ id: 92, kind: "已簽認" })] });
  const res = await handle(post(), deps);
  assertEquals(await res.json(), { sent: 3, failed: 0 });
  assertEquals(pushes.length, 3);
  assertEquals(finished.length, 1);
  assertEquals(devFinished, [{ p_id: 91, p_ok: true, p_error: null }, { p_id: 92, p_ok: true, p_error: null }]);
  assertStringIncludes(pushes[1].text, "【待確認】");
  assertEquals(pushes[1].to, "U" + "b".repeat(32));
});

Deno.test("dev_missing_dev_function_does_not_break_request_notifications", async () => {
  const { deps, pushes, finished } = makeDeps({ devNotices: "missing" });
  const res = await handle(post(), deps);
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { sent: 1, failed: 0 });
  assertEquals(pushes.length, 1);
  assertEquals(finished.length, 1);
});

Deno.test("dev_records_line_errors_for_retry", async () => {
  const { deps, devFinished } = makeDeps({ notices: [], devNotices: [devNotice()], lineStatus: 400 });
  const res = await handle(post(), deps);
  assertEquals(await res.json(), { sent: 0, failed: 1 });
  assertEquals(devFinished[0].p_ok, false);
  assertStringIncludes(devFinished[0].p_error!, "LINE 400");
});

Deno.test("dev_message_texts_and_links", () => {
  assertEquals(devLink("DEV-20261203-001"), "https://liff.line.me/2012594772-22NJxRHt?tab=dev&case=DEV-20261203-001");
  const kinds: [string, string][] = [
    ["待部門主管同意", "【待同意】示範業務 申請開發新產品"], ["待開發主管審核", "【待審核】示範業務"], ["待製圖", "【待製圖】"],
    ["申請已同意", "【已同意】"], ["申請退回", "【請補資料】"], ["申請未通過", "【未通過】"], ["申請撤回", "【已撤回】"], ["待本人簽核", "【待簽核】你提出的新產品"],
    ["待業務確認", "【待確認】"], ["待主管簽核", "【待簽核】業務 示範業務"], ["待董事長批示", "【待批示】有一個開發案請最高主管批示"],
    ["已簽認", "可交工固製作"], ["退回修改", "【退回修改】"], ["主管否決", "【主管否決】"], ["業務取消", "【業務取消】"], ["提醒", "【提醒】"],
  ];
  for (const [kind, want] of kinds) {
    const m = buildDevMessage(devNotice({ kind, reason: "孔位需要調整" }));
    assertStringIncludes(m, want);
    assertStringIncludes(m, "DEV-20261203-001");
    assertStringIncludes(m, "?tab=dev&case=DEV-20261203-001");
  }
  assertStringIncludes(buildDevMessage(devNotice({ kind: "退回修改", reason: "孔位需要調整" })), "原因：孔位需要調整");
  assertStringIncludes(buildDevMessage(devNotice({ kind: "申請退回", reason: "請附現場照片" })), "要補的：請附現場照片");
  assertStringIncludes(buildDevMessage(devNotice({ kind: "申請已同意", reason: "製圖：示範甲，預計 2027/01/15 完成" })), "預計 2027/01/15 完成");
  // 開發取消不發通知，所以沒有「開發取消」的訊息；未知種類也不會出錯
  assert(buildDevMessage(devNotice({ kind: "其他" })).includes("有新的進度"));
});
