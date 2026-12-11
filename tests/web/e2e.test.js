// 網頁端對端測試：網頁 →（把 Supabase API 請求轉成 SQL）→ 本機 PostgreSQL
// 資料庫函式、權限、RLS 都是真的；LINE（LIFF）與登入後端用假資料代替。
// 執行：tests/run_web_tests.sh
const { chromium, devices } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { Pool } = require('pg');
const ROOT = path.resolve(__dirname, '..', '..');
const UMD = fs.readFileSync(require.resolve('@supabase/supabase-js/dist/umd/supabase.js'));
const SB = require(ROOT + '/tests/web/config-url.js');
const PORT = 8790;
const PAGE = `http://localhost:${PORT}/`;
const pool = new Pool({ host: process.env.PGHOST || 'localhost', port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER || 'postgres', database: process.argv[2], max: 4 });

// 靜態網頁伺服器（只提供儲存庫根目錄的檔案）
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(new URL(req.url, PAGE).pathname).replace(/\/$/, '/index.html'));
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT);
// 截圖時關閉動畫，畫面才不會停在動畫中途
// 截圖用：SHOT_SCHEME=dark 時用深色模式開頁面（只影響外觀）
const RM = { reducedMotion: process.env.SHOT_DIR ? 'reduce' : 'no-preference', ...(process.env.SHOT_SCHEME === 'dark' ? { colorScheme: 'dark' } : {}) };
const shot = async (pg, name) => { if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png', fullPage: true }); };
// 頁內確認面板：測試時預設自動按「確定」並記下內容（和原本自動接受瀏覽器確認視窗一樣）；
// 要測面板本身時，在頁面上設定 window.__autoSheet = false。
const AUTO_SHEET = `(() => {
  window.__sheetLog = []; window.__autoSheet = true;
  new MutationObserver(() => {
    const s = document.getElementById('confirm-sheet');
    if (!s) return;
    if (s.hidden) { s.dataset.seen = ''; return; }
    if (s.dataset.seen === '1' || !window.__autoSheet) return;
    s.dataset.seen = '1';
    window.__sheetLog.push(s.querySelector('.sheet-title').textContent + '\\n' + s.querySelector('.sheet-body').textContent);
    const c = s.querySelector('.sheet-check');   // 要勾選才能確定的面板：自動勾選
    setTimeout(() => { if (c && !c.hidden) c.querySelector('input').click(); s.querySelector('.sheet-ok').click(); }, 0);
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
})();`;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwtFor = uid => b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: uid, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
const subOf = h => { try { return JSON.parse(Buffer.from((h || '').replace('Bearer ', '').split('.')[1], 'base64url').toString()).sub; } catch { return null; } };

async function asUser(uid, sql, params) {
  const c = await pool.connect();
  try {
    await c.query('begin'); await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claim.sub', $1, true)", [uid]);
    const r = await c.query(sql, params); await c.query('commit'); return r.rows;
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}
const REQ_COLS = `r.id, r.doc_no, r.created_at, r.status, r.is_external, r.department_id, r.department_other, r.data_types, r.items,
  r.purpose, r.purpose_other, r.formats, r.format_other, r.need_date, r.external_note, r.stage1_result, r.stage1_reason,
  r.stage2_result, r.stage2_reason, r.delivery_method, r.delivery_method_other, r.delivery_note, r.delivered_at, r.test_report_other, r.material_note,
  (select coalesce(json_agg(json_build_object('report_id', t.report_id, 'category', t.category, 'name', t.name, 'source', t.source, 'test_date', t.test_date)
     order by t.category, t.name), '[]') from public.request_test_reports t where t.request_id = r.id) as request_test_reports`;
const rpcArgs = {
  submit_request: `p_department_id => ($1::jsonb->>'p_department_id')::smallint, p_department_other => $1::jsonb->>'p_department_other',
    p_data_types => array(select jsonb_array_elements_text($1::jsonb->'p_data_types')), p_items => $1::jsonb->>'p_items',
    p_purpose => $1::jsonb->>'p_purpose', p_purpose_other => $1::jsonb->>'p_purpose_other',
    p_formats => array(select jsonb_array_elements_text($1::jsonb->'p_formats')), p_format_other => $1::jsonb->>'p_format_other',
    p_need_date => ($1::jsonb->>'p_need_date')::date, p_external_note => $1::jsonb->>'p_external_note'`,
  submit_request_items: `p_department_id => ($1::jsonb->>'p_department_id')::smallint, p_department_other => $1::jsonb->>'p_department_other',
    p_data_types => array(select jsonb_array_elements_text($1::jsonb->'p_data_types')), p_item_list => $1::jsonb->'p_item_list',
    p_purpose => $1::jsonb->>'p_purpose', p_purpose_other => $1::jsonb->>'p_purpose_other',
    p_formats => array(select jsonb_array_elements_text($1::jsonb->'p_formats')), p_format_other => $1::jsonb->>'p_format_other',
    p_need_date => ($1::jsonb->>'p_need_date')::date, p_external_note => $1::jsonb->>'p_external_note',
    p_test_reports => (select array_agg(x::smallint) from jsonb_array_elements_text(coalesce($1::jsonb->'p_test_reports', '[]')) x),
    p_test_report_other => $1::jsonb->>'p_test_report_other', p_material_note => $1::jsonb->>'p_material_note'`,
  search_test_reports: `p_q => $1::jsonb->>'p_q', p_category => $1::jsonb->>'p_category', p_dia => ($1::jsonb->>'p_dia')::numeric,
    p_size => $1::jsonb->>'p_size', p_material => $1::jsonb->>'p_material', p_limit => ($1::jsonb->>'p_limit')::int`,
  admin_import_test_reports: `p_base => $1::jsonb->>'p_base', p_rows => $1::jsonb->'p_rows',
    p_deactivate_missing => coalesce(($1::jsonb->>'p_deactivate_missing')::boolean, false)`,
  admin_save_test_report: `p_id => ($1::jsonb->>'p_id')::smallint, p_category => $1::jsonb->>'p_category', p_name => $1::jsonb->>'p_name',
    p_source => $1::jsonb->>'p_source', p_path => $1::jsonb->>'p_path', p_active => ($1::jsonb->>'p_active')::boolean`,
  search_products: `p_q => $1::jsonb->>'p_q', p_limit => ($1::jsonb->>'p_limit')::int`,
  import_products: `p_rows => $1::jsonb->'p_rows'`,
  deactivate_missing_products: `p_codes => array(select jsonb_array_elements_text($1::jsonb->'p_codes'))`,
  withdraw_request: `p_request_id => ($1::jsonb->>'p_request_id')::uuid`,
  admin_delete_user: `p_user_id => ($1::jsonb->>'p_user_id')::uuid`,
  set_away: `p_until => ($1::jsonb->>'p_until')::date, p_user_id => coalesce(($1::jsonb->>'p_user_id')::uuid, auth.uid())`,
  log_client_error: `p_message => $1::jsonb->>'p_message', p_detail => $1::jsonb->>'p_detail', p_version => $1::jsonb->>'p_version',
    p_page => $1::jsonb->>'p_page', p_view => $1::jsonb->>'p_view', p_user_agent => $1::jsonb->>'p_user_agent'`,
  admin_client_errors: `p_limit => ($1::jsonb->>'p_limit')::int`,
  deliver_request: `p_request_id => ($1::jsonb->>'p_request_id')::uuid, p_method => $1::jsonb->>'p_method',
    p_method_other => $1::jsonb->>'p_method_other', p_note => $1::jsonb->>'p_note'`,
  dashboard_data: `p_from => ($1::jsonb->>'p_from')::date, p_to => ($1::jsonb->>'p_to')::date`,
  dashboard_categories: `p_from => ($1::jsonb->>'p_from')::date, p_to => ($1::jsonb->>'p_to')::date`,
  search_requests: `p_q => $1::jsonb->>'p_q', p_status => $1::jsonb->>'p_status',
    p_department_id => ($1::jsonb->>'p_department_id')::smallint, p_limit => ($1::jsonb->>'p_limit')::int,
    p_offset => ($1::jsonb->>'p_offset')::int`,
  claim_request: `p_request_id => ($1::jsonb->>'p_request_id')::uuid, p_claim => ($1::jsonb->>'p_claim')::boolean`,
  review_request: `p_request_id => ($1::jsonb->>'p_request_id')::uuid, p_approve => ($1::jsonb->>'p_approve')::boolean,
    p_reason => $1::jsonb->>'p_reason'`,
};
let notifyCalls = 0;
const H = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*', 'content-type': 'application/json' };
const calls = [];
async function api(route) {
  const q = route.request(); const u = new URL(q.url()); const p = u.searchParams;
  if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: H });
  const reply = (body, status = 200) => route.fulfill({ status, headers: H, body: JSON.stringify(body) });
  const uid = subOf(q.headers()['authorization']);
  calls.push(q.method() + ' ' + u.pathname);
  try {
    // 模擬變慢或失敗一次：global.SLOW(u) 回傳要延遲的毫秒數；global.FAIL_ONCE(u) 為 true 時回 500（只一次）
    const slow = global.SLOW && global.SLOW(u);
    if (slow) await new Promise(r => setTimeout(r, slow));
    if (global.FAIL_ONCE && global.FAIL_ONCE(u)) { global.FAIL_ONCE = null; return reply({ message: 'simulated failure', code: 'XX000' }, 500); }
    if (u.pathname === '/functions/v1/line-notify') {
      // 管理看板查詢 LINE 用量（假資料，可由 global.QUOTA／QUOTA_FAIL 控制）
      if ((q.postData() || '').includes('"quota"')) {
        return global.QUOTA_FAIL ? reply({ error: 'LINE 回應錯誤' }, 502) : reply(global.QUOTA || { type: 'limited', limit: 200, used: 120, failed: 0 });
      }
      notifyCalls++; return reply({ sent: 0, failed: 0 });
    }
    if (u.pathname === '/functions/v1/line-login') {
      // 主畫面 App 的登入碼：以後端身分兌換（和 Edge Function 一樣呼叫 redeem_login_code）
      const body = JSON.parse(q.postData() || '{}');
      if (body.login_code !== undefined) {
        global.CODE_LOGINS = (global.CODE_LOGINS || 0) + 1;
        const c = await pool.connect();
        let r;
        try {
          await c.query('begin'); await c.query('set local role service_role');
          r = (await c.query('select public.redeem_login_code($1) as v', [body.login_code])).rows[0].v;
          await c.query('commit');
        } finally { c.release(); }
        if (!r || !r.line_user_id) return reply({ error: '登入碼錯誤、已過期或已使用，請在 LINE 裡重新取得', code: 'invalid_login_code' }, 401);
        const id = (await pool.query('select id from public.profiles where line_user_id = $1', [r.line_user_id])).rows[0].id;
        return reply({ access_token: jwtFor(id), refresh_token: 'r', expires_at: 9999999999 });
      }
      global.LINE_LOGINS = (global.LINE_LOGINS || 0) + 1;
      return reply({ access_token: jwtFor(global.CURRENT), refresh_token: 'r', expires_at: 9999999999 });
    }
    if (u.pathname === '/auth/v1/user') return reply({ id: uid, aud: 'authenticated', role: 'authenticated' });
    if (u.pathname.startsWith('/auth/v1/logout')) return route.fulfill({ status: 204, headers: H });
    // 管理設定：列出全部帳號、修改角色、部門的新增與修改（都以登入者身分執行，權限與觸發器都是真的）
    const SETTABLE = { profiles: ['active', 'is_admin', 'is_issuer', 'is_dcc'], departments: ['name', 'sort_order', 'active', 'manager_id'] };
    const tbl = u.pathname.replace('/rest/v1/', '');
    if (SETTABLE[tbl] && (q.method() === 'PATCH' || q.method() === 'POST')) {
      const body = JSON.parse(q.postData());
      const keys = Object.keys(body).filter(k => SETTABLE[tbl].includes(k));
      const vals = keys.map(k => body[k]);
      const ph = i => '$' + String(i + 1);
      const rows = q.method() === 'PATCH'
        ? await asUser(uid, 'update public.' + tbl + ' set ' + keys.map((k, i) => k + ' = ' + ph(i)).join(', ') +
            ' where id = ' + ph(keys.length) + ' returning id', [...vals, p.get('id').slice(3)])
        : await asUser(uid, 'insert into public.' + tbl + ' (' + keys.join(', ') + ') values (' +
            keys.map((k, i) => ph(i)).join(', ') + ') returning id', vals);
      return reply(rows, q.method() === 'POST' ? 201 : 200);
    }
    if (u.pathname === '/rest/v1/profiles' && !p.get('id')) {
      return reply(await asUser(uid, 'select id, display_name, is_admin, is_issuer, is_dcc, active, created_at, away_until from public.profiles'));
    }
    if (u.pathname === '/rest/v1/departments' && (p.get('select') || '').includes('sort_order')) {
      return reply(await asUser(uid, 'select id, name, sort_order, active, manager_id from public.departments order by sort_order, id'));
    }
    if (u.pathname === '/rest/v1/profiles') {
      const rows = await asUser(uid, 'select id, display_name, is_admin, is_issuer, is_dcc, active, away_until from public.profiles where id = $1', [p.get('id').slice(3)]);
      return q.headers()['accept'].includes('object') ? (rows.length ? reply(rows[0]) : reply({ code: 'PGRST116', message: 'no rows' }, 406)) : reply(rows);
    }
    if (u.pathname === '/rest/v1/test_reports') {
      const conds = [];
      if (p.get('active') === 'eq.true') conds.push('active');
      const ids = (p.get('id') || '').match(/^in\.\(([\d,]+)\)$/);
      if (ids) conds.push('id in (' + ids[1] + ')');
      return reply(await asUser(uid, 'select id, category, name, source, active, sort_order, test_date, note from public.test_reports' +
        (conds.length ? ' where ' + conds.join(' and ') : '') + ' order by test_date desc nulls first, sort_order, id'));
    }
    if (u.pathname === '/rest/v1/departments') return reply(await asUser(uid, 'select id, name, manager_id from public.departments where active order by sort_order, id'));
    if (u.pathname === '/rest/v1/requests' && p.get('status')) {
      if (global.LIST_FAIL) { global.LIST_FAIL = 0; return reply({ message: 'simulated failure', code: 'XX000' }, 500); }
      // 待我簽核：status=eq.X，可能有 department_id=in.(1,2)
      const ids = p.get('department_id') ? p.get('department_id').replace(/^in\.\(|\)$/g, '').split(',').map(Number) : null;
      return reply(await asUser(uid, `select ${REQ_COLS}, r.stage1_at, r.stage2_at, r.claimed_by, r.claimed_at,
          case when cp.id is null then null else json_build_object('display_name', cp.display_name) end as claimed_by_profile,
          (select json_agg(json_build_object('seq', ri.seq, 'code', ri.code, 'name', ri.name, 'note', ri.note, 'from_master', ri.from_master) order by ri.seq)
          from public.request_items ri where ri.request_id = r.id) as request_items,
          case when s2.id is null then null else json_build_object('display_name', s2.display_name) end as stage2_by_profile,
          json_build_object('display_name', ap.display_name) as applicant,
          case when s1.id is null then null else json_build_object('display_name', s1.display_name) end as stage1_by_profile,
          case when d.id is null then null else json_build_object('name', d.name) end as department
        from public.requests r left join public.departments d on d.id = r.department_id
        left join public.profiles ap on ap.id = r.applicant_id left join public.profiles s1 on s1.id = r.stage1_by left join public.profiles s2 on s2.id = r.stage2_by
        left join public.profiles cp on cp.id = r.claimed_by
        where r.status = $1 and ($2::smallint[] is null or r.department_id = any($2)) order by r.created_at limit 100`,
        [p.get('status').slice(3), ids]));
    }
    if (u.pathname === '/rest/v1/requests') {
      if (global.MINE_DELAY) await new Promise(r => setTimeout(r, global.MINE_DELAY));
      if (global.MINE_FAIL) { global.MINE_FAIL = 0; return reply({ message: 'simulated failure', code: 'XX000' }, 500); }
      return reply(await asUser(uid, `select ${REQ_COLS}, case when d.id is null then null else json_build_object('name', d.name,
            'manager', case when dm.id is null then null else json_build_object('display_name', dm.display_name) end) end as department,
          case when s1.id is null then null else json_build_object('display_name', s1.display_name) end as stage1_by_profile,
          case when s2.id is null then null else json_build_object('display_name', s2.display_name) end as stage2_by_profile,
          r.claimed_at, case when cp.id is null then null else json_build_object('display_name', cp.display_name) end as claimed_by_profile,
          (select json_agg(json_build_object('seq', ri.seq, 'code', ri.code, 'name', ri.name, 'note', ri.note, 'from_master', ri.from_master) order by ri.seq)
          from public.request_items ri where ri.request_id = r.id) as request_items
        from public.requests r left join public.departments d on d.id = r.department_id left join public.profiles cp on cp.id = r.claimed_by
        left join public.profiles dm on dm.id = d.manager_id left join public.profiles s1 on s1.id = r.stage1_by left join public.profiles s2 on s2.id = r.stage2_by
        where r.applicant_id = $1 order by r.created_at desc limit $2`, [p.get('applicant_id').slice(3), Number(p.get('limit'))]));
    }
    if (u.pathname === '/rest/v1/request_events') {
      return reply(await asUser(uid, `select e.action, e.stage, e.note, e.created_at,
        case when pr.id is null then null else json_build_object('display_name', pr.display_name) end as actor
        from public.request_events e left join public.profiles pr on pr.id = e.actor_id where e.request_id = $1 order by e.id`, [p.get('request_id').slice(3)]));
    }
    const m = u.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/);
    if (m && m[1] === 'product_summary') return reply((await asUser(uid, 'select public.product_summary() as v'))[0].v);
    if (m && m[1] === 'test_report_paths') return reply(await asUser(uid, 'select * from public.test_report_paths()'));
    if (m && ['create_login_code', 'create_backup_token', 'backup_status', 'test_report_filters', 'test_report_base'].includes(m[1])) return reply((await asUser(uid, `select public.${m[1]}() as v`))[0].v);
    if (m && m[1] === 'export_requests') {
      return reply(await asUser(uid, `select * from public.export_requests(p_from => ($1::jsonb->>'p_from')::date, p_to => ($1::jsonb->>'p_to')::date)`, [q.postData()]));
    }
    if (m && rpcArgs[m[1]]) {
      const rows = await asUser(uid, `select public.${m[1]}(${rpcArgs[m[1]]}) as v`, [q.postData()]);
      // global.PATCH_RPC[名稱](結果)：改寫回傳內容，測試資料量不夠時用（例如品號超過 8 個）
      return reply(global.PATCH_RPC && global.PATCH_RPC[m[1]] ? global.PATCH_RPC[m[1]](rows[0].v) : rows[0].v);
    }
    return reply({ message: 'unexpected ' + u.pathname }, 500);
  } catch (e) { return reply({ code: e.code, message: e.message }, 400); }
}

// 在 Node 裡執行 backup/google-apps-script.js：用假的 Google 服務（雲端硬碟存在記憶體、UrlFetchApp 直接呼叫本機資料庫）
function runAppsScript(token) {
  const vm = require('vm');
  const mails = [];
  const mkFolder = (name, parent) => ({ name, parent, folders: [], files: [],
    getName() { return this.name; },
    getFoldersByName(n) { const list = this.folders.filter(f => f.name === n); let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; },
    getFolders() { const list = this.folders.slice(); let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; },
    createFolder(n) { const f = mkFolder(n, this); this.folders.push(f); return f; },
    createFile(blob) { this.files.push(blob); return blob; },
    setTrashed() { this.parent.folders = this.parent.folders.filter(f => f !== this); },
  });
  const root = mkFolder('我的雲端硬碟', null);
  const fmt = (d, tz, f) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
    return f.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second);
  };
  let result = null;
  const sheets = [], trashed = [];
  const mkRange = (sheet, r, c, nr, nc) => {
    const g = { setValues(v) { sheet.cells.push({ r, c, v }); return g; }, setFontWeight() { return g; }, setBackground() { return g; },
      setVerticalAlignment() { return g; }, setWrap() { return g; }, createFilter() { sheet.filter = [r, c, nr, nc]; return g; },
      setNumberFormat(f) { sheet.formats.push({ c, f }); return g; } };
    return g;
  };
  const ctx = {
    console: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k === 'BACKUP_TOKEN' ? token : null) }) },
    UrlFetchApp: { fetch: url => url.includes('/rpc/backup_export') ? result : {
      getResponseCode: () => 200,
      getBlob: () => { const b = { data: 'xlsx-of-' + url.split('/d/')[1].split('/')[0], setName(n) { b.name = n; return b; } }; return b; } } },
    DriveApp: { getRootFolder: () => root, getFileById: id => ({ setTrashed: () => trashed.push(id) }) },
    SpreadsheetApp: {
      create: name => { const sh = { name: '', cells: [], formats: [], widths: {}, frozen: 0, filter: null,
          setName(n) { sh.name = n; }, getRange: (r, c, nr, nc) => mkRange(sh, r, c, nr, nc), setColumnWidth(i, w) { sh.widths[i] = w; }, setFrozenRows(n) { sh.frozen = n; } };
        const ss = { id: 'sheet' + (sheets.length + 1), name, tz: null, sheet: sh, getId: () => ss.id, setSpreadsheetTimeZone(t) { ss.tz = t; }, getSheets: () => [sh] };
        sheets.push(ss); return ss; },
      flush() {},
    },
    Utilities: { formatDate: fmt, newBlob: (data, type, name) => ({ data, type, name }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.invalid' }) },
    MailApp: { sendEmail: (to, subject, body) => mails.push({ to, subject, body }) },
    ScriptApp: { getOAuthToken: () => 'oauth-token' },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(ROOT + '/backup/google-apps-script.js', 'utf8'), ctx);
  return {
    mails, sheets, trashed, drive: { root, find: n => root.folders.find(f => f.name === n) },
    // UrlFetchApp 是同步的：先用資料庫（anon 身分）算好回應，再執行函式
    async run(fn) {
      let code = 200, text;
      const c = await pool.connect();
      try {
        await c.query('begin'); await c.query('set local role anon');
        text = JSON.stringify((await c.query('select public.backup_export($1) as v', [token])).rows[0].v);
        await c.query('commit');
      } catch (e) { await c.query('rollback'); code = 400; text = JSON.stringify({ message: e.message }); } finally { c.release(); }
      result = { getResponseCode: () => code, getContentText: () => text };
      return ctx[fn]();
    },
  };
}

(async () => {
  // Apps Script 備份程式的工具函式：CSV 與保留規則
  {
    const gs = require(ROOT + '/backup/google-apps-script.js');
    const csv = gs.toCsv([{ a: 1, b: 'x,"y"' }, { a: null, c: ['p', 'q'], b: '=SUM(A1)' }]);
    const want = 'a,b,c\r\n1,"x,""y""",\r\n,\'=SUM(A1),"[""p"",""q""]"\r\n';
    ok(csv === want, 'backup script: CSV quoting, arrays and formula guard');
    const del = gs.foldersToDelete(['2026-11-30', '2026-10-02', '2026-09-30', '2026-09-01', '2024-11-01', '2024-12-01', 'notes'], '2026-11-30', 60, 24);
    ok(del.join(',') === '2026-09-30,2024-11-01', 'backup script: keeps 60 days + 24 monthly, deletes the rest (' + del.join(',') + ')');
    ok(gs.taipeiTime('2026-11-13T07:37:33.726707+00:00') === '2026/11/13 15:37' && gs.taipeiTime('2026-11-30T17:05:00Z') === '2026/12/01 01:05', 'backup script: Taipei time');
    const rt = gs.readableTables({
      profiles: [{ id: 'u1', display_name: '示範甲', active: true, is_admin: false, is_issuer: false, is_dcc: true, away_until: 'infinity', created_at: '2026-11-01T00:00:00Z', line_user_id: 'U1' }],
      departments: [{ id: 1, name: '開發部', manager_id: 'u1', active: true, sort_order: 1 }],
      requests: [{ id: 'r1', doc_no: 'DOC-20261113-001', status: '已發放結案', applicant_id: 'u1', department_id: 1, department_other: null,
        data_types: ['圖面', '測試報告'], formats: ['2D PDF'], format_other: null, purpose: '其他', purpose_other: '示範', is_external: false,
        stage1_by: 'gone', created_at: '2026-11-13T07:37:33Z', new_col: 'x' }],
      request_items: [{ request_id: 'r1', seq: 1, code: 'A-1', name: '示範', note: null, from_master: false }],
      request_events: [{ id: 5, request_id: 'r1', action: '核准', stage: 2, actor_id: 'u1', note: null, created_at: '2026-11-13T08:00:00Z' }],
      products: [],
    });
    const rq = rt[0][1][0], ev = rt[2][1][0], pf = rt[3][1][0], dp = rt[4][1][0];
    ok(rt.map(x => x[0]).join(',') === '申請單,逐筆品項,簽核紀錄,帳號,部門,產品主檔,測試報告清單' && rq['申請人'] === '示範甲' && rq['所屬部門'] === '開發部' &&
       rq['申請資料別'] === '圖面、測試報告' && rq['申請用途'] === '其他（示範）' && rq['外部用途'] === '否' && rq['第一關簽核人'] === '（已刪除的帳號）' &&
       rq['產品筆數'] === 1 && rq['new_col'] === 'x' && !('department_other' in rq) && rt[1][1][0]['單號'] === 'DOC-20261113-001' && rt[1][1][0]['來源'] === '手動輸入' &&
       ev['關卡'] === '第二關' && ev['操作人'] === '示範甲' && pf['休假到'] === '直到關掉' && dp['部門主管'] === '示範甲',
       'backup script: readable tables (names, joins, Chinese headers, new columns kept)');
  }
  const U = { app: 'aaaaaaaa-0000-4000-8000-000000000001', mgr: 'aaaaaaaa-0000-4000-8000-000000000002', off: 'aaaaaaaa-0000-4000-8000-000000000003' };
  await pool.query(`insert into auth.users values ($1),($2),($3);
    insert into public.profiles (id, line_user_id, display_name, active) values
      ($1, 'U${'1'.repeat(32)}', '示範申請人', true), ($2, 'U${'2'.repeat(32)}', '示範主管', true), ($3, 'U${'3'.repeat(32)}', '示範新人', false);
    update public.departments set manager_id = $2 where name in ('品管課', '開發部');`.replace(/\$1/g, `'${U.app}'`).replace(/\$2/g, `'${U.mgr}'`).replace(/\$3/g, `'${U.off}'`));

  await pool.query(`insert into public.products (code, category, category_name, name, spec) values
    ('AB-CD-123456-1', 'FA', '示範類別', '示範固定座', 'φ20x40mm'),
    ('DW-001', 'DW', '示範類別', '示範槽鋼 2000', '紅丹漆'),
    ('DW-002', 'DW', '示範類別', '示範槽鋼 3000', '紅丹漆'),
    ('FA-T1/23-2', 'FA', '示範類別', '示範六角螺絲 W1/2', '電')`);
  // 逐筆填寫產品：items = [[品號, 品名, 備註?], ...]
  async function fillItems(pg, items) {
    while (await pg.locator('#item-list .item-card').count() > 1) await pg.locator('#item-list .item-card').last().locator('.item-remove').click();
    for (let k = 0; k < items.length; k++) {
      if (k > 0) await pg.click('#item-add');
      const card = pg.locator('#item-list .item-card').nth(k);
      if (await card.locator('.item-manual').isVisible()) await card.locator('.item-manual').click();
      if (await card.locator('.item-edit').isVisible()) await card.locator('.item-edit').click();
      if (await card.locator('.item-add-note').isVisible()) await card.locator('.item-add-note').click();
      await card.locator('.item-code').fill(items[k][0]);
      await card.locator('.item-name').fill(items[k][1]);
      await card.locator('.item-note').fill(items[k][2] || '');
    }
  }
  // App 圖示角標：記下最後設定的數字；iPhone 通知權限可以模擬
  const BADGE = `window.__badge = null; window.__permAsked = 0;
    navigator.setAppBadge = n => { window.__badge = n; return Promise.resolve(); };
    navigator.clearAppBadge = () => { window.__badge = 0; return Promise.resolve(); };
    if (window.Notification) {
      Object.defineProperty(Notification, 'permission', { configurable: true, get: () => localStorage.getItem('__perm') || 'default' });
      Notification.requestPermission = async () => { window.__permAsked++; localStorage.setItem('__perm', 'granted'); return 'granted'; };
    }`;
  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 13'], ...RM });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: PAGE.replace(/\/$/, '') });
  await ctx.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
    `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake.id.token-for-testing',getDecodedIDToken:()=>({sub:'U'+'9'.repeat(32)})};` }));
  await ctx.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
  await ctx.route(SB + '/**', api);
  await ctx.addInitScript(AUTO_SHEET);
  await ctx.addInitScript(BADGE);
  const p = await ctx.newPage();
  p.on('pageerror', e => ok(false, 'page error ' + e));
  const dialogs = [];
  p.on('dialog', d => { dialogs.push(d.message()); d.accept(); });

  global.CURRENT = U.app;
  await p.goto(PAGE);
  await p.waitForSelector('#tabs:not([hidden])');
  ok(await p.textContent('#who') === '示範申請人', 'header shows name');
  const pageVer = (fs.readFileSync(ROOT + '/index.html', 'utf8').match(/common\.js\?v=(\d+)/) || [])[1];
  ok(await p.textContent('#app-foot .app-version') === '版本 v' + pageVer, 'footer shows version v' + pageVer);
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/d-top.png' });
  ok(await p.locator('#view-new').isVisible(), 'default tab is 新增申請');
  ok((await p.$$eval('#department option', o => o.map(x => x.textContent))).join(',') === '請選擇,開發部,品管課,採購課,業務部,製造部,其他', 'department options from DB');

  // 空白送出
  const before = calls.length;
  await p.click('#submit-btn');
  ok(await p.textContent('[data-for=department]') === '請選擇所屬部門。' && await p.textContent('[data-for=data_types]') !== '' &&
     await p.textContent('[data-for=items]') !== '' && await p.textContent('[data-for=purpose]') !== '' && await p.textContent('[data-for=formats]') !== '', 'rejects_missing_required_fields');
  ok(!calls.slice(before).some(c => c.includes('rpc')), 'no RPC on invalid form');

  // 其他 需要說明
  await p.selectOption('#department', { label: '其他' });
  ok(await p.locator('#department_other').isVisible(), 'department 其他 shows explanation field');
  await p.selectOption('#purpose', '其他');
  await p.check('input[value="其他"][name=formats]');
  await p.click('#submit-btn');
  ok((await p.textContent('[data-for=department]')).includes('其他') && (await p.textContent('[data-for=purpose]')).includes('其他') && (await p.textContent('[data-for=formats]')).includes('其他'), 'rejects 其他 without explanation');
  await p.uncheck('input[value="其他"][name=formats]');

  // 伺服器端錯誤：採購課沒有主管
  await p.selectOption('#department', { label: '採購課' });
  await p.check('input[value="圖面"]');
  await fillItems(p, [['AB-CD-000001-1', '示範零件']]);
  await p.selectOption('#purpose', '設計參考');
  await p.check('input[value="2D PDF"]');
  // 勾選 3D 原始檔：申請人先看到紅色提醒
  ok(await p.locator('#source-note').isHidden(), '3D source: no notice by default');
  await p.check('input[value="3D 原始檔"]');
  ok(await p.locator('#source-note').isVisible() && (await p.textContent('#source-note')).includes('主管會特別審核'), '3D source: applicant sees a notice when choosing it');
  ok(await p.locator('#note-req').isVisible() && await p.locator('#note-hint').isVisible() && await p.locator('#extra-optional').isHidden() &&
     (await p.textContent('#note-label')) === '預計外發對象／原因', '3D source: the note becomes required');
  await p.click('#submit-btn');
  ok((await p.textContent('.field-error[data-for="external_note"]')).includes('給誰、為什麼'), '3D source: empty note blocks submit');
  await p.uncheck('input[value="3D 原始檔"]');
  ok(await p.locator('#source-note').isHidden(), '3D source: notice hides when unchecked');
  ok(await p.locator('#note-req').isHidden() && await p.locator('#extra-optional').isVisible(), 'note optional again when 3D source is unchecked');
  await p.click('#submit-btn');
  await p.waitForSelector('#form-message.error');
  ok((await p.textContent('#form-message')).includes('尚未設定部門主管'), 'server error shown: ' + await p.textContent('#form-message'));
  // 畫面上的錯誤自動記錄（帳號、版本、畫面、裝置）
  for (let i = 0; i < 20 && !(await pool.query(`select 1 from public.client_errors where message like '%尚未設定部門主管%'`)).rows.length; i++) await p.waitForTimeout(100);
  const ce = (await pool.query(`select user_id, version, page, view, user_agent, detail from public.client_errors where message like '%尚未設定部門主管%' order by id desc limit 1`)).rows[0];
  ok(ce && ce.user_id === U.app && ce.version === pageVer && ce.page === 'index' && ce.view === '新增申請' && ce.user_agent.includes('iPhone'),
     'client error logged with user, version, view and device');
  // 回報問題：自動附上版本、帳號、畫面、裝置、最近的錯誤；複製後貼到群組
  await p.click('#report-open');
  await p.waitForSelector('.report-sheet');
  await p.fill('#report-what', '送出時跳出紅字');
  const rpv = await p.textContent('.report-preview');
  ok(rpv.includes('版本：v' + pageVer) && rpv.includes('帳號：示範申請人') && rpv.includes('畫面：新增申請') && rpv.includes('裝置：iPhone・iOS') && rpv.includes('最近的錯誤：') && rpv.includes('尚未設定部門主管'),
     'report: preview includes version, account, view, device and recent error');
  await p.click('.report-copy');
  await p.waitForFunction(() => document.querySelector('.report-status').textContent.includes('已複製'));
  const repTxt = await p.evaluate(() => navigator.clipboard.readText());
  ok(repTxt.startsWith('【圖面申請 問題回報】\n發生什麼事：送出時跳出紅字') && repTxt.includes('開啟方式：'), 'report: copied text ready to paste');
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/report-sheet.png' });
  await p.keyboard.press('Escape');
  ok(await p.locator('.report-sheet').count() === 0, 'report: Esc closes');
  // 新版提示：網站上的版本比目前新 → 下方提示更新
  ok(await p.locator('.update-toast').count() === 0, 'update: no prompt when version is current');
  await p.route(/\?check=/, async r => { const res = await r.fetch(); r.fulfill({ response: res, body: (await res.text()).replace(/\?v=\d+/g, '?v=999') }); });
  await p.evaluate(() => window.Support.checkVersion());
  await p.waitForSelector('.update-toast');
  ok((await p.textContent('.update-toast')).includes('v999') && await p.locator('.update-toast .update-now').isVisible(), 'update: prompt shows new version with 更新 button');
  await p.waitForTimeout(400);
  const tb = await p.locator('.update-toast').boundingBox(), vw = p.viewportSize().width;
  ok(tb.x >= 0 && tb.x + tb.width <= vw && Math.abs(tb.x - (vw - tb.x - tb.width)) < 2, 'update: prompt centered and fully on screen');
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/update-toast.png' });
  await p.unroute(/\?check=/);
  await p.evaluate(() => document.querySelector('.update-toast').remove());

  // 逐筆檢查：錯誤標在那一筆，不呼叫後端；完全相同的品號不能重複，大小寫不同視為不同
  await fillItems(p, [['', '只有名稱'], ['AB-2', ''], ['AB-1', '示範甲'], ['AB-1', '示範乙'], ['ab-1', '示範丙']]);
  const nRpc = calls.filter(c => c.includes('rpc/submit')).length;
  await p.click('#submit-btn');
  const cardErr = k => p.locator('#item-list .item-card').nth(k).locator('.item-error').allTextContents().then(a => a.join(''));
  ok((await cardErr(0)).includes('請填寫產品編碼') && (await cardErr(1)).includes('請填寫品名') && (await cardErr(3)).includes('與第 3 筆的產品編碼相同') &&
     (await cardErr(2)) === '' && (await cardErr(4)) === '', 'item errors shown on each item (exact duplicates only)');
  ok((await p.textContent('[data-for=items]')).includes('3 個地方') && calls.filter(c => c.includes('rpc/submit')).length === nRpc, 'no RPC when items are invalid');
  // 錯誤清單：列出要修正的欄位，點了跳過去並把游標放進去
  ok((await p.textContent('#form-message .error-summary-title')).includes('1 個地方') &&
     (await p.locator('#form-message .error-summary .error-jump').allTextContents()).join() === '產品明細', 'error summary lists the fields to fix');
  await p.locator('#form-message .error-jump').click();
  ok(await p.locator('#item-list .item-card').first().locator('.item-code').evaluate(e => e === document.activeElement), 'error summary: tapping a field jumps to it');
  if (process.env.SHOT_DIR) await p.locator('.form-actions').screenshot({ path: process.env.SHOT_DIR + '/e-error-summary.png' });
  await p.locator('#item-list .item-card').first().locator('.item-code').fill('AB-0');
  ok(await p.locator('#form-message').isHidden(), 'error summary: closes once the listed field is being fixed');
  if (process.env.SHOT_DIR) await p.locator('.items-field').screenshot({ path: process.env.SHOT_DIR + '/d-item-error.png' });
  // 最多 10 筆
  for (let k = await p.locator('#item-list .item-card').count(); k < 10; k++) await p.click('#item-add');
  ok(await p.locator('#item-list .item-card').count() === 10 && await p.isDisabled('#item-add') &&
     (await p.textContent('#item-add')).includes('10 筆上限') && (await p.textContent('#items-count')) === '10／10 筆', 'at most 10 items');
  await fillItems(p, [['', '']]);
  ok(await p.locator('#item-list .item-card').count() === 1 && await p.isEnabled('#item-add'), 'removing items re-enables add');

  // 從產品主檔搜尋帶入：關鍵字可以是品名＋規格，鍵盤選擇
  await p.evaluate(() => window.ItemEditor.reset());   // 全新一張空白卡片
  const card0 = p.locator('#item-list .item-card').first();
  ok(await card0.locator('.item-search').isVisible() && await card0.locator('.item-code').isHidden() && await card0.locator('.item-manual').isVisible() &&
     await card0.locator('.item-note').isHidden() && await card0.locator('.item-add-note').isVisible(), 'empty product card shows only search (manual entry and note behind buttons)');
  await card0.locator('.item-search').fill('示範固定座 φ20');
  await card0.locator('.combo-option').first().waitFor();
  ok((await card0.locator('.combo-option').count()) === 1 && (await card0.locator('.item-search').getAttribute('aria-expanded')) === 'true', 'product search shows results');
  await card0.locator('.item-search').press('ArrowDown');
  await card0.locator('.item-search').press('Enter');
  ok(await card0.locator('.item-code').inputValue() === 'AB-CD-123456-1' && await card0.locator('.item-name').inputValue() === '示範固定座 φ20x40mm' &&
     (await card0.locator('.item-src').textContent()) === '產品主檔', 'picking a product fills code and name');
  ok(await card0.locator('.item-pick').isVisible() && (await card0.locator('.item-pick-code').textContent()) === 'AB-CD-123456-1' &&
     await card0.locator('.item-search').isHidden() && await card0.locator('.item-code').isHidden(), 'picked product collapses into a one-line summary');
  await card0.locator('.item-edit').click();
  ok(await card0.locator('.item-search').isVisible() && await card0.locator('.item-code').isVisible() &&
     await card0.locator('.item-search').evaluate(e => e === document.activeElement), '修改 opens the search and fields again');
  // 模糊搜尋＋手機：少打符號也找得到；打錯一個字標「相近」；收起鍵盤列表還在；點外面關閉；
  // 搜尋框在畫面底部時列表會捲到看得到的地方；中文 1 個字就能搜；點一下選取
  const s0 = card0.locator('.item-search'), lb0 = card0.locator('.combo-list');
  const codes0 = async () => (await card0.locator('.combo-option .opt-code').allTextContents()).join();
  await s0.fill('dw002');
  await p.waitForFunction(() => document.querySelector('#item-list .item-card .combo-option .opt-code')?.textContent === 'DW-002');
  ok(await codes0() === 'DW-002' && await card0.locator('.opt-fuzzy').count() === 0, 'fuzzy search: dw002 (no dash) finds DW-002');
  await s0.fill('示範固訂座');
  await card0.locator('.opt-fuzzy').first().waitFor();
  ok(await codes0() === 'AB-CD-123456-1' && (await card0.locator('.combo-note').textContent()).includes('相近'), 'fuzzy search: a typo shows 相近 results');
  if (process.env.SHOT_DIR) await card0.screenshot({ path: process.env.SHOT_DIR + '/d-items-fuzzy.png' });
  await s0.evaluate(e => e.blur());
  await p.waitForTimeout(200);
  ok(await lb0.isVisible() && (await s0.getAttribute('aria-expanded')) === 'true', 'mobile: closing the keyboard keeps the list open');
  await p.locator('.items-hint').tap();
  ok(await lb0.isHidden(), 'mobile: tapping outside closes the list');
  await s0.evaluate(e => window.scrollBy(0, e.getBoundingClientRect().bottom - window.innerHeight + 4));
  await s0.fill('座');
  await card0.locator('.combo-option').first().waitFor();
  ok(await lb0.evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight + 1 && r.height >= 60; }),
     'mobile: list near the bottom of the screen is scrolled into view');
  ok(await codes0() === 'AB-CD-123456-1', 'search: one Chinese character is enough');
  await card0.locator('.combo-option').first().tap();
  ok(await card0.locator('.item-code').inputValue() === 'AB-CD-123456-1' && await lb0.isHidden() &&
     await card0.locator('.item-add-note').evaluate(e => e === document.activeElement), 'mobile: tapping a result picks it');

  // 日期欄：iPhone Safari 的原生外觀會撐出卡片 → 改一般外觀，寬度不超過卡片
  ok(await p.locator('#need_date').evaluate(e => {
    const r = e.getBoundingClientRect(), c = e.parentElement.getBoundingClientRect();
    return getComputedStyle(e).appearance === 'none' && r.right <= c.right + 0.5 && r.left >= c.left - 0.5;
  }), 'need date: plain appearance, stays inside the card');

  await p.click('#item-add');
  const card1 = p.locator('#item-list .item-card').nth(1);
  await card1.locator('.item-search').fill('ZZ-不存在');
  await card1.locator('.combo-empty').waitFor();
  ok((await card1.locator('.combo-empty').textContent()).includes('手動輸入'), 'no match explains manual entry');
  await card1.locator('.combo-manual').click();
  ok(await card1.locator('.combo-list').isHidden() && await card1.locator('.item-code').evaluate(e => e === document.activeElement),
     '手動輸入 in the no-match list shows the fields and focuses 產品編碼');
  ok(await card1.locator('.item-search').isHidden() && await card1.locator('.item-use-search').isVisible(), 'manual entry: the search box is collapsed');
  await card1.locator('.item-use-search').click();
  ok(await card1.locator('.item-search').isVisible() && await card1.locator('.item-use-search').isHidden() &&
     await card1.locator('.item-search').evaluate(e => e === document.activeElement), 'manual entry: 改用搜尋帶入 opens the search again');
  await card1.locator('.item-add-note').click();
  await card1.locator('.item-code').fill('NEW-0001');
  await card1.locator('.item-name').fill('示範新零件（尚未建檔）');
  await card1.locator('.item-note').fill('第一次打樣');
  ok((await card1.locator('.item-src').textContent()) === '手動輸入', 'manual entry is labeled');
  if (process.env.SHOT_DIR) await p.locator('.items-field').screenshot({ path: process.env.SHOT_DIR + '/d-items.png' });

  // 成功送出（外部用途）
  await p.selectOption('#department', { label: '品管課' });
  await p.check('input[value="材質證明"]');
  ok(await p.locator('#material-field').isVisible() && await p.locator('#items-field').isVisible(), 'material: 材質證明 asks for a description; with 圖面 products stay');
  await p.fill('#material_note', '示範平面調整座材質證明');
  await p.selectOption('#purpose', '提供給客戶');
  ok(await p.locator('#external-note').isVisible(), 'external purpose warning shown');
  ok(await p.locator('#note-req').isVisible(), 'external purpose: the note becomes required');
  ok(await p.textContent('#items-count') === '2／10 筆', 'items count shows 2／10');
  const tomorrow = new Date(Date.now() + 86400000 + 8 * 3600000).toISOString().slice(0, 10);
  // 需要日期快速選
  await p.click('#need-date-chips [data-days="1"]');
  ok(await p.inputValue('#need_date') === tomorrow && (await p.getAttribute('#need-date-chips [data-days="1"]', 'aria-pressed')) === 'true',
     'need date: 明天 fills tomorrow and is marked');
  await p.click('#need-date-chips [data-days=""]');
  ok(await p.inputValue('#need_date') === '' && (await p.getAttribute('#need-date-chips [data-days=""]', 'aria-pressed')) === 'true', 'need date: 不指定 clears it');
  ok(await p.locator('#need-date-chips button').first().evaluate(e => getComputedStyle(e).borderRadius) === '10px' &&
     await p.locator('.brand-mark').first().evaluate(e => getComputedStyle(e).boxShadow) === 'none',
     'need date chips use 10px corners like the other choices; the app mark has no tinted shadow');
  await p.click('#need-date-chips [data-days="1"]');
  ok(await p.locator('#req-bar').isVisible() && (await p.textContent('#req-bar-text')) === '還有 1 項必填' &&
     (await p.textContent('#req-bar-go')) === '跳至：預計外發對象／原因 ↓', 'required bar: external use adds the note as the last required field');
  await p.click('#req-bar-go');
  ok(await p.locator('#external_note').evaluate(e => e === document.activeElement), 'required bar: 下一項 jumps to the field');
  await p.fill('#external_note', '示範客戶（虛構）');
  await p.locator('#external_note').evaluate(e => e.blur());
  ok(await p.locator('#req-bar').isHidden(), 'required bar: hidden once everything required is filled');
  await shot(p, 'd-form');
  await p.click('#submit-btn');
  await p.waitForSelector('#form-message.success');
  const msg = await p.textContent('#form-message');
  const doc1 = (msg.match(/DOC-\d{8}-\d{3}/) || [])[0];
  ok(!!doc1, 'submits and shows doc number: ' + msg);
  const extSheet = (await p.evaluate(() => window.__sheetLog)).find(m => m.includes('公司以外'));
  ok(extSheet && extSheet.includes('用途：提供給客戶（外部）') && extSheet.includes('AB-CD-123456-1') && extSheet.includes('給誰／原因：示範客戶（虛構）'),
     'external request: summary confirmed before submit');
  ok(await p.getAttribute('#form-message .message-link', 'href') === '#mine', 'success message links to 我的申請');
  ok((await p.getAttribute('#submit-btn', 'class')).includes('is-sent') && (await p.textContent('#submit-btn')) === '已送出', 'submit button shows sent state');
  await p.waitForFunction(() => document.getElementById('submit-btn').textContent === '送出申請');
  ok(!(await p.getAttribute('#submit-btn', 'class')).includes('is-sent'), 'submit button returns to normal');
  await p.click('#form-message .copy-btn');
  await p.waitForFunction(() => document.querySelector('#form-message .copy-btn').classList.contains('is-copied'));
  ok((await p.textContent('#form-message .copy-btn .copy-word')) === '已複製' && (await p.evaluate(() => navigator.clipboard.readText())) === doc1,
     'copy button copies the doc number');
  if (process.env.SHOT_DIR) await p.locator('.form-actions').screenshot({ path: process.env.SHOT_DIR + '/copy-doc.png' });
  if (process.env.SHOT_DIR) await p.locator('.form-actions').screenshot({ path: process.env.SHOT_DIR + '/e-success.png' });
  const row = (await pool.query('select * from public.requests where doc_no = $1', [doc1])).rows[0];
  ok(row && row.status === '申請主管簽核中' && row.is_external && row.data_types.join() === '圖面,材質證明' && row.applicant_id === U.app && row.need_date.toISOString && row.items.split('\n').length === 2 && row.material_note === '示範平面調整座材質證明', 'DB row correct');
  const its = (await pool.query('select code, name, note, from_master from public.request_items ri join public.requests r on r.id = ri.request_id where r.doc_no = $1 order by seq', [doc1])).rows;
  ok(its.length === 2 && its[0].code === 'AB-CD-123456-1' && its[0].from_master && its[1].code === 'NEW-0001' && !its[1].from_master && its[1].note === '第一次打樣',
     'items stored one by one with master flag and note');
  ok(await p.locator('#item-list .item-card').count() === 1 && await p.locator('#item-list .item-code').inputValue() === '' && !(await p.isChecked('input[value="圖面"]')), 'form resets after submit');
  // 30 天內自己申請過同一個品號：提醒（不擋）並可跳到那張單
  const dupCard = p.locator('#item-list .item-card').first();
  await dupCard.locator('.item-manual').click();
  await dupCard.locator('.item-code').fill('AB-CD-123456-1');
  await dupCard.locator('.item-dup').waitFor();
  ok((await dupCard.locator('.item-dup').textContent()).includes(doc1) && (await dupCard.locator('.item-dup').textContent()).includes('申請過這個品號'),
     'duplicate: a code I requested within 30 days shows a reminder');
  if (process.env.SHOT_DIR) await dupCard.screenshot({ path: process.env.SHOT_DIR + '/e-dup.png' });
  await dupCard.locator('.item-code').fill('AB-CD-999');
  ok(await dupCard.locator('.item-dup').isHidden(), 'duplicate: reminder goes away for another code');
  await p.evaluate(() => window.ItemEditor.reset());
  // 空白表單：下方提示還有幾項必填，按「下一項」跳到第一個沒填的
  const reqText = await p.textContent('#req-bar-text');
  ok(await p.locator('#req-bar').isVisible() && /^還有 [3-9] 項必填$/.test(reqText), 'required bar: blank form counts the required fields: ' + reqText);
  const reqBox = await p.locator('#req-bar').boundingBox(), vh = p.viewportSize().height;
  ok(reqBox && reqBox.y + reqBox.height <= vh + 1 && reqBox.y + reqBox.height >= vh - 2, 'required bar: sticks to the bottom of the screen');
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/e-req-bar.png' });
  const goFor = await p.getAttribute('#req-bar-go', 'data-for');
  await p.click('#req-bar-go');
  ok(await p.evaluate(f => { const a = document.activeElement; return !!a && (a.name === f || (f === 'items' && !!a.closest('.item-card'))); }, goFor),
     'required bar: 下一項 focuses the first missing field (' + goFor + ')');
  await p.locator('#item-list .item-search').first().focus();
  ok(await p.evaluate(() => document.getElementById('request-form').classList.contains('is-typing') &&
     (!matchMedia('(pointer: coarse)').matches || getComputedStyle(document.getElementById('req-bar')).display === 'none')),
     'required bar: hidden on phones while typing (keyboard up)');
  await p.locator('#item-list .item-search').first().evaluate(e => e.blur());
  // 依資料別檢查格式：只提醒
  const fw = () => p.locator('#format-warn');
  await p.check('input[value="樣品"]');
  await p.check('input[value="3D STEP或STP"]');
  ok(await fw().isVisible() && (await fw().textContent()).includes('「3D STEP或STP」用不到：樣品只提供紙本或實體') && (await fw().textContent()).includes('記得勾「紙本或實體」'),
     'format check: 樣品 with 3D STEP warns');
  if (process.env.SHOT_DIR) await p.locator('#formats').locator('..').screenshot({ path: process.env.SHOT_DIR + '/e-format-warn.png' });
  await p.uncheck('input[value="3D STEP或STP"]');
  await p.check('input[value="紙本或實體"][name=formats]');
  ok(await fw().isHidden(), 'format check: 樣品 with 紙本或實體 is fine');
  await p.uncheck('input[value="樣品"]');
  await p.check('input[value="材質證明"]');
  await p.check('input[value="3D 原始檔"]');
  ok((await fw().textContent()).includes('「3D 原始檔」用不到：材質證明只提供 2D PDF 或紙本或實體'), 'format check: 材質證明 with 3D 原始檔 warns');
  await p.check('input[value="圖面"]');
  ok(await fw().isHidden(), 'format check: with 圖面 any format is fine');
  for (const v of ['圖面', '材質證明']) await p.uncheck(`input[value="${v}"][name=data_types]`);
  for (const v of ['3D 原始檔', '紙本或實體']) await p.uncheck(`input[value="${v}"][name=formats]`);
  const qcId = String((await pool.query("select id from public.departments where name = '品管課'")).rows[0].id);
  ok(await p.inputValue('#department') === qcId, 'remembers last department after submit');
  // 草稿：填到一半關掉，重新開啟會還原；按「清除重填」清空但保留部門
  await p.check('input[value="樣品"]');
  await fillItems(p, [['DRAFT-1', '草稿測試'], ['DRAFT-2', '草稿第二筆', '備註也要留著']]);
  await p.waitForTimeout(700);
  await p.reload();
  await p.waitForSelector('#tabs:not([hidden])');
  ok(await p.locator('#item-list .item-card').count() === 2 && await p.locator('#item-list .item-code').nth(1).inputValue() === 'DRAFT-2' &&
     await p.locator('#item-list .item-note').nth(1).inputValue() === '備註也要留著' && await p.isChecked('input[value="樣品"]') &&
     (await p.textContent('#prefill-note')).includes('已還原'), 'draft restored after reopening (all items)');
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/e-draft.png' });
  await p.click('#draft-clear');
  ok(await p.locator('#item-list .item-card').count() === 1 && await p.locator('#item-list .item-code').inputValue() === '' &&
     !(await p.isChecked('input[value="樣品"]')) && await p.inputValue('#department') === qcId &&
     await p.locator('#prefill-note').isHidden(), 'clear draft empties form but keeps department');
  await p.reload();
  await p.waitForSelector('#tabs:not([hidden])');
  ok(await p.locator('#prefill-note').isHidden() && await p.locator('#item-list .item-code').inputValue() === '', 'cleared draft does not come back');

  // XSS 測試用第二筆：品名放 HTML；大小寫不同的品號可以一起送
  await p.selectOption('#department', { label: '品管課' });
  await p.check('input[value="樣品"]');
  await fillItems(p, [['X-1', '<img src=x onerror="window.__xss=1">'], ['x-1', '小寫的品號']]);
  await p.selectOption('#purpose', '設計參考');
  await p.check('input[value="3D STEP或STP"]');
  await p.click('#submit-btn');
  await p.waitForSelector('#form-message.success');
  const doc2 = (await p.textContent('#form-message')).match(/DOC-\d{8}-\d{3}/)[0];
  ok((await pool.query('select items from public.requests where doc_no = $1', [doc2])).rows[0].items === 'X-1/<img src=x onerror="window.__xss=1">\nx-1/小寫的品號',
     'items text kept as 品號/名稱 lines (case-sensitive codes)');

  // 我的申請：第一次載入先出現骨架，資料到了就換掉
  global.MINE_DELAY = 800;
  await p.click('a[data-tab=mine]');
  await p.waitForSelector('#view-mine .skel-list');
  ok(await p.locator('#view-mine .skel-list .visually-hidden').textContent() === '讀取中…' && await p.locator('#mine-message').isHidden(),
     'mine: first load shows a skeleton (no spinner message)');
  await p.waitForSelector('.request-item');
  global.MINE_DELAY = 0;
  ok(await p.locator('#view-mine .skel-list').count() === 0, 'mine: skeleton removed once the list is in');
  ok(await p.locator('.request-item').count() === 2, 'mine lists 2 requests');
  const first = p.locator('.request-item').first();
  ok((await first.textContent()).includes(doc2), 'newest first');
  ok(await p.evaluate(() => !window.__xss) && await p.locator('.request-item img').count() === 0, 'HTML in items rendered as text');
  const second = p.locator('.request-item').nth(1);
  ok((await second.locator('.external-badge').count()) === 1 && (await second.locator('.badge.status').textContent()) === '部門主管簽核中', 'external badge + status');
  ok((await second.locator('.progress li').evaluateAll(l => l.map(x => x.className).join(','))) === 'done,current,todo,todo', 'progress stepper: waiting for dept manager');
  await second.locator('.item-head').click();
  await second.locator('.timeline li').first().waitFor();
  ok((await second.locator('.timeline').textContent()).includes('送出'), 'events timeline shows 送出');
  { const t = await second.locator('.detail').textContent(); ok(t.includes('品管課') && t.includes(tomorrow.replace(/-/g, '/')) && !t.includes(tomorrow) && !t.includes('T00:00'), 'detail shows department and need date (with slashes)');
    ok(t.includes('部門主管待簽核（示範主管）') && t.includes('核發主管等部門主管核准') && !t.includes('第一關') && !t.includes('第二關'),
       'detail uses the same stage names as the progress bar'); }
  await shot(p, 'd-mine');
  await p.evaluate(() => { window.__autoSheet = false; });
  await second.locator('button.danger').click();
  await p.waitForSelector('#confirm-sheet:not([hidden])');
  ok((await p.textContent('#confirm-sheet .sheet-title')).includes('撤回申請') &&
     await p.evaluate(() => document.activeElement && document.activeElement.classList.contains('sheet-cancel')),
     'confirm sheet opens; danger action focuses 取消');
  await p.keyboard.press('Escape');
  await p.waitForSelector('#confirm-sheet', { state: 'hidden' });
  await second.locator('button.danger').click();
  await p.waitForSelector('#confirm-sheet:not([hidden])');
  if (process.env.SHOT_DIR) await p.screenshot({ path: process.env.SHOT_DIR + '/confirm-sheet.png' });
  await p.click('#confirm-sheet .sheet-cancel');
  await p.waitForSelector('#confirm-sheet', { state: 'hidden' });
  ok((await pool.query('select status from public.requests where doc_no=$1', [doc1])).rows[0].status === '申請主管簽核中' &&
     await p.evaluate(() => document.activeElement && document.activeElement.classList.contains('danger')),
     'Esc and 取消 do not withdraw; focus returns to the button');
  await p.evaluate(() => { window.__autoSheet = true; });
  await second.locator('button.danger').click();
  await p.waitForSelector('#mine-message.success');
  await p.waitForFunction(d => [...document.querySelectorAll('.request-item')].some(li => li.textContent.includes(d) && li.textContent.includes('已撤回')), doc1);
  ok((await pool.query('select status from public.requests where doc_no=$1', [doc1])).rows[0].status === '已撤回', 'withdraw works (DB)');
  const itW = p.locator('.request-item', { hasText: doc1 });
  await itW.locator('.item-head').click();
  ok(await itW.locator('.copy-request').isVisible() && await p.locator('.request-item', { hasText: doc2 }).locator('.copy-request').count() === 0,
     'copy button only on withdrawn/rejected requests');

  // 主管核准第一關後：不能撤回，紀錄顯示
  const id2 = (await pool.query('select id from public.requests where doc_no=$1', [doc2])).rows[0].id;
  await asUser(U.mgr, 'select public.review_request($1, true)', [id2]);
  await p.click('#mine-refresh');
  await p.waitForFunction(d => [...document.querySelectorAll('.request-item')].some(li => li.textContent.includes(d) && li.textContent.includes('核發主管簽核中')), doc2);
  const it2 = p.locator('.request-item', { hasText: doc2 });
  ok((await it2.locator('.progress li').evaluateAll(l => l.map(x => x.className).join(','))) === 'done,done,current,todo', 'progress stepper: waiting for issuer');
  ok(await it2.locator('.new-badge').textContent() === '有新進度' && await it2.evaluate(e => e.classList.contains('is-updated')) &&
     await p.locator('#mine-list .new-badge').count() === 1, 'mine: a status change is marked 有新進度 (withdrawn ones are not)');
  ok(await p.locator('#mine-count').isHidden() && await p.evaluate(() => window.__badge) === 0 && !(await p.title()).startsWith('('),
     'mine: viewing the list clears the count and the app badge');
  // 不在「我的申請」時：有新進度 → 分頁數字、視窗標題、App 圖示角標
  await p.evaluate(d => { const k = Object.keys(localStorage).find(x => x.startsWith('mine-seen:')); const m = JSON.parse(localStorage.getItem(k)); m[d] = '申請主管簽核中'; localStorage.setItem(k, JSON.stringify(m)); }, doc2);
  await p.click('#tabs a[data-tab="new"]');
  await p.evaluate(() => window.MyRequests.checkUpdates());
  await p.waitForSelector('#mine-count:not([hidden])');
  ok(await p.textContent('#mine-count') === '1' && await p.evaluate(() => window.__badge) === 1 && (await p.title()).startsWith('(1) '),
     'mine: unseen progress shows on the tab, title and app badge');
  if (process.env.SHOT_DIR) await p.locator('#tabs').screenshot({ path: process.env.SHOT_DIR + '/tabs-count.png' });
  await p.click('#tabs a[data-tab="mine"]');
  await p.waitForSelector('#mine-list .new-badge');
  if (process.env.SHOT_DIR) await it2.screenshot({ path: process.env.SHOT_DIR + '/mine-updated.png' });
  ok(await p.locator('#mine-count').isHidden() && await p.evaluate(() => window.__badge) === 0, 'mine: opening 我的申請 marks it seen');
  await it2.locator('.item-head').click();
  await it2.locator('.timeline li').nth(1).waitFor();
  ok((await it2.locator('.timeline').textContent()).includes('部門主管 核准｜示範主管'), 'timeline shows stage1 approval with name');
  ok(await it2.locator('button.danger').count() === 0, 'no withdraw after stage1');
  const resX = await p.evaluate(async id => { const c = window.DrawingAuth.client; const r = await c.rpc('withdraw_request', { p_request_id: id }); return r.error && r.error.message; }, id2);
  ok(resX && resX.includes('不能撤回'), 'server refuses withdraw after stage1');
  // 讀取失敗：錯誤訊息旁有「再試一次」，按了重新讀取
  global.MINE_FAIL = 1;
  await p.click('#mine-refresh');
  await p.waitForSelector('#mine-message.error .message-link');
  ok((await p.textContent('#mine-message .message-text')).startsWith('無法載入') && await p.textContent('#mine-message .message-link') === '再試一次',
     'mine: a load error offers 再試一次');
  await p.click('#mine-message .message-link');
  await p.waitForSelector('#mine-message', { state: 'hidden' });
  ok(await p.locator('#mine-list .request-item').count() === 2, 'mine: 再試一次 reloads the list');
  ok(await p.evaluate(() => { const l = document.getElementById('mine-list'), it = l.querySelector('.request-item');
       const quiet = l.classList.contains('settled') && getComputedStyle(it).animationName === 'none';
       l.classList.remove('settled'); const first = getComputedStyle(it).animationName; l.classList.add('settled');
       return quiet && first === 'rise'; }),
     'mine: cards rise in only the first time; refresh swaps them without replaying');
  await b.close();

  // 待啟用帳號
  const b2 = await chromium.launch(); const c2 = await b2.newContext({ ...devices['iPhone 13'], ...RM });
  await c2.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
    `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake.id.token-for-testing',getDecodedIDToken:()=>({sub:'U'+'8'.repeat(32)})};` }));
  await c2.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
  await c2.route(SB + '/**', api);
  await c2.addInitScript(AUTO_SHEET);
  global.CURRENT = U.off;
  const nPending = notifyCalls;
  const p2 = await c2.newPage(); await p2.goto(PAGE);
  await p2.waitForSelector('#pending-hint:not([hidden])');
  await p2.waitForFunction(() => true);
  ok(notifyCalls > nPending && (await p2.textContent('#pending-hint')).includes('已用 LINE 通知管理員'), 'pending screen triggers admin notification');
  ok(await p2.locator('#tabs').isHidden() && await p2.locator('#view-new').isHidden(), 'inactive user: no tabs/form');
  ok(await p2.locator('.welcome-title').isVisible() && await p2.locator('#pending-hint').isVisible(), 'inactive user sees welcome screen with pending hint');
  ok(await p2.locator('#status').isHidden() && (await p2.textContent('#pending-hint .pending-title')) === '帳號已建立，等管理員開通',
     'pending screen: one message, no duplicate 登入成功 box');
  ok(await p2.locator('#install-open').isHidden() && await p2.locator('#report-open').isVisible(), 'inactive user: no 加到手機主畫面, 回報問題 still available');
  if (process.env.SHOT_DIR) await p2.screenshot({ path: process.env.SHOT_DIR + '/e-pending.png' });
  await b2.close();

  // ===== 第 7 步：待我簽核 =====
  const ISS = 'aaaaaaaa-0000-4000-8000-000000000004';
  await pool.query(`insert into auth.users values ('${ISS}');
    insert into public.profiles (id, line_user_id, display_name, active, is_issuer) values ('${ISS}', 'U${'4'.repeat(32)}', '示範核發主管', true, true);`);
  const b3 = await chromium.launch();
  async function openAs(uid, url) {
    const c = await b3.newContext({ ...devices['iPhone 13'], ...RM });
    await c.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: PAGE.replace(/\/$/, '') });
    await c.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
      `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake.id.token-for-testing',getDecodedIDToken:()=>({sub:'U'+'7'.repeat(32)})};` }));
    await c.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
    await c.route(SB + '/**', api);
    await c.addInitScript(AUTO_SHEET);
    global.CURRENT = uid;
    const pg = await c.newPage();
    pg.on('pageerror', e => ok(false, 'page error ' + e));
    pg.on('dialog', d => d.accept());
    await pg.goto(url);
    await pg.waitForSelector('#tabs:not([hidden])');
    return pg;
  }
  async function openAsDash(uid, viewport) {
    const opts = viewport ? { viewport, acceptDownloads: true, ...RM } : { ...devices['iPhone 13'], acceptDownloads: true, ...RM };
    const c = await b3.newContext(opts);
    await c.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
      `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake.id.token-for-testing',getDecodedIDToken:()=>({sub:'U'+'7'.repeat(32)})};` }));
    await c.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
    await c.route(SB + '/**', api);
    await c.addInitScript(AUTO_SHEET);
    global.CURRENT = uid;
    const pg = await c.newPage();
    pg.on('pageerror', e => ok(false, 'page error ' + e));
    await pg.goto(PAGE + 'dashboard.html');
    await pg.waitForFunction(() => !document.getElementById('status').textContent.includes('登入中'));
    return pg;
  }
  async function submitAs(uid, dept, items) {
    const list = items.split('\n').map(l => ({ code: l.slice(0, l.indexOf('/')), name: l.slice(l.indexOf('/') + 1) }));
    await asUser(uid, `select public.submit_request_items((select id from public.departments where name = $1), null, array['圖面'],
      $2::jsonb, '設計參考', null, array['2D PDF'], null, null, null)`, [dept, JSON.stringify(list)]);
  }
  await submitAs(U.app, '品管課', 'RV-0001/示範待核准');
  await submitAs(U.app, '品管課', 'RV-0002/示範待駁回');

  // 一般申請人看不到「待我簽核」，通知連結 ?tab=review 會退回新增申請
  let pg = await openAs(U.app, PAGE + '?tab=review');
  ok(await pg.locator('a[data-tab=review]').isHidden() && await pg.locator('#view-new').isVisible(), 'applicant: no review tab, ?tab=review falls back');
  await pg.context().close();

  // 部門主管：看到 2 筆，核准一筆、駁回一筆
  await pool.query(`update public.requests set formats = array['2D PDF', '3D 原始檔'] where items like 'RV-0001%'`);
  pg = await openAs(U.mgr, PAGE + '?tab=review');
  await pg.waitForSelector('#view-review:not([hidden]) .review-item');
  ok(await pg.locator('#view-review').isVisible(), 'manager: ?tab=review opens review tab');
  ok(await pg.textContent('#review-count') === '2' && await pg.locator('.review-item').count() === 2, 'manager sees 2 pending with count badge');
  ok(!(await pg.locator('#view-review').textContent()).includes('RV-OTHER'), 'only own department requests');
  ok((await pg.title()).startsWith('(2) '), 'manager: pending count shows in the title (and app badge)');
  // LINE 通知的連結帶單號：直接捲到那一張並標示；網址裡的參數會清掉
  const docRV2 = (await pool.query(`select doc_no from public.requests where items like 'RV-0002%'`)).rows[0].doc_no;
  const pgL = await openAs(U.mgr, PAGE + '?tab=review&doc=' + docRV2);
  await pgL.waitForSelector(`#review-list .review-item.spotlight[data-doc="${docRV2}"]`);
  ok(await pgL.locator(`.review-item[data-doc="${docRV2}"]`).isVisible() && !(await pgL.evaluate(() => location.search.includes('doc='))),
     'deep link spotlights the request and cleans the URL');
  await pgL.context().close();
  const pgN = await openAs(U.mgr, PAGE + '?tab=review&doc=DOC-20990101-001');
  await pgN.waitForFunction(() => document.getElementById('review-message').textContent.includes('已不在'));
  ok(await pgN.locator('.review-item').count() === 2, 'deep link to a handled request explains and keeps the list');
  await pgN.context().close();
  if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/s7-review.png', fullPage: true });
  // 切到別的 App 超過 1 分鐘再回來：清單自動更新；正在填駁回原因的卡片不會被清掉
  const away = async (page, ms) => page.evaluate(ms => {
    if (!window.__visHooked) {
      window.__visHooked = true; window.__vis = 'visible'; window.__skew = 0;
      Object.defineProperty(document, 'visibilityState', { get: () => window.__vis, configurable: true });
      const now = Date.now.bind(Date); Date.now = () => now() + window.__skew;
    }
    window.__vis = 'hidden'; document.dispatchEvent(new Event('visibilitychange'));
    window.__skew += ms;
    window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange'));
  }, ms);
  const mark = on => pool.query(`update public.requests set items = ${on ? "items || '（已更新）'" : "replace(items, '（已更新）', '')"} where items like 'RV-0001%';
    update public.request_items set name = ${on ? "name || '（已更新）'" : "replace(name, '（已更新）', '')"} where request_id in (select id from public.requests where items like 'RV-0001%')`);
  await mark(true);
  await away(pg, 30 * 1000);
  await pg.waitForTimeout(400);
  ok(!(await pg.textContent('#review-list')).includes('已更新'), 'return after 30s: no reload');
  await away(pg, 2 * 60 * 1000);
  await pg.waitForFunction(() => document.getElementById('review-list').textContent.includes('已更新'));
  ok(true, 'return after 2 min: review list reloads');
  const itR = pg.locator('.review-item', { hasText: 'RV-0002' });
  await itR.locator('button.reject').click();
  await itR.locator('textarea').fill('還沒寫完的原因');
  await mark(false);
  await away(pg, 2 * 60 * 1000);
  await pg.waitForTimeout(500);
  ok(await itR.locator('textarea').inputValue() === '還沒寫完的原因' && (await pg.textContent('#review-list')).includes('已更新'),
     'return while typing a reject reason: list kept as is');
  await itR.locator('button.cancel-reject, button:has-text("取消")').first().click().catch(() => {});
  await pg.click('#review-refresh');
  await pg.waitForFunction(() => !document.getElementById('review-list').textContent.includes('已更新'));
  const n0 = notifyCalls;
  const itA = pg.locator('.review-item', { hasText: 'RV-0001' });
  ok((await itA.locator('.badge.status').textContent()) === '第 1/2 關・部門主管' && (await itA.locator('.review-next').textContent()) === '核准後將送交：核發主管',
     'stage1 card: badge says 1/2 and the hint names the next approver');
  ok(await itA.evaluate(li => { const f = [...li.querySelectorAll('.item-meta .fmt')]; return f.length > 0 && f.every(x => getComputedStyle(x).whiteSpace === 'nowrap'); }),
     'review summary: each format stays on one line');
  // 3D 原始檔：卡片紅色標記與提醒；沒有的卡片不顯示
  const itB0 = pg.locator('.review-item', { hasText: 'RV-0002' });
  ok(await itA.locator('.source-badge').isVisible() && await itA.locator('.source-alert').isVisible() && (await itA.getAttribute('class')).includes('has-source') &&
     await itB0.locator('.source-badge').count() === 0 && await itB0.locator('.source-alert').count() === 0, '3D source: review card flagged in red, others not');
  if (process.env.SHOT_DIR) await itA.screenshot({ path: process.env.SHOT_DIR + '/source-review.png' });
  // 含 3D 核准：按鈕寫明含 3D；確認面板列出品號／用途，要先勾選才能核准（按鈕維持藍色主按鈕）
  ok((await itA.locator('button.approve').textContent()) === '核准（含 3D）' && (await itB0.locator('button.approve').textContent()) === '核准', '3D source: approve button says 含 3D');
  await pg.evaluate(() => { window.__autoSheet = false; });
  await itA.locator('button.approve').click();
  await pg.waitForSelector('#confirm-sheet:not([hidden])');
  ok(await pg.locator('#confirm-sheet .sheet-check').isVisible() && await pg.locator('#confirm-sheet .sheet-ok').isDisabled() &&
     (await pg.locator('#confirm-sheet .sheet-ok').getAttribute('class')).includes('primary') &&
     /品號：[\s\S]*用途：/.test(await pg.textContent('#confirm-sheet .sheet-body')) &&
     await pg.evaluate(() => document.activeElement.classList.contains('sheet-check-box')), '3D approve: summary shown, must tick the box first');
  if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/source-approve-sheet.png' });
  await pg.click('#confirm-sheet .sheet-check');
  ok(await pg.locator('#confirm-sheet .sheet-ok').isEnabled(), '3D approve: ticking the box enables 核准');
  await pg.evaluate(() => { window.__sheetLog.push(document.querySelector('#confirm-sheet .sheet-title').textContent + '\n' + document.querySelector('#confirm-sheet .sheet-body').textContent); });
  await pg.click('#confirm-sheet .sheet-ok');
  await pg.evaluate(() => { window.__autoSheet = true; });
  await pg.waitForSelector('#review-message.success');
  await pg.waitForFunction(() => document.querySelectorAll('.review-item').length === 1);
  ok((await pool.query(`select status, stage1_by from public.requests where items like 'RV-0001%'`)).rows[0].status === '核發主管簽核中', 'approve stage1 updates DB');
  ok((await pg.evaluate(() => window.__sheetLog)).some(m => m.includes('核准') && m.includes('【含 3D 原始檔】')), '3D source: approve confirmation says it includes source files');
  ok(notifyCalls > n0, 'approve triggers LINE notify');
  const itB = pg.locator('.review-item', { hasText: 'RV-0002' });
  await itB.locator('button.reject').click();
  await itB.locator('button.confirm-reject').click();
  ok((await itB.locator('.field-error').textContent()).includes('駁回原因'), 'reject requires reason (client)');
  // 常用原因：點一下帶入、再點另一個會接在後面、同一個不重複
  await itB.locator('.reason-chip', { hasText: '用途說明不足' }).click();
  await itB.locator('.reason-chip', { hasText: '品號或規格有誤' }).click();
  await itB.locator('.reason-chip', { hasText: '用途說明不足' }).click();
  ok(await itB.locator('textarea').inputValue() === '用途說明不足，請補充；品號或規格有誤，請確認' && await itB.locator('.field-error').textContent() === '',
     'quick reasons fill and append without duplicates');
  if (process.env.SHOT_DIR) await itB.screenshot({ path: process.env.SHOT_DIR + '/reject-reasons.png' });
  await itB.locator('textarea').fill('用途說明不足（測試）');
  await itB.locator('button.confirm-reject').click();
  await pg.waitForFunction(() => document.querySelectorAll('.review-item').length === 0);
  const rb = (await pool.query(`select status, stage1_reason from public.requests where items like 'RV-0002%'`)).rows[0];
  ok(rb.status === '已駁回' && rb.stage1_reason === '用途說明不足（測試）', 'reject stores reason');
  ok((await pg.textContent('#review-message')).includes('已駁回') && await pg.locator('#review-count').isHidden(), 'reject message, badge cleared');
  // 成功訊息收起後重新整理：清單是空的就顯示空狀態（之前會一片空白）
  await pg.click('#review-refresh');
  await pg.waitForSelector('#review-message.empty-state');
  ok(await pg.textContent('#review-message .empty-title') === '目前沒有待簽核的申請', 'review: 重新整理 after a success message shows the empty state');
  const nq = (await pool.query(`select count(*)::int n from public.notifications n join public.requests r on r.id=n.request_id where r.items like 'RV-0002%' and n.kind='已駁回'`)).rows[0].n;
  ok(nq === 1, 'reject queued notification for applicant');
  await pg.context().close();

  // 申請人：駁回原因顯示在我的申請
  pg = await openAs(U.app, PAGE + '?tab=mine');
  await pg.waitForSelector('#view-mine:not([hidden]) .request-item');
  const itRej = pg.locator('.request-item', { hasText: 'RV-0002' });
  ok((await itRej.locator('.progress li').evaluateAll(l => l.map(x => x.className).join(','))) === 'done,rejected,todo,todo', 'progress stepper: rejected at stage 1');
  ok((await itRej.locator('.badge.status').textContent()) === '已駁回', 'applicant sees 已駁回');
  await itRej.locator('.item-head').click();
  await itRej.locator('.t-note.reject').waitFor();
  ok((await itRej.locator('.t-note.reject').textContent()) === '用途說明不足（測試）', 'reject reason shown in red');
  // 複製內容重新申請：帶入原內容，修改後送出成為新的一張
  await itRej.locator('.copy-request').click();
  await pg.waitForSelector('#view-new:not([hidden])');
  ok(await pg.locator('#item-list .item-code').inputValue() === 'RV-0002' && await pg.locator('#item-list .item-name').inputValue() === '示範待駁回' &&
     await pg.locator('#department option:checked').textContent() === '品管課' &&
     await pg.isChecked('input[name=data_types][value="圖面"]') && await pg.isChecked('input[name=formats][value="2D PDF"]') && await pg.inputValue('#purpose') === '設計參考',
     'copy prefills the form');
  const note = await pg.textContent('#prefill-note');
  ok(note.includes('已帶入 DOC-') && note.includes('用途說明不足（測試）'), 'prefill note shows source and reject reason: ' + note);
  await shot(pg, 'd-copy');
  await pg.locator('#item-list .item-name').fill('示範待駁回（已補充用途）');
  await pg.click('#submit-btn');
  await pg.waitForSelector('#form-message.success');
  const copies = (await pool.query(`select status from public.requests where items like 'RV-0002%' order by created_at`)).rows.map(r => r.status);
  ok(copies.join() === '已駁回,申請主管簽核中' && await pg.locator('#prefill-note').isHidden(), 'copy creates a new request; rejected one is kept');
  await pg.context().close();

  // 核發主管：看到第一關已核准的那筆，核准後待文管發放
  pg = await openAs(ISS, PAGE + '#review');
  await pg.waitForSelector('#view-review:not([hidden]) .review-item');
  const itI = pg.locator('.review-item', { hasText: 'RV-0001' });
  ok((await itI.locator('.badge.status').textContent()) === '第 2/2 關・核發主管' && (await itI.textContent()).includes('已核准（示範主管）'), 'issuer sees stage2 with stage1 approver');
  ok((await itI.locator('.review-next').textContent()) === '核准後將送交：文管發放', 'stage2 card says where the request goes next');
  await itI.locator('button.approve').click();
  await pg.waitForSelector('#review-message.success');
  ok((await pool.query(`select status from public.requests where items like 'RV-0001%'`)).rows[0].status === '待文管發放', 'issuer approve -> 待文管發放');
  await pg.context().close();

  // ===== 第 8 步：文管發放 =====
  const DCC = 'aaaaaaaa-0000-4000-8000-000000000005', DCC2 = 'aaaaaaaa-0000-4000-8000-000000000006';
  await pool.query(`insert into auth.users values ('${DCC}'), ('${DCC2}');
    insert into public.profiles (id, line_user_id, display_name, active, is_dcc) values
      ('${DCC}', 'U${'5'.repeat(32)}', '示範文管', true, true), ('${DCC2}', 'U${'6'.repeat(32)}', '示範文管二', true, true);`);
  // 沒有申請過的人：我的申請顯示空狀態
  pg = await openAs(DCC, PAGE + '?tab=mine');
  await pg.waitForSelector('#mine-message.empty-state');
  ok((await pg.textContent('#mine-message .empty-title')) === '還沒有申請紀錄', 'empty state for 我的申請');
  ok(await pg.getAttribute('#mine-message .empty-action', 'href') === '#new' && await pg.textContent('#mine-message .empty-action') === '填寫申請',
     'empty state offers 填寫申請');
  if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/e-empty.png' });
  await pg.context().close();
  // 非文管看不到分頁，?tab=issue 退回新增申請
  pg = await openAs(ISS, PAGE + '?tab=issue');
  ok(await pg.locator('a[data-tab=issue]').isHidden() && await pg.locator('#view-new').isVisible(), 'non-dcc: no issue tab, ?tab=issue falls back');
  await pg.context().close();

  pg = await openAs(DCC, PAGE + '?tab=issue');
  await pg.waitForSelector('#view-issue:not([hidden]) .issue-item');
  ok(await pg.locator('#view-issue').isVisible() && await pg.textContent('#issue-count') === '1', 'dcc: ?tab=issue opens, count 1');
  // 休假模式：開啟（直到關掉）→ 選日期 → 關掉；待發放通知略過休假中的文管
  const awayOf = async id => (await pool.query(`select to_char(away_until, 'YYYY-MM-DD') a, away_until = 'infinity' inf from public.profiles where id = $1`, [id])).rows[0];
  ok(await pg.locator('#issue-away .away-switch').count() === 0 && (await pg.textContent('#issue-away .away-bar-text')) === '接收 LINE 待發放通知中' &&
     (await pg.textContent('#issue-away .away-toggle')) === '設定休假' && (await pg.locator('#issue-away .away-box').evaluate(b => b.getBoundingClientRect().height)) <= 56,
     'away: off is a slim bar (接收通知中 + 設定休假)');
  if (process.env.SHOT_DIR) await pg.locator('#issue-away').screenshot({ path: process.env.SHOT_DIR + '/away-off.png' });
  await pg.evaluate(() => { window.__autoSheet = false; });
  await pg.click('#issue-away .away-toggle');
  await pg.waitForSelector('#confirm-sheet:not([hidden])');
  await pg.click('#confirm-sheet .sheet-cancel');
  ok((await awayOf(DCC)).a === null, 'away: cancelling the confirmation keeps notifications on');
  await pg.evaluate(() => { window.__autoSheet = true; });
  await pg.click('#issue-away .away-toggle');
  await pg.waitForFunction(() => document.querySelector('#issue-away .away-status').textContent.includes('直到關掉'));
  ok((await pg.textContent('#issue-away .away-bar-text')).startsWith('休假模式開啟中') && (await pg.textContent('#issue-away .away-toggle')) === '恢復通知',
     'away: on shows the amber banner with 恢復通知');
  ok((await awayOf(DCC)).inf === true && await pg.locator('#issue-away .away-date').isVisible(), 'away: switch on saves 直到關掉 and shows date');
  const until = (await pool.query(`select to_char((now() at time zone 'Asia/Taipei')::date + 5, 'YYYY-MM-DD') d`)).rows[0].d;
  await pg.fill('#issue-away .away-date', until);
  await pg.waitForFunction(u => document.querySelector('#issue-away .away-status').textContent.includes(u.slice(5).replace('-', '/')), until);
  ok((await awayOf(DCC)).a === until, 'away: picking an end date saves it (' + until + ')');
  if (process.env.SHOT_DIR) await pg.locator('#issue-away').screenshot({ path: process.env.SHOT_DIR + '/away-on.png' });
  const reqForAway = (await pool.query(`select id from public.requests limit 1`)).rows[0].id;
  await pool.query(`delete from public.notifications where kind = '待發放' and request_id = $1`, [reqForAway]);
  await pool.query(`select public._notify_dcc($1)`, [reqForAway]);
  const awayRecips = (await pool.query(`select recipient_id from public.notifications where kind = '待發放' and request_id = $1`, [reqForAway])).rows.map(r => r.recipient_id);
  ok(!awayRecips.includes(DCC) && awayRecips.includes(DCC2), 'away: 待發放 notice skips the dcc on leave');
  await pool.query(`delete from public.notifications where kind = '待發放' and request_id = $1`, [reqForAway]);
  await pg.click('#issue-away .away-toggle');
  await pg.waitForFunction(() => document.querySelector('#issue-away .away-status').textContent === '');
  ok((await awayOf(DCC)).a === null && await pg.locator('#issue-away .away-date').isHidden(), 'away: switch off ends leave');
  const itD = pg.locator('.issue-item', { hasText: 'RV-0001' });
  ok(await itD.evaluate(li => { const f = [...li.querySelectorAll('.item-meta .fmt')]; return f.length > 0 && f.every(x => getComputedStyle(x).whiteSpace === 'nowrap'); }),
     'issue summary: each format stays on one line');
  ok((await itD.textContent()).includes('已核准（示範主管）') && (await itD.textContent()).includes('示範核發主管'), 'shows both approvers');
  if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/s8-issue.png', fullPage: true });
  await itD.locator('button.deliver').click();
  ok((await itD.locator('.field-error').textContent()).includes('發放方式'), 'requires delivery method');
  ok(await itD.locator('select.method').getAttribute('aria-invalid') === 'true' &&
     await itD.locator('select.method').evaluate(s => s.nextElementSibling.nextElementSibling.classList.contains('field-error') && s.getAttribute('aria-describedby') === s.nextElementSibling.nextElementSibling.id) &&
     (await itD.locator('.issue-form label').first().textContent()).includes('*'),
     'delivery method: marked required, error right under the select and linked to it');
  ok(JSON.stringify(await itD.locator('select.method option').evaluateAll(os => os.map(o => o.value).filter(Boolean))) === '["LINE","紙本或實體","其他"]',
     'delivery methods are LINE / 紙本或實體 / 其他');
  ok((await itD.locator('.note-label').textContent()).includes('選填') && await itD.locator('.note-label .sub.opt').evaluate(e => getComputedStyle(e).boxShadow === 'none' && getComputedStyle(e).backgroundColor === 'rgba(0, 0, 0, 0)'),
     'note field is optional (選填 is plain grey text, not a tag)');
  if (process.env.SHOT_DIR) await itD.screenshot({ path: process.env.SHOT_DIR + '/e-methods.png' });
  await itD.locator('select.method').selectOption('其他');
  await itD.locator('button.deliver').click();
  ok((await itD.locator('.field-error').textContent()).includes('其他'), '其他 requires note');
  await itD.locator('input.method-other').fill('現場交付（測試）');
  const n1 = notifyCalls;
  await itD.locator('button.deliver').click();
  await pg.waitForSelector('#issue-message.success');
  const rd = (await pool.query(`select status, delivery_method, delivery_method_other, delivered_by from public.requests where items like 'RV-0001%'`)).rows[0];
  ok(rd.status === '已發放結案' && rd.delivery_method === '其他' && rd.delivery_method_other === '現場交付（測試）' && rd.delivered_by === DCC, 'deliver updates DB');
  ok(notifyCalls > n1, 'deliver triggers LINE notify');
  ok((await pool.query(`select count(*)::int n from public.notifications n join public.requests r on r.id=n.request_id where r.items like 'RV-0001%' and n.kind='已發放'`)).rows[0].n === 1, 'applicant notification queued');
  await pg.waitForFunction(() => !document.querySelector('.issue-item'));
  ok(await pg.locator('#issue-count').isHidden(), 'list empty, badge cleared');
  ok(await pg.locator('#issue-message.success').isVisible(), 'issue: the success message stays when the list empties');
  await pg.click('#issue-refresh');
  await pg.waitForSelector('#issue-message.empty-state');
  ok(await pg.textContent('#issue-message .empty-title') === '目前沒有待發放的申請', 'issue: 重新整理 after a success message shows the empty state');
  // 讀取失敗：錯誤訊息旁有「再試一次」，按了重新讀取
  global.LIST_FAIL = 1;
  await pg.click('#issue-refresh');
  await pg.waitForSelector('#issue-message.load-error .message-link');
  ok((await pg.textContent('#issue-message .message-text')).startsWith('無法載入') && await pg.textContent('#issue-message .message-link') === '再試一次',
     'issue: a load error offers 再試一次');
  await pg.click('#issue-message .message-link');
  await pg.waitForSelector('#issue-message.empty-state');
  ok(true, 'issue: 再試一次 reloads the list');
  await pg.context().close();

  // 兩位文管同時開著同一張：後按的人看到錯誤
  await submitAs(U.app, '品管課', 'RV-0003/示範同時發放');
  const id3 = (await pool.query(`select id from public.requests where items like 'RV-0003%'`)).rows[0].id;
  await asUser(U.mgr, 'select public.review_request($1, true)', [id3]);
  await asUser(ISS, 'select public.review_request($1, true)', [id3]);
  pg = await openAs(DCC2, PAGE + '#issue');
  await pg.waitForSelector('#view-issue:not([hidden]) .issue-item');
  await asUser(DCC, `select public.deliver_request($1, 'LINE', null, 'https://drive.example.invalid/rv3')`, [id3]);
  const it3 = pg.locator('.issue-item', { hasText: 'RV-0003' });
  await it3.locator('select.method').selectOption('LINE');
  await it3.locator('input.delivery-note-input').fill('https://drive.example.invalid/late');
  await it3.locator('button.deliver').click();
  await pg.waitForSelector('#issue-message.error');
  ok((await pg.textContent('#issue-message')).includes('不能發放'), 'second dcc gets error: ' + await pg.textContent('#issue-message'));
  ok((await pool.query(`select delivery_note from public.requests where id=$1`, [id3])).rows[0].delivery_note === 'https://drive.example.invalid/rv3', 'first delivery kept');
  await pg.context().close();

  // 文管認領：我來處理 → 申請人看到備檔中 → 取消／再認領 → 另一位文管看到「某某 備檔中」，發放前提醒
  await submitAs(U.app, '品管課', 'RV-0004/示範認領');
  const id4 = (await pool.query(`select id from public.requests where items like 'RV-0004%'`)).rows[0].id;
  await asUser(U.mgr, 'select public.review_request($1, true)', [id4]);
  await asUser(ISS, 'select public.review_request($1, true)', [id4]);
  pg = await openAs(DCC, PAGE + '?tab=issue');
  const it4 = pg.locator('.issue-item', { hasText: 'RV-0004' });
  await it4.waitFor();
  ok((await it4.locator('.claim-state').textContent()).startsWith('尚未認領・') && (await it4.locator('.claim-row').getAttribute('class')).includes('is-open') &&
     (await it4.locator('button.claim').evaluate(b => b.getBoundingClientRect().height)) >= 44 && await it4.locator('select.method').isEnabled(),
     'unclaimed request: prominent 尚未認領 row, 44px button, delivery fields still usable');
  if (process.env.SHOT_DIR) await it4.screenshot({ path: process.env.SHOT_DIR + '/claim-open.png' });
  await it4.locator('button.claim').click();
  await pg.waitForFunction(() => [...document.querySelectorAll('.issue-item .claim-state')].some(e => e.textContent.startsWith('你正在處理')));
  ok((await pool.query(`select claimed_by from public.requests where id=$1`, [id4])).rows[0].claimed_by === DCC, 'claim saved');
  ok((await pg.locator('.issue-item', { hasText: 'RV-0004' }).locator('.claim-row').getAttribute('class')).includes('is-mine'), 'claimed by me: row turns light blue');
  if (process.env.SHOT_DIR) await pg.locator('.issue-item', { hasText: 'RV-0004' }).screenshot({ path: process.env.SHOT_DIR + '/claim-mine.png' });
  await pg.locator('.issue-item', { hasText: 'RV-0004' }).locator('button.unclaim').click();
  await pg.waitForFunction(() => [...document.querySelectorAll('.issue-item .claim-state')].some(e => e.textContent.startsWith('尚未認領')));
  await pg.locator('.issue-item', { hasText: 'RV-0004' }).locator('button.claim').click();
  await pg.waitForFunction(() => [...document.querySelectorAll('.issue-item .claim-state')].some(e => e.textContent.startsWith('你正在處理')));
  ok(true, 'unclaim and claim again');
  await pg.context().close();
  // 申請人看到誰在備檔
  pg = await openAs(U.app, PAGE + '?tab=mine');
  const itM4 = pg.locator('.request-item', { hasText: 'RV-0004' });
  await itM4.waitFor();
  ok((await itM4.locator('.claim-note').textContent()).includes('文管 示範文管 正在備檔'), 'applicant sees who is preparing the files');
  await pg.context().close();
  // 另一位文管：看到「示範文管 備檔中」、沒有認領鍵；硬要發放時先提醒
  pg = await openAs(DCC2, PAGE + '?tab=issue');
  const it4b = pg.locator('.issue-item', { hasText: 'RV-0004' });
  await it4b.waitFor();
  ok((await it4b.locator('.claim-state').textContent()).startsWith('示範文管 備檔中') && await it4b.locator('button.claim').count() === 0,
     'other dcc sees the claimer and cannot claim');
  await it4b.locator('select.method').selectOption('LINE');
  await it4b.locator('button.deliver').click();
  await pg.waitForSelector('#issue-message.success');
  ok((await pg.evaluate(() => window.__sheetLog)).some(m => m.includes('示範文管 正在處理')) &&
     (await pool.query(`select status from public.requests where id=$1`, [id4])).rows[0].status === '已發放結案',
     'other dcc is warned before delivering a claimed request');
  await pg.context().close();

  // 申請人在我的申請看到發放方式
  const docRV1 = (await pool.query(`select doc_no from public.requests where items like 'RV-0001%'`)).rows[0].doc_no;
  pg = await openAs(U.app, PAGE + '?tab=mine&doc=' + docRV1);
  await pg.waitForSelector('#view-mine:not([hidden]) .request-item');
  const itM = pg.locator('.request-item', { hasText: 'RV-0001' });
  await itM.locator('.item-head[aria-expanded="true"]').waitFor();
  ok(true, 'deep link expands the request in 我的申請');
  { // 5 張以上才有狀態篩選（全部／進行中／已發放／已駁回），只在畫面上隱藏
    const n = await pg.locator('#mine-list .request-item').count();
    ok(n >= 5 && await pg.locator('#mine-filter').isVisible() && await pg.getAttribute('#mine-filter [data-status=""]', 'aria-pressed') === 'true',
       'mine: status filter appears with 5+ requests (' + n + ')');
    const visible = () => pg.evaluate(() => [...document.querySelectorAll('#mine-list .request-item')].filter(li => !li.hidden).map(li => li.dataset.status));
    await pg.click('#mine-filter [data-status="已駁回"]');
    const rej = await visible();
    ok(rej.length > 0 && rej.every(x => x === '已駁回') && await pg.getAttribute('#mine-filter [data-status="已駁回"]', 'aria-pressed') === 'true',
       'mine: 已駁回 shows only rejected requests (' + rej.length + ')');
    await pg.click('#mine-filter [data-status="進行中"]');
    const open = await visible();
    ok(open.every(x => ['申請主管簽核中', '核發主管簽核中', '待文管發放'].includes(x)) && (open.length > 0 || await pg.locator('#mine-filter-empty').isVisible()),
       'mine: 進行中 shows only requests still in progress (' + open.length + ')');
    await pg.click('#mine-filter [data-status=""]');
    ok((await visible()).length === n && await pg.locator('#mine-filter-empty').isHidden(), 'mine: 全部 shows everything again');
  }
  await itM.locator('.doc-row').waitFor();
  ok(await itM.evaluate(li => { const r = li.querySelector('.doc-row'), a = r.querySelector('.doc-no').getBoundingClientRect(), b = r.querySelector('.copy-btn').getBoundingClientRect();
       return Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) < 4; }), 'mine detail: doc number and 複製 sit on one row');
  ok((await itM.locator('.progress li').evaluateAll(l => l.map(x => x.className).join(','))) === 'done,done,done,done', 'progress stepper: all done after delivery');
  ok((await itM.locator('.badge.status').textContent()) === '已發放結案', 'applicant sees 已發放結案');
  ok(await itM.locator('.progress').evaluate(o => { const li = o.querySelector('li.done');
       const probe = document.createElement('i'); probe.style.color = 'var(--ok)'; document.body.appendChild(probe); const want = getComputedStyle(probe).color; probe.remove();
       return o.classList.contains('is-closed') && getComputedStyle(li, '::after').backgroundColor === want; }),
     'closed request: progress dots turn success green (blue stays for open requests)');
  ok(await itM.locator('.item-top').evaluate(e => getComputedStyle(e).borderBottomStyle === 'solid' && getComputedStyle(e).borderBottomWidth === '1px'), 'card: thin line under the number and status row');
  ok((await itM.locator('.detail').textContent()).includes('其他（現場交付（測試））'), 'applicant sees delivery method');
  const it3M = pg.locator('.request-item', { hasText: 'RV-0003' });
  await it3M.locator('.item-head').click();
  ok(await it3M.locator('.delivery-note a.text-link').getAttribute('href') === 'https://drive.example.invalid/rv3', 'applicant gets a clickable cloud link');
  await it3M.locator('.delivery-note .copy-btn').click();
  await pg.waitForFunction(() => document.querySelector('.delivery-note .copy-btn.is-copied'));
  ok((await pg.evaluate(() => navigator.clipboard.readText())) === 'https://drive.example.invalid/rv3' && await it3M.locator('.item-head[aria-expanded="true"]').count() === 1,
     'copy link copies the URL without collapsing the card');
  await it3M.locator('.doc-row .copy-btn').click();
  await pg.waitForFunction(() => document.querySelector('.doc-row .copy-btn.is-copied'));
  ok(/^DOC-\d{8}-\d{3}$/.test(await pg.evaluate(() => navigator.clipboard.readText())), 'copy doc number in detail');
  await pg.context().close();

  // ===== 第 9 步：管理看板 =====
  // 歷史資料：近幾個月，含處理時間、外部對象、駁回原因（一定在現在之前：月初時「本月 1 號＋2 天」會跑到未來）
  await pool.query(`
    insert into public.requests (doc_no, created_at, applicant_id, department_id, data_types, items, purpose, formats, external_note,
      status, stage1_result, stage1_by, stage1_at, stage2_result, stage2_by, stage2_at, stage1_reason,
      delivery_method, delivered_by, delivered_at)
    select 'DOC-19990101-' || lpad((900 + g)::text, 3, '0'),
           least(date_trunc('month', now()) - (g % 4) * interval '1 month', now() - interval '3 days') + interval '2 days',
           '${U.app}', (select id from public.departments where name = case when g % 3 = 0 then '品管課' else '開發部' end),
           case when g % 2 = 0 then array['圖面'] else array['圖面','材質證明'] end,
           'HP-' || (g % 3) || '/示範零件' || (g % 3) || E'\nHP-9/=SUM(A1)',
           case when g % 2 = 0 then '提供給客戶' else '設計參考' end, array['2D PDF'],
           case when g % 2 = 0 then '示範客戶B' end,
           case when g % 5 = 0 then '已駁回' else '已發放結案' end,
           case when g % 5 = 0 then '已駁回' else '已核准' end, '${U.mgr}',
           least(date_trunc('month', now()) - (g % 4) * interval '1 month', now() - interval '3 days') + interval '2 days 2 hours',
           case when g % 5 = 0 then '待第一關簽核' else '已核准' end, case when g % 5 = 0 then null else '${ISS}'::uuid end,
           case when g % 5 = 0 then null else least(date_trunc('month', now()) - (g % 4) * interval '1 month', now() - interval '3 days') + interval '2 days 10 hours' end,
           case when g % 5 = 0 then '資料不足（測試）' end,
           case when g % 5 = 0 then null else 'Email' end, case when g % 5 = 0 then null else '${DCC}'::uuid end,
           case when g % 5 = 0 then null else least(date_trunc('month', now()) - (g % 4) * interval '1 month', now() - interval '3 days') + interval '2 days 11 hours' end
    from generate_series(1, 20) g;
    update public.requests set external_note = '=1+1' where doc_no = 'DOC-19990101-902';`);

  // 一般申請人：沒有權限
  pg = await openAsDash(U.app);
  ok((await pg.textContent('#status')).includes('只開放給') && await pg.locator('#dash').isHidden(), 'dashboard: applicant denied');
  await pg.context().close();

  pg = await openAsDash(ISS, { width: 1280, height: 900 });
  await pg.waitForSelector('#tiles .tile');
  const total = (await pool.query(`select count(*)::int n from public.requests where (created_at at time zone 'Asia/Taipei')::date >= date_trunc('month', (now() at time zone 'Asia/Taipei') - interval '11 months')`)).rows[0].n;
  ok(await pg.locator('#tiles .tile .value').first().textContent() === String(total), 'tile total matches DB (' + total + ')');
  ok(await pg.locator('#monthly .col').count() === 12, '12 monthly columns for 近 12 個月');
  ok(await pg.evaluate(() => { const cols = [...document.querySelectorAll('#monthly .col')];
       return cols.every(c => !!c.querySelector('.num') === (c.querySelector('.bar').style.height !== '0%')) &&
         cols.filter(c => c.querySelector('.num')).every(c => c.querySelector('.num').textContent !== '0') &&
         getComputedStyle(document.getElementById('monthly')).backgroundImage.includes('linear-gradient'); }),
     'dashboard (desktop): every non-zero month is labelled with its count; 3 reference lines behind the bars');
  ok(await pg.evaluate(() => [...document.querySelectorAll('#tiles .tile')].every(t =>
       (parseFloat(t.querySelector('.value').textContent) === 0) === t.classList.contains('is-zero'))),
     'dashboard: only tiles whose number is 0 are greyed');
  ok(await pg.evaluate(() => { const t = document.querySelector('#tiles .tile'), r = t.getBoundingClientRect(),
       l = t.querySelector('.label').getBoundingClientRect(), h = t.querySelector('.hint').getBoundingClientRect();
       return Math.abs((l.top - r.top) - (r.bottom - h.bottom)) <= 2; }), 'dashboard: 申請總數 content is vertically centred');
  ok(await pg.textContent('#usage-title .usage-scope') === '不隨上方篩選變動', 'LINE usage card says it ignores the period filter');
  // 各產品分類調閱次數：期間內的逐筆品項對到主檔類別；對不到的另外說明
  await pg.waitForSelector('#by-category .hbar');
  const catDb = (await pool.query(`select count(*)::int n from public.request_items ri join public.products p on p.code = ri.code`)).rows[0].n;
  const catTxt = await pg.textContent('#by-category');
  ok(catTxt.includes('示範類別') && catTxt.includes(catDb + ' 筆'), 'category panel shows 示範類別 (' + catDb + ' 筆)');
  ok(await pg.evaluate(() => { const b = document.getElementById('by-category'), n = b.querySelectorAll('.hbar').length;
       return b.classList.contains('is-few') === (n <= 4) && (n > 4 || b.getBoundingClientRect().width <= 560); }),
     'category panel: few categories stay in one narrow column');
  ok(await pg.locator('#category-note').isVisible() && (await pg.textContent('#category-note')).includes('不在產品主檔'), 'category panel explains unmatched codes');
  if (process.env.SHOT_DIR) await pg.locator('.panel[aria-labelledby="t-category"]').screenshot({ path: process.env.SHOT_DIR + '/category.png' });
  // 本月 LINE 用量：正常、超過 80%、用完、讀取失敗
  await pg.waitForSelector('#line-usage:not([hidden]) .usage-num:not(:empty)');
  ok((await pg.textContent('#usage-num')) === '已用 120／200 則（60%）' && !(await pg.getAttribute('#line-usage', 'class')).includes('is-') &&
     (await pg.getAttribute('#usage-meter', 'aria-valuenow')) === '120', 'LINE usage shown (60%)');
  global.QUOTA = { type: 'limited', limit: 200, used: 170, failed: 2 };
  await pg.reload(); await pg.waitForSelector('#line-usage:not([hidden]) .usage-num:not(:empty)');
  ok((await pg.getAttribute('#line-usage', 'class')).includes('is-warn') && (await pg.textContent('#usage-hint')).includes('只剩 30 則') &&
     (await pg.textContent('#usage-hint')).includes('2 則通知發送失敗'), 'LINE usage over 80% warns, shows failed count');
  if (process.env.SHOT_DIR) await pg.locator('#line-usage').screenshot({ path: process.env.SHOT_DIR + '/usage-warn.png' });
  global.QUOTA = { type: 'limited', limit: 200, used: 205, failed: 5 };
  await pg.reload(); await pg.waitForSelector('#line-usage:not([hidden]) .usage-num:not(:empty)');
  ok((await pg.getAttribute('#line-usage', 'class')).includes('is-over') && (await pg.textContent('#usage-hint')).includes('額度已用完'), 'LINE usage over limit shown in red');
  global.QUOTA_FAIL = true;
  await pg.reload(); await pg.waitForFunction(() => document.getElementById('usage-hint').textContent.includes('暫時無法取得'));
  ok(await pg.locator('#usage-meter').isHidden() && await pg.locator('#tiles .tile').count() > 0, 'LINE usage failure does not break the dashboard');
  global.QUOTA_FAIL = false; global.QUOTA = null;
  await pg.reload(); await pg.waitForSelector('#monthly .col');

  { // 申請總數＝簽核中＋待發放＋已發放＋駁回＋撤回；撤回的件數寫在總數下方
    const t = await pg.evaluate(() => [...document.querySelectorAll('#tiles .tile')].map(x => [x.querySelector('.value').textContent, x.querySelector('.hint') ? x.querySelector('.hint').textContent : '']));
    const m = /^期間內送出（含 (\d+) 件已撤回）$/.exec(t[0][1]);
    const rejected = +(/^(\d+) \//.exec(t[4][1]) || [0, 0])[1];
    ok(m && +t[0][0] === +t[1][0] + +t[2][0] + +t[3][0] + rejected + +m[1], 'total tile explains the withdrawn gap: ' + t[0].join(' ') + ' / ' + t.slice(1, 5).map(x => x[0]).join('+'));
    ok(await pg.evaluate(() => { const r = document.querySelector('.app-bar-right'); return r.lastElementChild.id === 'who' && r.firstElementChild.classList.contains('pill-link'); }),
       'dashboard header: page link first, signed-in user at the far right'); }
  ok(await pg.locator('#tiles .tile').first().locator('.unit').count() === 0 && (await pg.locator('#tiles .tile .unit').allTextContents()).join('|').includes('%'), 'tile units: plain counts have no unit, percentages do');
  ok(await pg.locator('#speed .hbar').count() === 3 && await pg.locator('#speed .tag').count() === 1, 'speed: 3 stages, one marked 最久');
  ok((await pg.locator('#speed .hbar', { hasText: '核發主管' }).locator('.tag').count()) === 1, 'stage2 (8h) is the slowest');
  { const t = await pg.evaluate(() => ['speed', 'pending', 'tiles', 'reject-summary'].map(id => document.getElementById(id).textContent).join('|'));
    ok(t.includes('部門主管') && t.includes('核發主管') && !t.includes('第一關') && !t.includes('第二關'), 'dashboard: stage names match the progress bar'); }
  ok((await pg.textContent('#top-items')).includes('HP-9') && (await pg.textContent('#top-items')).includes('HP-0'), 'top items lists part numbers');
  ok(await pg.evaluate(() => { const d = [...document.querySelectorAll('#top-items td.nowrap')].map(td => td.textContent);
       return d.length > 0 && d.every(t => /^(\d{4}\/)?\d{2}\/\d{2}$/.test(t)); }), 'dashboard: top items dates use slashes');
  ok((await pg.textContent('#external-targets')).includes('示範客戶B'), 'external targets listed');
  ok((await pg.textContent('#reject-reasons')).includes('資料不足（測試）'), 'reject reasons listed');
  ok((await pg.locator('#purpose .flag').count()) >= 1, 'external purposes tagged 外部');
  // 先捲到圖表再移入滑鼠（捲動會關閉提示框，這是設計上的行為）
  await pg.locator('#monthly .col').last().scrollIntoViewIfNeeded();
  await pg.waitForTimeout(300);
  await pg.locator('#monthly .col').last().hover();
  ok(!(await pg.locator('#tooltip').isHidden()) && (await pg.textContent('#tooltip')).includes('申請'), 'hover tooltip on month column');
  await pg.locator('#speed .hbar').first().focus();
  ok(!(await pg.locator('#tooltip').isHidden()) && (await pg.textContent('#tooltip')).includes('中位數'), 'keyboard focus shows tooltip');
  if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/s9-desktop.png', fullPage: true });

  ok(await pg.evaluate(() => !document.getElementById('dash').classList.contains('settled') &&
       getComputedStyle(document.querySelector('#tiles .tile')).animationName === 'fade'), 'dashboard: the first load plays the entrance');
  ok(await pg.evaluate(() => [...document.querySelectorAll('#speed .tag')].every(t => t.textContent === '耗時最久')), 'speed: the slowest stage is tagged 耗時最久');
  // 篩選：本月
  await pg.click('#filters [data-preset=month]');
  await pg.waitForFunction(() => document.querySelectorAll('#monthly .col').length === 1);
  ok(await pg.inputValue('#from') !== '' && await pg.locator('#monthly .col').count() === 1, 'preset 本月 refilters');
  ok(await pg.getAttribute('#filters [data-preset=month]', 'aria-pressed') === 'true' && await pg.locator('#apply-btn').isHidden(), 'preset button shows as selected');
  ok(await pg.locator('#dash .eyebrow').count() === 0 && !(await pg.getAttribute('#dash', 'class') || '').includes('first-load'), 'dashboard: no eyebrow above the title; first-load placeholders gone');
  ok(await pg.evaluate(() => document.getElementById('dash').classList.contains('settled') &&
       getComputedStyle(document.querySelector('#tiles .tile')).animationName === 'none' &&
       getComputedStyle(document.querySelector('#monthly .bar')).animationName === 'none' && !document.querySelector('.reveal')),
     'dashboard: a new period swaps numbers and bars without replaying the entrance; no scroll fade-in');
  ok(/^\d{4}\/\d{2}\/01 至 \d{4}\/\d{2}\/\d{2} 送出的申請$/.test(await pg.textContent('#range-text')),
     'dashboard: the period is written with slashes like the other pages (' + await pg.textContent('#range-text') + ')');
  // 快選期間不顯示日期欄；「自訂」才出現；匯出是白底次按鈕
  ok(await pg.locator('#filters .range').isHidden() && await pg.evaluate(() => { const c = document.getElementById('export-btn').classList;
       return c.contains('secondary') && !c.contains('primary'); }), 'dashboard: presets hide the date fields; 匯出 Excel is a secondary button');
  await pg.click('#filters [data-preset=custom]');
  ok(await pg.locator('#from').isVisible() && await pg.locator('#apply-btn').isVisible() && await pg.evaluate(() => document.activeElement.id === 'from'),
     'dashboard: 自訂 shows the dates and 套用, focus on 起日');
  // 最常被調閱的品號：超過 8 個先列 8 個＋「顯示全部（N）」
  global.PATCH_RPC = { dashboard_data: v => Object.assign(v, { top_items: Array.from({ length: 12 }, (_, i) =>
    ({ part: 'ZZ-' + String(i + 1).padStart(3, '0'), name: '示範零件', n: 20 - i, last_day: '2026-01-02' })) }) };
  await pg.click('#filters [data-preset="3m"]');
  await pg.waitForFunction(() => document.querySelectorAll('#top-items tbody tr').length === 8);
  ok(await pg.textContent('#top-items .more-btn') === '顯示全部（12）' && await pg.locator('#filters .range').isHidden(), 'top items: first 8 + 顯示全部（12）');
  await pg.click('#top-items .more-btn');
  ok(await pg.locator('#top-items tbody tr').count() === 12 && await pg.locator('#top-items .more-btn').count() === 0, 'top items: 顯示全部 lists all 12');
  global.PATCH_RPC = null;
  await pg.click('#filters [data-preset=month]');
  await pg.waitForFunction(() => document.querySelectorAll('#monthly .col').length === 1 && !document.getElementById('dash').hasAttribute('aria-busy'));
  let nSlow = 0;
  global.SLOW = u => u.pathname === '/rest/v1/rpc/dashboard_data' ? (nSlow++ === 0 ? 1500 : 1) : 0;
  await pg.click('#filters [data-preset=all]');   // 這次比較慢
  ok(await pg.getAttribute('#dash', 'aria-busy') === 'true', 'dashboard: marked busy while loading');
  await pg.click('#filters [data-preset=month]');
  await pg.waitForFunction(() => !document.getElementById('dash').hasAttribute('aria-busy'));
  await pg.waitForTimeout(1700);
  global.SLOW = null;
  ok(await pg.locator('#monthly .col').count() === 1 && await pg.getAttribute('#dash', 'aria-busy') === null,
     'dashboard: a slower earlier response does not overwrite the latest filter');
  global.FAIL_ONCE = u => u.pathname === '/rest/v1/rpc/dashboard_data';
  await pg.click('#filters [data-preset="3m"]');
  await pg.waitForSelector('#dash-message.load-error .message-link');
  ok((await pg.textContent('#dash-message .message-text')).startsWith('無法載入看板') && await pg.getAttribute('#dash', 'aria-busy') === null,
     'dashboard: a load error offers 再試一次');
  await pg.click('#dash-message .message-link');
  await pg.waitForFunction(() => document.querySelectorAll('#monthly .col').length === 3 && document.getElementById('dash-message').hidden);
  ok(true, 'dashboard: 再試一次 reloads');

  // 匯出
  await pg.click('#filters [data-preset=all]');
  await pg.waitForFunction(() => document.querySelectorAll('#monthly .col').length > 1);
  const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('#export-btn')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8');
  const allN = (await pool.query('select count(*)::int n from public.requests')).rows[0].n;
  ok(csv.charCodeAt(0) === 0xfeff && csv.split('\r\n')[0].startsWith('\ufeff單號,申請時間,申請人'), 'CSV has BOM + Chinese headers');
  ok(csv.split('\r\n').length === allN + 1, 'CSV has all rows (' + allN + ')');
  await pg.waitForFunction(() => document.getElementById('export-btn').classList.contains('is-done'));
  ok((await pg.textContent('#export-btn .btn-label')) === '已匯出', 'export button shows done state');
  if (process.env.SHOT_DIR) await pg.locator('#export-btn').screenshot({ path: process.env.SHOT_DIR + '/export-done.png' });
  await pg.waitForFunction(() => document.querySelector('#export-btn .btn-label').textContent === '匯出 Excel');
  ok(!(await pg.getAttribute('#export-btn', 'class')).includes('is-'), 'export button returns to normal');
  ok(csv.includes(",'=1+1,") && !csv.includes(",=1+1,"), 'CSV guards formula injection');
  ok(/^drawing-requests_all_\d{4}-\d{2}-\d{2}\.csv$/.test(dl.suggestedFilename()), 'download filename ' + dl.suggestedFilename());
  await pg.context().close();

  pg = await openAsDash(ISS);
  await pg.waitForSelector('#tiles .tile');
  if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/s9-mobile.png', fullPage: true });
  const overflow = await pg.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > document.documentElement.clientWidth + 1);
  ok(!overflow, 'dashboard: no horizontal scroll on phone');
  await pg.context().close();

  if (process.env.SHOT_DIR) {   // 深色模式截圖
    const darkPage = async (uid, url, sel) => {
      const cd = await b3.newContext({ ...devices['iPhone 13'], ...RM, colorScheme: 'dark' });
      await cd.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
        `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake.id.token-for-testing',getDecodedIDToken:()=>({sub:'U'+'7'.repeat(32)})};` }));
      await cd.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
      await cd.route(SB + '/**', api);
      await cd.addInitScript(AUTO_SHEET);
      global.CURRENT = uid;
      const pd = await cd.newPage();
      await pd.goto(url); await pd.waitForSelector(sel);
      return pd;
    };
    let pd = await darkPage(ISS, PAGE + 'dashboard.html', '#tiles .tile');
    await pd.screenshot({ path: process.env.SHOT_DIR + '/dark-dash.png' }); await pd.context().close();
    pd = await darkPage(U.app, PAGE + '?tab=mine', '#mine-list .request-item');
    await pd.screenshot({ path: process.env.SHOT_DIR + '/dark-mine.png' }); await pd.context().close();
    pd = await darkPage(U.app, PAGE, '#view-new:not([hidden])');
    await pd.screenshot({ path: process.env.SHOT_DIR + '/dark-form.png' }); await pd.context().close();
  }
  // 外觀：頁尾「跟著手機／淺色／深色」，記在這支手機，重新開啟也一樣；管理看板共用
  pg = await openAs(U.app, PAGE);
  await pg.emulateMedia({ colorScheme: 'light' });   // 截圖用的深色模式下也從淺色開始
  await pg.waitForSelector('#view-new:not([hidden])');
  // 減少動態效果時，背景色在下一格畫面才換好：讀之前先等兩格
  const bg = () => pg.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(getComputedStyle(document.body).backgroundColor)))));
  const lightBg = await bg();
  ok(await pg.locator('[data-theme-opt="auto"]').getAttribute('aria-checked') === 'true' && (await pg.locator('[data-theme-opt="auto"]').textContent()) === '跟隨系統', 'theme: defaults to 跟隨系統 (light background kept)');
  await pg.click('[data-theme-opt="dark"]');
  ok(await pg.evaluate(() => document.documentElement.dataset.theme) === 'dark' && await bg() !== lightBg, 'theme: 深色 switches the page to dark');
  ok(await pg.evaluate(() => document.querySelector('meta[name="theme-color"]').content) === '#16181b', 'theme: browser bar colour follows the choice');
  await pg.reload(); await pg.waitForSelector('#view-new:not([hidden])');
  ok(await pg.evaluate(() => document.documentElement.dataset.theme) === 'dark' && await pg.locator('[data-theme-opt="dark"]').getAttribute('aria-checked') === 'true', 'theme: choice is remembered after reopening');
  await pg.goto(PAGE + 'dashboard.html'); await pg.waitForSelector('[data-theme-pick]', { state: 'attached' });
  ok(await pg.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'theme: dashboard uses the same choice');
  await pg.goto(PAGE); await pg.waitForSelector('#view-new:not([hidden])');
  await pg.click('[data-theme-opt="light"]');
  ok(await pg.evaluate(() => document.documentElement.dataset.theme) === 'light' && await bg() === lightBg, 'theme: 淺色 restores the original light background');
  await pg.click('[data-theme-opt="auto"]');
  ok(await pg.evaluate(() => !document.documentElement.hasAttribute('data-theme') && localStorage.getItem('app-theme') === null), 'theme: 跟著手機 clears the choice');
  await pg.context().close();
  // 申請頁：有權限的人看到「管理看板」連結
  pg = await openAs(ISS, PAGE);
  ok(await pg.locator('#dash-link').isVisible(), 'issuer sees 管理看板 link');
  await pg.context().close();
  pg = await openAs(U.app, PAGE);
  ok(await pg.locator('#dash-link').isHidden(), 'applicant has no 管理看板 link');
  await pg.context().close();

  // ---------- 申請查詢 ----------
  // 一般申請人沒有查詢分頁
  pg = await openAs(U.app, PAGE + '?tab=search');
  ok(await pg.locator('a[data-tab=search]').isHidden() && await pg.locator('#view-new').isVisible(), 'applicant: no search tab, ?tab=search falls back');
  await pg.context().close();
  // 部門主管：只查得到自己管理的部門
  const mgrDepts = (await pool.query(`select count(*)::int n from public.requests r join public.departments d on d.id = r.department_id where d.manager_id = $1`, [U.mgr])).rows[0].n;
  const ps = await openAs(U.mgr, PAGE + '?tab=search');
  await ps.waitForSelector('#view-search:not([hidden]) #search-list .request-item');
  ok((await ps.textContent('#search-count')).includes('共 ' + mgrDepts + ' 筆') && (await ps.textContent('#search-scope')).includes('品管課'),
     'manager search scope is own departments (' + mgrDepts + ')');
  ok((await ps.locator('#search-list .request-item').count()) === Math.min(20, mgrDepts) && await ps.locator('#search-list .copy-request, #search-list .danger').count() === 0,
     'search results are read-only cards');
  // 關鍵字：單號
  const someDoc = (await pool.query(`select doc_no from public.requests where items like 'RV-0001%'`)).rows[0].doc_no;
  await ps.fill('#search-q', someDoc);
  await ps.press('#search-q', 'Enter');
  await ps.waitForFunction(d => document.querySelectorAll('#search-list .request-item').length === 1 && document.querySelector('#search-list .request-item').dataset.doc === d, someDoc);
  ok(true, 'search by doc number finds one');
  // 狀態篩選
  await ps.fill('#search-q', '');
  await ps.click('#view-search .status-filter button[data-status="已駁回"]');
  await ps.waitForFunction(() => document.querySelector('#search-list .request-item') && [...document.querySelectorAll('#search-list .badge.status')].every(b => b.textContent === '已駁回'));
  ok(true, 'status filter shows only 已駁回');
  // 找不到
  await ps.fill('#search-q', '不存在的品號ZZZ');
  await ps.press('#search-q', 'Enter');
  await ps.waitForSelector('#search-message.empty-state');
  ok((await ps.textContent('#search-message')).includes('找不到'), 'empty search result explained');
  // 查詢失敗：上一個條件的結果先清掉（以免誤以為是這次的結果），旁邊有「再試一次」
  await ps.fill('#search-q', someDoc);
  await ps.click('#view-search .status-filter button[data-status=""]');
  await ps.waitForFunction(d => document.querySelectorAll('#search-list .request-item').length === 1 && document.querySelector('#search-list .request-item').dataset.doc === d, someDoc);
  global.FAIL_ONCE = u => u.pathname === '/rest/v1/rpc/search_requests';
  await ps.press('#search-q', 'Enter');
  await ps.waitForSelector('#search-message.load-error .message-link');
  ok((await ps.textContent('#search-message .message-text')).startsWith('無法查詢') && await ps.locator('#search-list .request-item').count() === 0 &&
     await ps.textContent('#search-count') === '' && await ps.locator('#search-more').isHidden(), 'search: a failed search clears old results and offers 再試一次');
  global.SLOW = u => u.pathname === '/rest/v1/rpc/search_requests' ? 800 : 0;
  await ps.click('#search-message .message-link');
  ok(await ps.locator('#view-search .skel-list').count() === 1 && await ps.locator('#search-message').isHidden(), 'search: an empty list shows a skeleton while searching');
  await ps.waitForFunction(d => document.querySelectorAll('#search-list .request-item').length === 1 && document.querySelector('#search-list .request-item').dataset.doc === d, someDoc);
  ok(await ps.locator('#view-search .skel-list').count() === 0, 'search: 再試一次 runs the search again');
  await ps.fill('#search-q', '');
  await ps.press('#search-q', 'Enter');
  ok(await ps.getAttribute('#search-list', 'aria-busy') === 'true' && await ps.locator('#search-message').isHidden() && await ps.locator('#search-list .request-item').count() === 1,
     'search: old results stay (dimmed) while searching, no 查詢中 message');
  await ps.waitForFunction(() => !document.getElementById('search-list').hasAttribute('aria-busy') && document.querySelectorAll('#search-list .request-item').length > 1);
  global.SLOW = null;
  ok(await ps.locator('#search-list .item-time').first().evaluate(e => getComputedStyle(e).whiteSpace) === 'nowrap', 'search card: date and time stay on one line');
  if (process.env.SHOT_DIR) { await ps.fill('#search-q', ''); await ps.click('#view-search .status-filter button[data-status=""]'); await ps.waitForSelector('#search-list .request-item'); await ps.screenshot({ path: process.env.SHOT_DIR + '/search.png', fullPage: true }); }
  await ps.context().close();
  // 核發主管：查得到全部
  const searchAllN = (await pool.query('select count(*)::int n from public.requests')).rows[0].n;
  const ps2 = await openAs(ISS, PAGE + '?tab=search');
  await ps2.waitForSelector('#view-search:not([hidden]) #search-list .request-item');
  ok((await ps2.textContent('#search-count')).includes('共 ' + searchAllN + ' 筆') && (await ps2.textContent('#search-scope')).includes('全部'), 'issuer searches all (' + searchAllN + ')');
  if (searchAllN > 20) {
    await ps2.click('#search-more');
    await ps2.waitForFunction(n => document.querySelectorAll('#search-list .request-item').length === Math.min(40, n), searchAllN);
    ok(true, 'load more appends next page');
  }
  await ps2.context().close();

  // ---------- 待我簽核：急迫度 ----------
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const urgentDoc = (await asUser(U.app, `select public.submit_request((select id from public.departments where name = '品管課'), null, array['圖面'],
      'URG-1/今天要的零件', '設計參考', null, array['2D PDF'], null, $1::date, null) as d`, [today]))[0].d;
  await pool.query(`update public.requests set created_at = now() - interval '3 days' where items like 'RV-0002%' and status = '申請主管簽核中'`);
  const pu = await openAs(U.mgr, PAGE + '?tab=review');
  await pu.waitForSelector('#view-review:not([hidden]) .review-item');
  const firstItem = pu.locator('#review-list .review-item').first();
  ok(await firstItem.getAttribute('data-doc') === urgentDoc && (await firstItem.locator('.u-over').textContent()).includes('今天就要'),
     'urgent request (needed today) sorted first with red chip');
  ok(await firstItem.locator('.card-detail').isHidden() && await firstItem.locator('button.approve').isVisible(), 'card shows summary and actions, details collapsed');
  ok(await firstItem.evaluate(li => { const t = li.querySelector('.detail-toggle').getBoundingClientRect(), b = li.querySelector('.review-body').getBoundingClientRect();
       const n = li.querySelector('.review-next'); return t.height >= 44 && t.width >= b.width - 40 && getComputedStyle(n).borderTopStyle === 'solid'; }),
     'detail toggle is a full-width 44px row; a divider separates details from the buttons');
  await firstItem.locator('.detail-toggle').click();
  ok(await firstItem.locator('.card-detail').isVisible() && (await firstItem.locator('.detail-toggle').textContent()).includes('收起'), 'details expand on tap');
  if (process.env.SHOT_DIR) await pu.screenshot({ path: process.env.SHOT_DIR + '/review-urgency.png', fullPage: true });
  await pu.context().close();

  // ---------- 管理設定（系統管理員） ----------
  const ADM = 'aaaaaaaa-0000-4000-8000-000000000009', NEWBIE = 'aaaaaaaa-0000-4000-8000-000000000010', STRAY = 'aaaaaaaa-0000-4000-8000-000000000011';
  await pool.query(`insert into auth.users values ('${ADM}'), ('${NEWBIE}');
    insert into public.profiles (id, line_user_id, display_name, active, is_admin) values ('${ADM}', 'U${'a'.repeat(32)}', '示範管理員', true, true);
    insert into public.profiles (id, line_user_id, display_name, active) values ('${NEWBIE}', 'U${'b'.repeat(32)}', '示範新同仁', false);`);
  ok((await pool.query(`select count(*)::int n from public.notifications where kind = '新帳號待啟用' and subject_id = '${NEWBIE}' and recipient_id = '${ADM}'`)).rows[0].n === 1,
     'new account queues a notice for the admin');
  // 非管理員看不到，?tab=admin 退回新增申請
  pg = await openAs(U.app, PAGE + '?tab=admin');
  ok(await pg.locator('a[data-tab=admin]').isHidden() && await pg.locator('#view-new').isVisible(), 'non-admin: no admin tab, ?tab=admin falls back');
  await pg.context().close();

  const pa = await openAs(ADM, PAGE + '?tab=admin');
  await pa.waitForSelector('#view-admin:not([hidden]) .pending-row');
  ok(await pa.textContent('#admin-count') === '2' && await pa.locator('.pending-row').count() === 2, 'admin sees pending accounts with count badge');
  global.FAIL_ONCE = u => u.pathname === '/rest/v1/profiles' && !u.searchParams.get('id');
  await pa.click('#admin-refresh');
  await pa.waitForSelector('#admin-message.load-error .message-link');
  ok((await pa.textContent('#admin-message .message-text')).startsWith('無法載入'), 'admin: a load error offers 再試一次');
  await pa.click('#admin-message .message-link');
  await pa.waitForSelector('#admin-message', { state: 'hidden' });
  ok(await pa.locator('.pending-row').count() === 2, 'admin: 再試一次 reloads');
  // 一鍵啟用：通知本人，並自動展開角色設定
  const nAct = notifyCalls;
  await pa.click(`.pending-row[data-id="${NEWBIE}"] button.activate`);
  await pa.waitForSelector(`.user-row[data-id="${NEWBIE}"] .user-head[aria-expanded="true"]`);
  ok((await pa.textContent('#admin-message')).includes('已啟用 示範新同仁') && await pa.textContent('#admin-count') === '1', 'activate moves user to list and updates count');
  ok((await pool.query(`select active from public.profiles where id = '${NEWBIE}'`)).rows[0].active &&
     (await pool.query(`select count(*)::int n from public.notifications where kind = '帳號已開通' and recipient_id = '${NEWBIE}'`)).rows[0].n === 1 &&
     notifyCalls > nAct, 'activation saved and user notified');
  // 設定角色：開關即時儲存
  await pa.locator(`.user-row[data-id="${NEWBIE}"] input.switch[data-field="is_dcc"]`).check();
  await pa.waitForFunction(() => document.getElementById('admin-message').textContent.includes('文管 已開啟'));
  ok((await pool.query(`select is_dcc from public.profiles where id = '${NEWBIE}'`)).rows[0].is_dcc &&
     (await pa.locator(`.user-row[data-id="${NEWBIE}"] .user-tags`).textContent()).includes('文管'), 'role switch saves and updates tags');
  // 不能拿掉最後一位管理員（資料庫擋下，開關恢復原狀）
  await pa.click(`.user-row[data-id="${ADM}"] .user-head`);
  await pa.locator(`.user-row[data-id="${ADM}"] input.switch[data-field="is_admin"]`).uncheck();
  await pa.waitForSelector('#admin-message.error');
  ok((await pa.textContent('#admin-message')).includes('至少要保留一位') &&
     await pa.locator(`.user-row[data-id="${ADM}"] input.switch[data-field="is_admin"]`).isChecked() &&
     (await pool.query(`select is_admin from public.profiles where id = '${ADM}'`)).rows[0].is_admin, 'cannot remove the last admin; switch reverts');
  // 刪除帳號：待啟用的陌生人可以刪；有申請紀錄的人不能刪（請改停用）；按取消不會刪
  await pool.query(`insert into auth.users values ('${STRAY}');
    insert into public.profiles (id, line_user_id, display_name, active) values ('${STRAY}', 'U${'c'.repeat(32)}', '示範陌生人', false);`);
  await pa.click('#admin-refresh');
  await pa.waitForSelector(`.pending-row[data-id="${STRAY}"]`);
  await pa.evaluate(() => { window.__autoSheet = false; });
  const strayRow = pa.locator(`.pending-row[data-id="${STRAY}"]`);
  await strayRow.locator('.delete-user').click();
  await pa.waitForSelector('#confirm-sheet:not([hidden])');
  ok((await pa.textContent('#confirm-sheet .sheet-title')).includes('示範陌生人') && (await pa.textContent('#confirm-sheet .sheet-body')).includes('無法復原'), 'delete user: confirm sheet explains');
  await pa.click('#confirm-sheet .sheet-cancel');
  ok((await pool.query(`select count(*)::int n from public.profiles where id = '${STRAY}'`)).rows[0].n === 1, 'delete user: cancel keeps the account');
  await pa.evaluate(() => { window.__autoSheet = true; });
  await strayRow.locator('.delete-user').click();
  await pa.waitForFunction(() => document.getElementById('admin-message').textContent.includes('已刪除 示範陌生人'));
  ok((await pool.query(`select (select count(*) from public.profiles where id = '${STRAY}') + (select count(*) from auth.users where id = '${STRAY}') as n`)).rows[0].n == 0 &&
     await pa.locator(`.pending-row[data-id="${STRAY}"], .user-row[data-id="${STRAY}"]`).count() === 0, 'delete user: pending stranger removed from DB and list');
  await pa.click(`.user-row[data-id="${U.app}"] .user-head`);
  await pa.locator(`.user-row[data-id="${U.app}"] .delete-user`).click();
  await pa.waitForSelector('#admin-message.error');
  ok((await pa.textContent('#admin-message')).includes('已有申請或簽核紀錄') && (await pool.query(`select count(*)::int n from public.profiles where id = '${U.app}'`)).rows[0].n === 1,
     'delete user: account with history refused, suggests 停用');
  await pa.click(`.user-row[data-id="${ADM}"] .user-head`);
  ok(await pa.locator(`.user-row[data-id="${ADM}"] .delete-user`).count() === 0, 'delete user: no delete button for yourself');
  if (process.env.SHOT_DIR) await pa.locator(`.user-row[data-id="${U.app}"]`).screenshot({ path: process.env.SHOT_DIR + '/admin-delete.png' }).catch(() => {});
  await pa.click(`.user-row[data-id="${ADM}"] .user-head`);
  // 搜尋
  await pa.fill('#admin-search', '新同仁');
  ok(await pa.locator('#admin-user-list .user-row').count() === 1, 'search filters users');
  await pa.fill('#admin-search', '');
  if (process.env.SHOT_DIR) await pa.screenshot({ path: process.env.SHOT_DIR + '/admin-users.png', fullPage: true });
  // 上線檢查：列出還沒有主管的部門；角色、主管改了會立刻更新
  await pa.waitForFunction(() => document.querySelector('#admin-check [data-check="products"]') && !document.querySelector('#admin-check').textContent.includes('讀取中'));
  const chk = async k => pa.locator(`#admin-check [data-check="${k}"]`).getAttribute('class');
  ok(await pa.locator('#admin-check').isVisible() && /\d／4 完成/.test(await pa.textContent('#admin-check .check-score')), 'launch check shown with score');
  ok((await chk('managers')).includes('is-todo') && (await pa.textContent('#admin-check [data-check="managers"]')).includes('採購課'), 'launch check lists departments without managers');
  ok((await chk('issuer')).includes('is-ok') && (await chk('dcc')).includes('is-ok') && (await chk('products')).includes('is-ok'), 'launch check: issuer, dcc, products ok');
  ok((await pa.textContent('#admin-check .check-info')).includes('未啟用'), 'launch check mentions inactive accounts');
  if (process.env.SHOT_DIR) await pa.locator('#admin-check').screenshot({ path: process.env.SHOT_DIR + '/admin-check.png' });
  await pa.locator('#admin-check [data-check="managers"] .check-go').click();
  ok(await pa.locator('#admin-depts').isVisible(), 'launch check 去設定 opens 部門與主管');
  // 部門主管
  await pa.click('#admin-tab-depts');
  const buyRow = pa.locator('.dept-row', { has: pa.locator('.dept-name', { hasText: /^採購課$/ }) });
  ok((await buyRow.textContent()).includes('未設定主管'), 'department without manager is flagged');
  await buyRow.locator('select.dept-manager').selectOption(NEWBIE);
  await pa.waitForFunction(() => document.getElementById('admin-message').textContent.includes('部門主管已設為'));
  ok((await pool.query(`select p.display_name from public.departments d join public.profiles p on p.id = d.manager_id where d.name = '採購課'`)).rows[0].display_name === '示範新同仁',
     'admin sets department manager');
  ok(!(await pa.textContent('#admin-check [data-check="managers"]')).includes('採購課'), 'launch check updates after setting a manager');
  // 管理員替文管開休假：標籤與上線檢查同步
  await pa.click('#admin-tab-users');
  await pa.click(`.user-row[data-id="${DCC}"] .user-head`);
  await pa.locator(`.user-row[data-id="${DCC}"] .away-switch`).check();
  await pa.waitForSelector(`.user-row[data-id="${DCC}"] .badge-away`);
  ok((await pool.query(`select away_until = 'infinity' a from public.profiles where id = '${DCC}'`)).rows[0].a &&
     (await pa.textContent('#admin-check [data-check="dcc"]')).includes('休假中'), 'away: admin sets leave for a dcc; tag and launch check update');
  await pa.locator(`.user-row[data-id="${DCC}"] .away-switch`).uncheck();
  await pa.waitForFunction(id => !document.querySelector(`.user-row[data-id="${id}"] .badge-away`), DCC);
  await pa.click(`.user-row[data-id="${DCC}"] .user-head`);
  await pa.click('#admin-tab-depts');
  // 錯誤紀錄（只有管理員看得到）
  await pa.click('#admin-tab-errors');
  await pa.waitForSelector('#admin-error-list .error-row');
  const er = await pa.textContent('#admin-error-list');
  ok(er.includes('尚未設定部門主管') && er.includes('示範申請人') && er.includes('iPhone') && (await pa.textContent('#admin-errors-n')).includes('近 7 天'), 'admin: error log lists errors with who, device');
  if (process.env.SHOT_DIR) await pa.screenshot({ path: process.env.SHOT_DIR + '/admin-errors.png', fullPage: true });
  // 自動備份：產生備份碼 → Apps Script（模擬 Google 雲端硬碟）用它備份 → 狀態顯示上次備份
  ok((await pa.textContent('#backup-status')).includes('還沒設定') && (await pa.textContent('#backup-token-btn')) === '產生備份碼', 'backup: not configured yet');
  await pa.click('#backup-token-btn');
  await pa.waitForSelector('#backup-token-out .backup-token');
  const bkTok = (await pa.textContent('#backup-token-out .backup-token')).trim();
  await pa.waitForFunction(() => document.getElementById('backup-status').textContent.includes('還沒有收到第一次備份'));
  ok(/^bk_[0-9a-f]{64}$/.test(bkTok) && (await pa.textContent('#backup-token-out')).includes('只會顯示這一次'), 'backup: admin generates a token shown once');
  if (process.env.SHOT_DIR) await pa.locator('#admin-backup').screenshot({ path: process.env.SHOT_DIR + '/admin-backup.png' });
  const gas = runAppsScript(bkTok);
  await gas.run('backupNow');
  const bkRoot = gas.drive.find('圖面申請備份');
  const bkDay = bkRoot && bkRoot.folders[0];
  const bkFiles = bkDay ? bkDay.files.map(f => f.name).sort().join(',') : '';
  const bkDayName = bkDay ? bkDay.name : '';
  const nReqAll = (await pool.query('select count(*)::int n from public.requests')).rows[0].n;
  ok(bkFiles === ['申請概況_' + bkDayName + '.xlsx', '完整備份.json', '申請單.csv', '逐筆品項.csv', '簽核紀錄.csv', '帳號.csv', '部門.csv', '產品主檔.csv', '測試報告清單.csv', '摘要.txt'].sort().join(','),
     'backup: Apps Script writes 申請概況 xlsx, json, 6 CSV and summary (' + bkFiles + ')');
  // 申請概況.xlsx：欄位與看板「匯出 Excel」完全相同、新的在前、時間是日期格式；暫時的試算表會刪掉
  const dashCols = [...fs.readFileSync(ROOT + '/dashboard.js', 'utf8').match(/var EXPORT_COLUMNS = \[([\s\S]*?)\];/)[1].matchAll(/\["\w+", "([^"]+)"\]/g)].map(m => m[1]);
  const xs = gas.sheets[0];
  const xHead = xs.sheet.cells.find(c => c.r === 1).v[0];
  const xRows = xs.sheet.cells.find(c => c.r === 2).v;
  const newest = (await pool.query(`select doc_no, created_at from public.requests order by created_at desc limit 1`)).rows[0];
  ok(xHead.join(',') === dashCols.join(',') && dashCols.length === 26, 'backup xlsx: same 26 columns as 看板匯出 Excel');
  ok(xRows.length === nReqAll && xRows[0][0] === newest.doc_no && Object.prototype.toString.call(xRows[0][1]) === '[object Date]' && xRows[0][1].getTime() === newest.created_at.getTime() && ['是', '否'].includes(xRows[0][9]),
     'backup xlsx: every request, newest first, real date-times, 是/否');
  ok(xs.tz === 'Asia/Taipei' && xs.sheet.frozen === 1 && xs.sheet.filter && xs.sheet.formats.some(f => f.c === 2 && f.f === 'yyyy/mm/dd hh:mm') &&
     gas.trashed.includes(xs.id) && bkDay.files.find(f => f.name.endsWith('.xlsx')).data === 'xlsx-of-' + xs.id,
     'backup xlsx: Taipei time zone, frozen header, filter, temp sheet removed after export');
  const reqCsv = bkDay.files.find(f => f.name === '申請單.csv').data;
  const nReq = (await pool.query('select count(*)::int n from public.requests')).rows[0].n;
  ok(reqCsv.startsWith('﻿') && reqCsv.split('\r\n')[0].startsWith('\uFEFF單號,申請時間,狀態,申請人,所屬部門') && reqCsv.trim().split('\r\n').length >= nReq + 1,
     'backup: 申請單.csv has BOM, header and every request (' + nReq + ')');
  // 給人看的 CSV：申請人是名字、時間是台灣時間，不會出現系統編號（UUID）
  const firstReq = (await pool.query(`select r.doc_no, p.display_name, to_char(r.created_at at time zone 'Asia/Taipei', 'YYYY/MM/DD HH24:MI') t
    from public.requests r join public.profiles p on p.id = r.applicant_id order by r.created_at limit 1`)).rows[0];
  const reqLine = reqCsv.split('\r\n').find(l => l.startsWith(firstReq.doc_no + ','));
  const UUIDRE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
  ok(reqLine && reqLine.startsWith(firstReq.doc_no + ',' + firstReq.t + ',') && reqLine.includes(',' + firstReq.display_name + ',') &&
     !UUIDRE.test(reqLine.split(',').slice(0, -1).join(',')), 'backup: 申請單.csv shows names and Taipei time, no IDs before 系統編號');
  const evCsv = bkDay.files.find(f => f.name === '簽核紀錄.csv').data;
  ok(evCsv.split('\r\n')[0] === '\uFEFF時間,單號,動作,關卡,操作人,說明,紀錄編號' && !UUIDRE.test(evCsv), 'backup: 簽核紀錄.csv readable with doc numbers and names');
  const full = JSON.parse(bkDay.files.find(f => f.name === '完整備份.json').data);
  ok(full.tables.requests.length === nReq && full.tables.products.length === (await pool.query('select count(*)::int n from public.products')).rows[0].n,
     'backup: full json has every request and product');
  await gas.run('backupNow');
  ok(gas.drive.find('圖面申請備份').folders.length === 1, 'backup: running twice a day keeps one folder for the day');
  await pa.click('#admin-tab-users'); await pa.click('#admin-tab-errors');
  await pa.waitForFunction(() => document.getElementById('backup-status').textContent.includes('上次備份'));
  ok((await pa.locator('#backup-status.is-ok').count()) === 1 && (await pa.textContent('#backup-token-btn')) === '重新產生備份碼', 'backup: status shows last backup');
  await pa.click('#backup-token-btn');   // 確認面板自動按確定
  await pa.waitForFunction(old => { const t = document.querySelector('#backup-token-out .backup-token'); return t && t.textContent.trim() !== old; }, bkTok);
  let gasErr = '';
  try { await gas.run('backupNow'); } catch (e) { gasErr = e.message; }
  ok(gasErr.includes('備份碼錯誤') && gas.mails.length === 1 && gas.mails[0].subject.includes('備份失敗'), 'backup: old token fails after regenerating and emails the owner');
  await pa.click('#admin-tab-depts');
  await pa.click('#admin-tab-depts');
  // 停用部門主管前要先換人
  await pa.click('#admin-tab-users');
  await pa.click(`.user-row[data-id="${NEWBIE}"] .user-head`);
  ok(await pa.locator('#admin-user-list .user-head[aria-expanded="true"]').count() === 1, 'only one user expanded at a time');
  await pa.locator(`.user-row[data-id="${NEWBIE}"] input.switch[data-field="active"]`).uncheck();
  await pa.waitForSelector('#admin-message.error');
  ok((await pa.textContent('#admin-message')).includes('採購課') && (await pool.query(`select active from public.profiles where id = '${NEWBIE}'`)).rows[0].active,
     'cannot deactivate a department manager');
  // 新增部門
  await pa.click('#admin-tab-depts');
  await pa.click('#admin-dept-add button[type=submit]');
  ok((await pa.textContent('#admin-dept-error')).includes('請填寫'), 'new department requires a name');
  await pa.fill('#admin-dept-name', '採購課');
  await pa.click('#admin-dept-add button[type=submit]');
  ok((await pa.textContent('#admin-dept-error')).includes('已經有'), 'duplicate department name rejected');
  await pa.fill('#admin-dept-name', '示範工務課');
  await pa.click('#admin-dept-add button[type=submit]');
  await pa.waitForSelector('.dept-row .dept-name:text-is("示範工務課")');
  const nd = (await pool.query(`select sort_order, active from public.departments where name = '示範工務課'`)).rows[0];
  ok(nd && nd.active && nd.sort_order < 99, 'admin adds a department (sorted before 其他)');
  if (process.env.SHOT_DIR) await pa.screenshot({ path: process.env.SHOT_DIR + '/admin-depts.png', fullPage: true });
  // 產品主檔：上傳 CSV（多的欄位忽略、品號可含 /、重複以最後一筆為準、缺品名略過），預覽後匯入
  await pa.click('#admin-tab-products');
  await pa.waitForFunction(() => document.getElementById('product-summary').textContent.includes('共 4 筆'));
  const productCsv = '﻿產品代碼,產品分類,類別名稱,品名,規格,售價1\n' +
    'DW-001,DW,示範類別,示範槽鋼 2000（新）,紅丹漆,0.00\n' +
    'FA-T9/10-2,FA,示範類別,\x22示範螺絲 3/8\x22\x22x2\x22\x22\x22,電,0.00\n' +
    'NEW-A,AB,示範類別,示範甲,,0.00\n' +
    'NEW-A,AB,示範類別,示範甲（後面這筆為準）,黑,0.00\n' +
    'NO-NAME,AB,示範類別,,,0.00\n';
  await pa.setInputFiles('#product-file', { name: 'products.csv', mimeType: 'text/csv', buffer: Buffer.from(productCsv, 'utf8') });
  await pa.waitForSelector('#product-preview:not([hidden]) .preview-count');
  const pv = await pa.textContent('#product-preview');
  ok(pv.includes('可匯入 3 筆') && pv.includes('略過 1 筆') && pv.includes('重複的品號 1 筆') && pv.includes('NO-NAME 沒有品名'), 'CSV preview counts: ' + pv.slice(0, 80));
  await pa.check('#product-deactivate');
  if (process.env.SHOT_DIR) await pa.screenshot({ path: process.env.SHOT_DIR + '/admin-products.png', fullPage: true });
  await pa.click('#product-import');
  await pa.waitForSelector('#product-message.success');
  ok((await pa.textContent('#product-message')).includes('新增 2 筆') && (await pa.textContent('#product-message')).includes('停用 3 筆'), 'import result: ' + await pa.textContent('#product-message'));
  const pr = (await pool.query(`select code, name, spec, active from public.products order by code`)).rows;
  const byCode = Object.fromEntries(pr.map(x => [x.code, x]));
  ok(byCode['DW-001'].name === '示範槽鋼 2000（新）' && byCode['DW-001'].active && byCode['FA-T9/10-2'].name === '示範螺絲 3/8"x2"' &&
     byCode['NEW-A'].name === '示範甲（後面這筆為準）' && !byCode['DW-002'].active && !byCode['AB-CD-123456-1'].active, 'products imported, updated and deactivated');
  await pa.waitForFunction(() => document.getElementById('product-summary').textContent.includes('啟用中 3 筆'));
  ok(true, 'summary refreshed after import');
  await pa.context().close();

  // ---------- 響應式（RWD）：從小手機到大螢幕，每個畫面都不能橫向捲動或超出畫面 ----------
  // 用「所有角色＋很長的名字」的帳號，讓頂部列與分頁處在最擠的情況
  const RWD = 'aaaaaaaa-0000-4000-8000-000000000007';
  await pool.query(`insert into auth.users values ('${RWD}');
    insert into public.profiles (id, line_user_id, display_name, active, is_admin, is_issuer, is_dcc)
      values ('${RWD}', 'U${'8'.repeat(32)}', '示範很長名字的系統管理員', true, true, true, true);
    update public.departments set manager_id = '${RWD}' where name = '採購課';`);
  async function openAt(uid, url, width, sel) {
    const phone = width < 768;   // 手機寬度模擬觸控（pointer: coarse）
    const c = await b3.newContext({ viewport: { width, height: phone ? 760 : 900 }, isMobile: phone, hasTouch: phone, deviceScaleFactor: 1, ...RM });
    await c.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
      `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake.id.token-for-testing',getDecodedIDToken:()=>({sub:'U'+'7'.repeat(32)})};` }));
    await c.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
    await c.route(SB + '/**', api);
    await c.addInitScript(AUTO_SHEET);
    global.CURRENT = uid;
    const p = await c.newPage();
    p.on('pageerror', e => ok(false, 'page error ' + e));
    await p.goto(url);
    await p.waitForSelector(sel);
    return p;
  }
  // 回傳版面問題：橫向捲動、超出畫面的元素、觸控裝置上小於 44px 的點擊目標
  const layoutIssues = () => {
    const vw = document.documentElement.clientWidth, out = [];
    const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : '');
    if (Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > vw + 1) out.push('horizontal scroll ' + document.documentElement.scrollWidth + ' > ' + vw);
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('.table-scroll, .tabs, .seg, .tooltip')) continue;   // 這些容器本來就可以在內部左右捲動
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.right > vw + 1 || r.left < -1) out.push('overflow ' + name(el) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
    }
    // 只能左右捲的區塊不能上下捲（iPhone 上手指一拖整排會上下回彈）
    for (const el of document.querySelectorAll('.tabs, .seg, .status-filter, .table-scroll')) {
      if (!el.getClientRects().length) continue;
      if (getComputedStyle(el).overflowY !== 'hidden' || el.scrollHeight > el.clientHeight) out.push('vertical wobble ' + name(el) + ' ' + el.scrollHeight + '>' + el.clientHeight);
    }
    if (matchMedia('(pointer: coarse)').matches) {
      for (const el of document.querySelectorAll('button, a, select, input:not([type=checkbox]), summary, .chip span')) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        if (r.height < 43.5) out.push('tap target ' + name(el) + ' ' + Math.round(r.height) + 'px');
      }
    }
    return out.slice(0, 6);
  };
  const VIEWS = [
    ['new', RWD, PAGE, '#view-new:not([hidden])'],
    ['newtext', RWD, PAGE, '#view-new:not([hidden])'],   // 勾了測試報告、材質證明：報告搜尋、篩選、已選清單
    ['mine', U.app, PAGE + '?tab=mine', '#mine-list .request-item'],
    ['review', RWD, PAGE + '?tab=review', '#view-review:not([hidden]) :is(.request-item, .empty-state)'],
    ['issue', RWD, PAGE + '?tab=issue', '#view-issue:not([hidden]) :is(.request-item, .empty-state)'],
    ['search', RWD, PAGE + '?tab=search', '#view-search:not([hidden]) #search-list .request-item'],
    ['admin', RWD, PAGE + '?tab=admin', '#view-admin:not([hidden]) .user-row'],
    ['dash', RWD, PAGE + 'dashboard.html', '#tiles .tile'],
  ];
  // ===== 測試報告 =====
  {
    // 系統管理員：上傳 PowerShell 匯出的清單（虛構的路徑與檔名）→ 預覽 → 匯入
    const BASE = 'C:\\示範\\架子測試報告';
    const files = [
      '示範施工架48.6\\2025.06.20 48.6圓盤系統施工架(STK500)\\2025.06.20 φ48.6施工架(1.8x1.8m)-中文.pdf',
      '示範施工架48.6\\2025.06.20 48.6圓盤系統施工架(STK500)\\2025.06.20 φ48.6施工架(1.8x1.8m)-英文.pdf',
      '示範施工架48.6\\2025.06.20 48.6圓盤系統施工架(STK500)\\發票章2025.06.20 φ48.6施工架(1.8x1.8m)-中文.pdf',
      '示範施工架48.6\\2018.05.22 48.6圓盤系統施工架(STK500)\\2018.05.22 48.6圓盤系統施工架1.8x1.8m(中文版).pdf',
      '示範施工架48.6\\2025.02.25 48.6圓盤系統施工架(STK500)\\NG 不提供2025.02.25 φ48.6施工架(1.8x1.5m)-中文.pdf',
      '示範施工架48.6\\2010.01.05 48.6圓盤系統施工架\\2010.01.05 很舊的報告.pdf',
      '示範支撐架48 60.2\\2025.09.16 60圓盤系統支撐架(STK540)\\2025.09.16 φ60.2支撐架(1.5x1.8m 主架STK540)-中文.pdf',
    ];
    const csv = '\uFEFF"FullName","Name","LastWriteTime","Length"\r\n' +
      files.map(f => `"${BASE}\\${f}","${f.split('\\').pop()}","2025/6/25 上午 10:00:00","1000"`).join('\r\n') + '\r\n';
    const pm = await openAs(ADM, PAGE + '?tab=admin');
    await pm.click('#admin-tab-products');
    await pm.waitForSelector('#trm-cmd:not(:empty)');
    ok((await pm.textContent('#trm-cmd')).startsWith('Get-ChildItem "') && (await pm.textContent('#trm-cmd')).includes('測試報告清單.csv'), 'test library: admin sees the PowerShell command');
    await pm.setInputFiles('#trm-file', { name: '測試報告清單.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await pm.waitForSelector('#trm-preview .preview-count');
    ok(await pm.inputValue('#trm-base') === BASE, 'test library: report folder detected from the list');
    const pv = await pm.textContent('#trm-preview');
    ok(pv.includes('共 7 個檔案，整理出 3 份報告（最新 2 份、舊版 1 份）') && pv.includes('不提供／材質證明 1 個') && pv.includes('以前 1 個'),
       'test library: preview groups files, marks older version, skips NG and >10 years');
    if (process.env.SHOT_DIR) await pm.locator('#trm-block').screenshot({ path: process.env.SHOT_DIR + '/test-report-import.png' });
    await pm.click('#trm-import');
    await pm.waitForSelector('#trm-message.success');
    ok((await pm.textContent('#trm-message')).includes('新增 3 份'), 'test library: import adds 3 reports');
    const lib = (await pool.query(`select name, test_date::text d, jsonb_array_length(files) n, source from public.test_reports where source_key is not null order by test_date desc, name`)).rows;
    ok(lib.length === 3 && lib[0].name === 'φ60.2 圓盤系統支撐架 1.8×1.5m（STK540）' && lib[1].n === 3 && lib[1].source === '成功大學',
       'test library: names, files (中文、英文、發票章) and lab saved');
    await pm.context().close();

    // 申請人：只勾測試報告 → 搜尋、篩選、選最新版；產品明細隱藏
    const pt = await openAs(U.app, PAGE + '#new');
    await pt.selectOption('#department', { label: '品管課' });
    await pt.check('input[name="data_types"][value="測試報告"]');
    ok(await pt.locator('#test-report-field').isVisible() && await pt.locator('#items-field').isHidden(), 'test report: only 測試報告 shows the search and hides products');
    ok(await pt.locator('#material-field').isHidden(), 'material: description hidden unless 材質證明 is chosen');
    await pt.waitForSelector('.trp-results .trp-result');
    ok(await pt.locator('.trp-results .trp-result').count() <= 6, 'test report: first results listed without inner scrolling');
    await pt.fill('.trp-q', '施工架 1.8x1.8');
    await pt.waitForFunction(() => document.querySelectorAll('.trp-results .trp-result').length === 2);
    const tags = await pt.locator('.trp-results .trp-tag').allTextContents();
    ok(tags.join(',') === '最新,2018 年版', 'test report: same spec shows newest first, older with year (' + tags.join(',') + ')');
    ok(await pt.locator('.trp-results .trp-tag').first().evaluate(e => getComputedStyle(e).borderRadius) === '6px', 'test report tags: 6px corners (not pills)');
    await pt.fill('.trp-q', '');
    await pt.selectOption('.trp-material', 'STK540');
    await pt.waitForFunction(() => document.querySelectorAll('.trp-results .trp-result').length === 1);
    ok((await pt.textContent('.trp-results')).includes('φ60.2 圓盤系統支撐架'), 'test report: filter by 材質');
    await pt.selectOption('.trp-material', '');
    await pt.selectOption('.trp-size', '1.8×1.8');
    await pt.waitForFunction(() => document.querySelectorAll('.trp-results .trp-result').length === 2);
    await pt.selectOption('#purpose', '設計參考');
    await pt.check('input[name="formats"][value="2D PDF"]');
    await pt.click('#submit-btn');
    await pt.waitForFunction(() => document.querySelector('.field-error[data-for="test_reports"]').textContent.includes('請選擇'));
    ok(true, 'test report: must choose a report');
    await pt.locator('.trp-results .trp-result').first().click();
    await pt.waitForSelector('.trp-chips .trp-chip');
    ok((await pt.textContent('.trp-chips')).includes('2025.06.20') && await pt.locator('.trp-results .trp-result[aria-pressed="true"]').count() === 1, 'test report: chosen report listed with its date');
    if (process.env.SHOT_DIR) await pt.locator('#test-report-field').screenshot({ path: process.env.SHOT_DIR + '/test-report-form.png' });
    await pt.click('#submit-btn');
    await pt.waitForSelector('#form-message.success');
    const trReq = (await pool.query(`select r.id, r.doc_no, r.items, (select string_agg(t.name || '@' || t.test_date, ',') from public.request_test_reports t where t.request_id = r.id) rep,
      (select count(*)::int from public.request_items i where i.request_id = r.id) n from public.requests r order by r.created_at desc limit 1`)).rows[0];
    ok(trReq.rep === 'φ48.6 圓盤系統施工架 1.8×1.8m（STK500）@2025-06-20' && trReq.n === 0, 'test report: saved without products (' + trReq.doc_no + ')');
    ok(await pt.locator('.trp-chips .trp-chip').count() === 0, 'test report: selection cleared after submit');

    // 只申請材質證明：說明需求即可，不用填產品
    await pt.check('input[name="data_types"][value="材質證明"]');
    ok(await pt.locator('#material-field').isVisible() && await pt.locator('#items-field').isHidden(), 'material: only 材質證明 hides products and asks for a description');
    await pt.selectOption('#purpose', '設計參考');
    await pt.check('input[name="formats"][value="2D PDF"]');
    await pt.click('#submit-btn');
    await pt.waitForFunction(() => document.querySelector('.field-error[data-for="material_note"]').textContent.includes('平面調整座'));
    ok(true, 'material: description required (shows an example)');
    await pt.fill('#material_note', '平面調整座材質證明');
    if (process.env.SHOT_DIR) await pt.locator('#material-field').screenshot({ path: process.env.SHOT_DIR + '/material-form.png' });
    await pt.click('#submit-btn');
    await pt.waitForSelector('#form-message.success');
    const mReq = (await pool.query(`select doc_no, items, material_note from public.requests order by created_at desc limit 1`)).rows[0];
    ok(mReq.material_note === '平面調整座材質證明' && mReq.items === '材質證明/平面調整座材質證明', 'material: saved without products (' + mReq.doc_no + ')');
    await pt.goto(PAGE + '#mine');
    const myM = pt.locator('#mine-list .request-item', { hasText: mReq.doc_no });
    await myM.waitFor();
    ok((await myM.locator('.item-summary').textContent()).includes('材質證明：平面調整座材質證明'), 'material: card summary shows the description');
    await myM.locator('.item-head').click();
    await myM.locator('.material-block').waitFor();
    ok((await myM.locator('.material-block').textContent()).includes('平面調整座材質證明') && await myM.locator('.items-full').count() === 0, 'material: detail shows 材質證明需求');
    // 我的申請：測試報告的摘要與明細；申請人看不到檔案位置
    const myTr = pt.locator('#mine-list .request-item', { hasText: trReq.doc_no });
    ok((await myTr.locator('.item-summary').textContent()).includes('測試報告：成功大學 φ48.6 圓盤系統施工架 1.8×1.8m（STK500）'), 'test report: card summary names the report');
    await myTr.locator('.item-head').click();
    await myTr.locator('.tr-block').waitFor();
    ok((await myTr.locator('.tr-block').textContent()).includes('2025.06.20') && await myTr.locator('.tr-path').count() === 0,
       'test report: applicant sees the report and date but not file locations');
    await pt.context().close();

    // 文管：卡片顯示要哪份報告（名稱與試驗日期），不顯示本機檔案位置
    await pool.query(`update public.requests set status = '待文管發放', stage1_result = '已核准', stage2_result = '已核准', stage1_at = now(), stage2_at = now() where id = $1`, [trReq.id]);
    const pd = await openAs(DCC, PAGE + '?tab=issue');
    const dTr = pd.locator('#issue-list .request-item', { hasText: trReq.doc_no });
    await dTr.waitFor();
    ok((await dTr.locator('.item-summary').textContent()).includes('φ48.6 圓盤系統施工架 1.8×1.8m（STK500）'), 'test report: dcc card names the report');
    await dTr.locator('.detail-toggle').click();
    await dTr.locator('.tr-block').waitFor();
    ok((await dTr.locator('.tr-block').textContent()).includes('2025.06.20') && !(await dTr.textContent()).includes('C:\\') &&
       await dTr.locator('.tr-path, .copy-btn').count() === 0, 'test report: dcc sees report and date, no local file locations');
    if (process.env.SHOT_DIR) await dTr.screenshot({ path: process.env.SHOT_DIR + '/test-report-dcc.png' });
    // 查詢頁：材質證明、測試報告的單和「我的申請」顯示一致，也搜得到需求文字
    await pd.goto(PAGE + '?tab=search');
    await pd.waitForSelector('#search-list .request-item');
    await pd.fill('#search-q', '平面調整座');
    await pd.waitForFunction(doc => [...document.querySelectorAll('#search-list .request-item')].some(li => li.dataset.doc === doc), mReq.doc_no);
    ok((await pd.locator(`#search-list .request-item[data-doc="${mReq.doc_no}"] .item-summary`).textContent()).includes('材質證明：平面調整座材質證明'),
       'search page: finds the material request by its description and shows it');
    await pd.fill('#search-q', trReq.doc_no);
    await pd.waitForFunction(() => document.querySelectorAll('#search-list .request-item').length === 1 && document.querySelector('#search-list .item-summary').textContent.includes('測試報告：'));
    ok(true, 'search page: test report request shows the report name');
    await pool.query(`update public.requests set status = '已撤回' where id = $1`, [trReq.id]);
    await pd.context().close();

    // 系統管理員：清單裡也能手動新增、停用
    const pm2 = await openAs(ADM, PAGE + '?tab=admin');
    await pm2.click('#admin-tab-products');
    await pm2.waitForSelector('#trm-list .trm-row');
    ok(await pm2.locator('#trm-list .trm-row').count() === 5 && (await pm2.textContent('#trm-list')).includes('3 個檔案'), 'test report: admin list shows imported and manual reports');
    await pm2.click('#trm-add');
    await pm2.fill('.trm-editing .trm-category', '支撐架');
    await pm2.fill('.trm-editing .trm-name', '示範委外支撐架');
    await pm2.fill('.trm-editing .trm-source', '示範實驗室');
    await pm2.fill('.trm-editing .trm-path', '\\\\nas\\示範');
    await pm2.click('.trm-editing .trm-save');
    await pm2.waitForFunction(() => !document.querySelector('#trm-list .trm-editing') && document.querySelectorAll('#trm-list .trm-row').length === 6);
    ok((await pool.query(`select count(*)::int n from public.test_reports where name = '示範委外支撐架' and active`)).rows[0].n === 1, 'test report: admin adds a report by hand');
    const newRow = pm2.locator('#trm-list .trm-row', { hasText: '示範委外支撐架' });
    await newRow.locator('.trm-edit').click();
    await pm2.locator('.trm-editing .trm-active .switch').uncheck();
    await pm2.click('.trm-editing .trm-save');
    await pm2.waitForSelector('#trm-list .trm-row.is-off');
    ok((await pool.query(`select active from public.test_reports where name = '示範委外支撐架'`)).rows[0].active === false, 'test report: admin deactivates a report');
    await pm2.context().close();
  }

  for (const w of [320, 375, 414, 768, 1024, 1280, 1440]) {
    for (const [view, uid, url, sel] of VIEWS) {
      const p = await openAt(uid, url, w, sel);
      if (view === 'mine') { await p.click('#mine-list .item-head'); await p.waitForSelector('#mine-list .timeline'); }
      if (view === 'review' && await p.locator('#review-list .reject').count()) await p.click('#review-list .reject');
      if (view === 'dash') await p.click('#filters [data-preset="custom"]');
      if (view === 'newtext') {
        await p.check('input[name="data_types"][value="測試報告"]');
        await p.check('input[name="data_types"][value="材質證明"]');
        await p.waitForSelector('.trp-results .trp-result');
        await p.locator('.trp-results .trp-result').first().click();
        await p.waitForSelector('.trp-chips .trp-chip');
      }   // 顯示「套用」鍵，篩選列最寬的情況
      const issues = await p.evaluate(layoutIssues);
      ok(!issues.length, `rwd ${w}px ${view}` + (issues.length ? '：' + issues.join('；') : ''));
      if (view === 'new' && w >= 360) {   // 需要日期的快速選排成一列
        ok(await p.evaluate(() => new Set([...document.querySelectorAll('#need-date-chips button')].map(x => Math.round(x.getBoundingClientRect().top))).size === 1),
           `rwd ${w}px: need-date chips fit on one row`);
      }
      if (view === 'search') {   // 搜尋框的提示字在每種寬度都看得完
        ok(await p.evaluate(() => { const i = document.getElementById('search-q'), cs = getComputedStyle(i);
          const c = document.createElement('canvas').getContext('2d'); c.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          return c.measureText(i.placeholder).width <= i.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); }),
           `rwd ${w}px: search placeholder fits`);
      }
      if (view === 'new') {   // 頂部列、分頁高度：手機 52／44，電腦 60／48；申請資料別手機兩欄、寬螢幕一列四個
        const m = await p.evaluate(() => [document.querySelector('.app-bar').offsetHeight, document.querySelector('#tabs a').offsetHeight,
          new Set([...document.querySelectorAll('#data_types .chip')].map(x => Math.round(x.getBoundingClientRect().top))).size,
          new Set([...document.querySelectorAll('#data_types .chip')].map(x => Math.round(x.getBoundingClientRect().width))).size]);
        ok((w < 640 ? m[0] === 52 : m[0] >= 60 && m[0] <= 61) && m[1] === (w < 640 ? 44 : 48) && m[2] === (w < 640 ? 2 : 1) && m[3] === 1,
           `rwd ${w}px: app bar ${m[0]}px, tabs ${m[1]}px, data types in ${m[2]} equal-width row(s)`);
      }
      if (view === 'dash' && w <= 480) {   // 手機：期間按鈕 3×2
        ok(await p.evaluate(() => { const b = [...document.querySelectorAll('#filters .seg-period button')];
             return new Set(b.map(x => Math.round(x.getBoundingClientRect().top))).size === 2 && new Set(b.map(x => Math.round(x.getBoundingClientRect().left))).size === 3; }),
           `rwd ${w}px: period presets in a 3×2 grid`);
      }
      if (view === 'dash') {   // 「申請頁」：>420 完整、361～420 縮成「申請」、≤360 只留圖示；使用者固定最右
        const t = await p.evaluate(() => { const a = document.querySelector('.app-bar-right .pill-link'), x = a.querySelector('.pill-x'), tx = a.querySelector('.pill-text');
          return [x.getBoundingClientRect().width > 1, tx.getBoundingClientRect().width > 1, a.textContent.trim()]; });
        ok(t[2] === '申請頁' && (w > 420 ? t[0] && t[1] : w > 360 ? !t[0] && t[1] : !t[1]), `rwd ${w}px: page link label ` + (w > 420 ? '申請頁' : w > 360 ? '申請' : 'icon only'));
      }
      if (view === 'mine') {   // 卡片內距：手機 16px、720px 以上 24px（DESIGN.md 間距刻度）
        const pl = await p.locator('#mine-list .item-head').first().evaluate(e => parseFloat(getComputedStyle(e).paddingLeft));
        ok(pl === (w >= 720 ? 24 : 16), `rwd ${w}px: card padding ${pl}px`);
      }
      if (process.env.SHOT_DIR) await p.screenshot({ path: `${process.env.SHOT_DIR}/rwd-${view}-${w}.png`, fullPage: true });
      await p.context().close();
    }
  }
  // ===== 手機主畫面 App（PWA） =====
  const man = JSON.parse(fs.readFileSync(ROOT + '/manifest.webmanifest', 'utf8'));
  const pngSize = f => { const b = fs.readFileSync(ROOT + '/' + f); return b.readUInt32BE(16) + 'x' + b.readUInt32BE(20); };
  ok(man.display === 'standalone' && man.start_url === './' && man.scope === './' && man.short_name === '圖面申請', 'manifest: standalone app scoped to the site');
  ok(man.icons.every(i => fs.existsSync(ROOT + '/' + i.src) && pngSize(i.src) === i.sizes) && man.icons.some(i => i.purpose === 'maskable'),
    'manifest: icons exist with declared sizes (incl. maskable)');
  ok(pngSize('icons/apple-touch-icon.png') === '180x180', 'apple touch icon 180x180');
  const swSrc = fs.readFileSync(ROOT + '/sw.js', 'utf8'), idx = fs.readFileSync(ROOT + '/index.html', 'utf8');
  const pageV = (idx.match(/\?v=(\d+)/) || [])[1];
  ok(swSrc.includes('var VERSION = "' + pageV + '"'), 'service worker version matches page ?v= (' + pageV + ')');
  // 外部套件鎖定版本並有完整性檢查（被竄改就不會執行）
  const sriWant = 'sha384-' + require('crypto').createHash('sha384').update(UMD).digest('base64');
  const umdVer = require(require.resolve('@supabase/supabase-js/package.json')).version;
  ok(['index.html', 'dashboard.html'].every(f => { const h = fs.readFileSync(ROOT + '/' + f, 'utf8');
    return h.includes('@supabase/supabase-js@' + umdVer + '/dist/umd/supabase.js" integrity="' + sriWant + '" crossorigin="anonymous"'); }),
    'supabase-js pinned to ' + umdVer + ' with matching integrity on both pages');
  ok(['index.html', 'dashboard.html'].every(f => /rel="manifest"/.test(fs.readFileSync(ROOT + '/' + f, 'utf8'))), 'both pages link the manifest');

  // 在 LINE 裡：加到主畫面引導（取得登入碼、用 Safari 打開）
  const LINE_UA = devices['iPhone 13'].userAgent + ' Line/14.19.0';
  async function pwaContext(extra, liffBody) {
    const c = await b3.newContext({ ...devices['iPhone 13'], ...RM, ...extra });
    await c.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: PAGE.replace(/\/$/, '') });
    await c.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body: liffBody }));
    await c.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
    await c.route(SB + '/**', api);
    await c.addInitScript(AUTO_SHEET);
    return c;
  }
  const LIFF_IN = `window.__opened=[];window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},openWindow:(o)=>window.__opened.push(o),getIDToken:()=>'fake.id.token-for-testing',getDecodedIDToken:()=>({sub:'U'+'8'.repeat(32)})};`;
  {
    const c = await pwaContext({ userAgent: LINE_UA }, LIFF_IN);
    global.CURRENT = U.app;
    const pg = await c.newPage();
    pg.on('pageerror', e => ok(false, 'page error ' + e));
    await pg.goto(PAGE);
    await pg.waitForSelector('#tabs:not([hidden])');
    ok(await pg.locator('#install-open').isVisible(), 'pwa: 加到手機主畫面 link shown in LINE');
    await pg.click('#install-open');
    await pg.waitForSelector('.install-sheet');
    const steps = await pg.locator('.install-steps > li').allTextContents();
    ok(steps.length === 4 && steps[1].includes('用 Safari 打開') && steps[2].includes('加入主畫面'), 'pwa: LINE sheet shows code → Safari → add → enter code');
    await pg.click('.install-code-btn');
    await pg.waitForSelector('.install-code-value');
    const shown = (await pg.textContent('.install-code-value')).trim();
    ok(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/.test(shown) && (await pg.textContent('.install-code-note')).includes('10 分鐘'), 'pwa: login code shown as XXXX-XXXX with expiry (' + shown + ')');
    await pg.click('.install-code-row .copy-btn');
    await pg.waitForSelector('.install-code-row .copy-btn.is-copied');
    ok(await pg.evaluate(() => navigator.clipboard.readText()) === shown, 'pwa: login code copy button');
    await pg.click('.install-open-ext');
    const opened = await pg.evaluate(() => window.__opened);
    ok(opened.length === 1 && opened[0].external === true && opened[0].url === PAGE + '?install=1', 'pwa: opens this page in the external browser (install landing)');
    if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/pwa-install-line.png' });
    await pg.click('.install-actions button');
    ok(await pg.locator('.install-sheet').count() === 0, 'pwa: install sheet closes');
    global.PWA_CODE = shown;
    await c.close();
  }

  // 用瀏覽器打開（?install=1）：不跳 LINE 登入，顯示加入主畫面說明；Android Chrome 有安裝按鈕
  const LIFF_OUT0 = `window.__lineLogin=0;window.liff={init:async()=>{window.__inited=1},isLoggedIn:()=>false,login:()=>{window.__lineLogin++},logout:()=>{},getIDToken:()=>null,getDecodedIDToken:()=>null};`;
  {
    const c = await pwaContext({}, LIFF_OUT0);
    const pg = await c.newPage();
    pg.on('pageerror', e => ok(false, 'page error ' + e));
    await pg.goto(PAGE + '?install=1');
    await pg.waitForSelector('.install-landing');
    ok(await pg.evaluate(() => window.__lineLogin) === 0, 'install landing (iPhone): no LINE login redirect');
    ok((await pg.textContent('.install-landing-step')).includes('加入主畫面') && await pg.locator('.install-now').isHidden(), 'install landing (iPhone): Safari steps, no install button');
    if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/pwa-landing-iphone.png' });
    await pg.click('.install-landing-skip');
    await pg.waitForFunction(() => window.__lineLogin === 1);
    ok(!pg.url().includes('install='), 'install landing: 直接在瀏覽器使用 goes to normal login');
    await c.close();

    const c2 = await pwaContext({ ...devices['Pixel 7'] }, LIFF_OUT0);
    const pg2 = await c2.newPage();
    pg2.on('pageerror', e => ok(false, 'page error ' + e));
    await pg2.goto(PAGE + '?install=1');
    await pg2.waitForSelector('.install-landing');
    ok((await pg2.textContent('.install-landing-step')).includes('Chrome'), 'install landing (Android): Chrome menu steps before install prompt');
    await pg2.evaluate(() => {
      const e = new Event('beforeinstallprompt', { cancelable: true });
      window.__prompted = 0;
      e.prompt = () => { window.__prompted++; return Promise.resolve(); };
      e.userChoice = Promise.resolve({ outcome: 'accepted' });
      window.dispatchEvent(e);
    });
    ok(await pg2.locator('.install-now').isVisible() && await pg2.locator('.install-landing-step').isHidden(), 'install landing (Android): 安裝 button when Chrome allows install');
    if (process.env.SHOT_DIR) await pg2.screenshot({ path: process.env.SHOT_DIR + '/pwa-landing-android.png' });
    await pg2.click('.install-now');
    ok(await pg2.evaluate(() => window.__prompted) === 1, 'install landing (Android): button opens the install prompt');
    await pg2.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
    ok(await pg2.locator('.install-landing-done').isVisible(), 'install landing (Android): shows done message after install');
    ok(await pg2.evaluate(() => window.__lineLogin) === 0, 'install landing (Android): no LINE login redirect');
    await c2.close();

    // Samsung 網際網路：說明改成它的選單
    const c3 = await pwaContext({ ...devices['Galaxy S9+'], userAgent: devices['Galaxy S9+'].userAgent.replace('Chrome/', 'SamsungBrowser/25.0 Chrome/') }, LIFF_OUT0);
    const pg3 = await c3.newPage();
    await pg3.goto(PAGE + '?install=1');
    await pg3.waitForSelector('.install-landing');
    ok((await pg3.textContent('.install-landing-step')).includes('新增頁面至'), 'install landing (Samsung Internet): Samsung menu steps');
    await c3.close();
  }

  // 主畫面 App（獨立視窗）：還沒登入 → 登入畫面；輸入登入碼後登入，重開不用再登入
  const STANDALONE = `Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true });`;
  const LIFF_OUT = `window.__lineLogin=0;window.liff={init:async()=>{},isLoggedIn:()=>false,login:()=>{window.__lineLogin++},logout:()=>{},getIDToken:()=>null,getDecodedIDToken:()=>null};`;
  {
    const c = await pwaContext({}, LIFF_OUT);
    await c.addInitScript(STANDALONE);
    await c.addInitScript(BADGE);
    global.CURRENT = U.mgr;   // 若誤走 LINE 登入，會登入成別人
    const before = global.LINE_LOGINS || 0;
    const pg = await c.newPage();
    pg.on('pageerror', e => ok(false, 'page error ' + e));
    await pg.goto(PAGE);
    await pg.waitForSelector('.app-login');
    ok(await pg.locator('#install-open').isHidden(), 'pwa app: no install link inside the installed app');
    if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/pwa-login.png' });
    ok(!(await pg.evaluate(() => document.activeElement && document.activeElement.classList.contains('app-login-code'))) && await pg.locator('.app-login-submit').isDisabled(),
       'pwa app: code box is not auto-focused; 登入 disabled while empty');
    await pg.fill('.app-login-code', 'abc');
    ok(await pg.locator('.app-login-submit').isDisabled() && await pg.locator('.app-login-error').isHidden(), 'pwa app: short code cannot be sent');
    await pg.fill('.app-login-code', 'abcd-efg h');
    ok(await pg.inputValue('.app-login-code') === 'ABCD-EFGH' && await pg.locator('.app-login-submit').isEnabled(), 'pwa app: 8 characters (any case, dash or space) enables 登入');
    await pg.fill('.app-login-code', 'ZZZZ-ZZZZ');
    await pg.click('.app-login-submit');
    await pg.waitForFunction(() => document.querySelector('.app-login-error').textContent.includes('已過期'));
    ok(true, 'pwa app: wrong code shows error');
    ok(await pg.evaluate(() => { const b = document.querySelector('.app-login-line'), i = b.querySelector('svg.line-icon'), t = b.querySelector('span');
         const bi = i.getBoundingClientRect(), bt = t.getBoundingClientRect(), cs = getComputedStyle(b);
         return b.classList.contains('primary') && t.textContent === '用 LINE 登入' && bi.width === 18 && Math.round(bt.left - bi.right) === 8 &&
           getComputedStyle(i).color === cs.color && i.getAttribute('aria-hidden') === 'true'; }),
       'pwa app: 用 LINE 登入 stays blue with an 18px white LINE mark on the left');
    await pg.click('.app-login-line');
    ok(await pg.evaluate(() => window.__lineLogin) === 1, 'pwa app: 用 LINE 登入 starts LINE login');
    await pg.fill('.app-login-code', global.PWA_CODE.toLowerCase().replace('-', ''));
    ok(await pg.inputValue('.app-login-code') === global.PWA_CODE, 'pwa app: code input auto-formats to XXXX-XXXX');
    await pg.click('.app-login-submit');
    await pg.waitForSelector('#tabs:not([hidden])');
    ok(await pg.textContent('#who') === '示範申請人' && await pg.locator('.app-login').count() === 0, 'pwa app: login code signs in as the code owner');
    // iPhone 主畫面 App：詢問是否讓圖示顯示待辦數字（只問一次）
    await pg.waitForSelector('.badge-offer');
    if (process.env.SHOT_DIR) await pg.screenshot({ path: process.env.SHOT_DIR + '/badge-offer.png' });
    await pg.click('.badge-offer button.primary');
    await pg.waitForSelector('.badge-offer', { state: 'detached' });
    ok(await pg.evaluate(() => window.__permAsked) === 1, 'pwa app (iPhone): 開啟 asks for notification permission for the badge');
    ok((global.LINE_LOGINS || 0) === before, 'pwa app: LINE token exchange not used');
    const n = global.CODE_LOGINS;
    await pg.reload();
    await pg.waitForSelector('#tabs:not([hidden])');
    ok(await pg.textContent('#who') === '示範申請人' && global.CODE_LOGINS === n && await pg.locator('.app-login').count() === 0, 'pwa app: reopening stays signed in');
    ok(await pg.locator('.badge-offer').count() === 0, 'pwa app (iPhone): the badge question is not asked again');
    // 同一個碼不能再用
    const c2 = await pwaContext({}, LIFF_OUT);
    await c2.addInitScript(STANDALONE);
    const pg2 = await c2.newPage();
    await pg2.goto(PAGE);
    await pg2.fill('.app-login-code', global.PWA_CODE);
    await pg2.click('.app-login-submit');
    await pg2.waitForFunction(() => document.querySelector('.app-login-error').textContent.includes('已使用'));
    ok(true, 'pwa app: used code cannot sign in again');
    await c2.close();

    // service worker：註冊成功；沒有網路時打開顯示離線頁
    const swOk = await pg.evaluate(async () => { const r = await navigator.serviceWorker.ready; return !!r.active; });
    ok(swOk, 'pwa: service worker registered');
    await pg.reload();
    await pg.waitForFunction(() => navigator.serviceWorker.controller !== null);
    await c.setOffline(true);
    await pg.goto(PAGE).catch(() => {});
    ok(((await pg.textContent('body').catch(() => '')) || '').includes('目前沒有網路連線'), 'pwa: offline page when there is no network');
    await c.setOffline(false);
    await c.close();
  }

  await b3.close();
  await pool.end(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
