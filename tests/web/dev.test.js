// 新產品開發（dev.js）網頁端對端測試：網頁 →（Supabase API 請求轉成 SQL）→ 本機 PostgreSQL
// - 資料庫函式、權限、Storage 的上傳／讀取政策都是真的（storage.objects 用 tests/supabase_stub.sql 模擬）；
//   檔案內容存在記憶體。LINE（LIFF）與登入後端用假資料代替。
// - 執行：tests/run_web_tests.sh（接在 e2e.test.js 後面，共用同一個暫時資料庫）
// - 人名、客戶都是虛構的示範資料。
const { chromium, devices } = require('playwright');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { Pool } = require('pg');
const ROOT = path.resolve(__dirname, '..', '..');
const UMD = fs.readFileSync(require.resolve('@supabase/supabase-js/dist/umd/supabase.js'));
const SB = require(ROOT + '/tests/web/config-url.js');
const PORT = 8791;
const PAGE = `http://localhost:${PORT}/`;
const pool = new Pool({ host: process.env.PGHOST || 'localhost', port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER || 'postgres', database: process.argv[2], max: 4 });
const SHOT = process.env.SHOT_DIR;
// 截圖用：SHOT_SCHEME=dark 時用深色模式開頁面（只影響外觀）
const SCHEME = process.env.SHOT_SCHEME === 'dark' ? 'dark' : 'light';

const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(new URL(req.url, PAGE).pathname).replace(/\/$/, '/index.html'));
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT);

let passed = 0, failed = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + 'dev web: ' + m); if (c) passed++; else { failed++; process.exitCode = 1; } };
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

// 任何 public 函式：依資料庫裡的參數名稱與型別，把 JSON 參數轉成具名參數
const sigCache = {};
async function rpcSql(name) {
  if (sigCache[name]) return sigCache[name];
  const r = await pool.query(`select p.proargnames as names, array(select format_type(t, null) from unnest(p.proargtypes) t) as types
    from pg_proc p where p.proname = $1 and p.pronamespace = 'public'::regnamespace`, [name]);
  if (!r.rows.length) return null;
  const { names, types } = r.rows[0];
  const args = (names || []).slice(0, types.length).map((n, i) =>
    types[i] === 'jsonb' ? `${n} => $1::jsonb->'${n}'` : `${n} => ($1::jsonb->>'${n}')::${types[i]}`);
  // 沒給的參數不要傳（讓預設值生效）
  sigCache[name] = { names: (names || []).slice(0, types.length), args };
  return sigCache[name];
}

// Storage 模擬：上傳要通過 storage.objects 的 RLS（真的政策），內容存在記憶體
const files = new Map();
function multipartFile(buf, ctype) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/.exec(ctype || '');
  if (!m) return buf;
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  let start = 0;
  while (true) {
    const i = buf.indexOf(boundary, start); if (i < 0) break;
    const j = buf.indexOf(boundary, i + boundary.length); if (j < 0) break;
    const part = buf.slice(i + boundary.length + 2, j - 2);
    const sep = part.indexOf('\r\n\r\n');
    const head = part.slice(0, sep).toString();
    if (/filename=|name=""/.test(head) || /content-type:\s*(application\/pdf|image\/)/i.test(head)) return part.slice(sep + 4);
    start = j;
  }
  return buf;
}

let notifyCalls = 0;
const H = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*', 'content-type': 'application/json' };
async function api(route) {
  const q = route.request(); const u = new URL(q.url());
  if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: H });
  const reply = (body, status = 200) => route.fulfill({ status, headers: H, body: JSON.stringify(body) });
  const uid = subOf(q.headers()['authorization']);
  try {
    if (u.pathname === '/functions/v1/line-notify') { notifyCalls++; return reply({ sent: 0, failed: 0 }); }
    if (u.pathname === '/functions/v1/line-login') return reply({ access_token: jwtFor(global.CURRENT), refresh_token: 'r', expires_at: 9999999999 });
    if (u.pathname === '/auth/v1/user') return reply({ id: uid, aud: 'authenticated', role: 'authenticated' });
    if (u.pathname.startsWith('/auth/v1/logout')) return route.fulfill({ status: 204, headers: H });
    // Storage
    const so = u.pathname.match(/^\/storage\/v1\/object\/(?:authenticated\/)?dev-files\/(.+)$/);
    if (so && q.method() === 'POST') {
      const name = decodeURIComponent(so[1]);
      try {
        await asUser(uid, "insert into storage.objects (bucket_id, name) values ('dev-files', $1)", [name]);
      } catch (e) { return reply({ statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy: ' + e.message }, 400); }
      files.set(name, { buf: multipartFile(q.postDataBuffer(), q.headers()['content-type']), type: name.endsWith('.pdf') ? 'application/pdf' : 'image/png' });
      return reply({ Key: 'dev-files/' + name, Id: name });
    }
    if (so && q.method() === 'GET') {
      const name = decodeURIComponent(so[1]);
      const rows = await asUser(uid, "select name from storage.objects where bucket_id = 'dev-files' and name = $1", [name]);
      if (!rows.length || !files.has(name)) return reply({ statusCode: '404', error: 'not_found', message: 'Object not found' }, 400);
      const f = files.get(name);
      return route.fulfill({ status: 200, headers: { ...H, 'content-type': f.type }, body: f.buf });
    }
    if (u.pathname === '/rest/v1/profiles' && q.method() === 'PATCH') {
      const body = JSON.parse(q.postData()); const keys = Object.keys(body).filter(k => /^(active|is_admin|is_issuer|is_dcc|is_dev|is_dev_approver|is_chairman)$/.test(k));
      return reply(await asUser(uid, 'update public.profiles set ' + keys.map((k, i) => k + ' = $' + (i + 1)).join(', ') + ' where id = $' + (keys.length + 1) + ' returning id',
        [...keys.map(k => body[k]), u.searchParams.get('id').slice(3)]));
    }
    if (u.pathname === '/rest/v1/profiles') {
      const id = (u.searchParams.get('id') || '').slice(3);
      const rows = await asUser(uid, `select id, display_name, is_admin, is_issuer, is_dcc, is_dev, is_dev_approver, is_chairman, active, away_until, created_at
        from public.profiles` + (id ? ' where id = $1' : ''), id ? [id] : []);
      return (q.headers()['accept'] || '').includes('object') ? reply(rows[0]) : reply(rows);
    }
    if (u.pathname === '/rest/v1/departments') return reply(await asUser(uid, 'select id, name, manager_id, sort_order, active from public.departments where active order by sort_order, id'));
    if (u.pathname.startsWith('/rest/v1/') && !u.pathname.startsWith('/rest/v1/rpc/')) return reply([]);   // 申請頁其他清單：這個測試不需要
    const m = u.pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/);
    if (m && global.FAIL_ONCE === m[1]) { global.FAIL_ONCE = null; return reply({ code: 'XX000', message: 'internal error: connection reset' }, 500); }   // 模擬一次伺服器錯誤
    if (m) {
      const s = await rpcSql(m[1]);
      if (!s) return reply(null);
      const body = JSON.parse(q.postData() || '{}');
      const args = s.names.map((n, i) => (n in body ? s.args[i] : null)).filter(Boolean);
      const rows = await asUser(uid, `select public.${m[1]}(${args.join(', ')}) as v`, args.length ? [JSON.stringify(body)] : []);
      return reply(rows[0].v);
    }
    return reply({ message: 'unexpected ' + u.pathname }, 500);
  } catch (e) { return reply({ code: e.code, message: e.message }, 400); }
}

(async () => {
  const U = { dev: 'dddddddd-0000-4000-8000-000000000001', sales: 'dddddddd-0000-4000-8000-000000000002',
    sup: 'dddddddd-0000-4000-8000-000000000003', other: 'dddddddd-0000-4000-8000-000000000004', dcc: 'dddddddd-0000-4000-8000-000000000005' };
  const lid = () => 'U' + require('crypto').randomBytes(16).toString('hex');   // 和 e2e.test.js 共用資料庫，LINE ID 不能重複
  await pool.query(`insert into auth.users values ('${U.dev}'),('${U.sales}'),('${U.sup}'),('${U.other}'),('${U.dcc}');
    insert into public.profiles (id, line_user_id, display_name, active, is_dev, is_dev_approver, is_dcc) values
      ('${U.dev}', '${lid('a')}', '開發示範甲', true, true, false, false),
      ('${U.sales}', '${lid('b')}', '業務示範乙', true, false, false, false),
      ('${U.sup}', '${lid('c')}', '業一經理示範', true, false, true, false),
      ('${U.other}', '${lid('d')}', '一般同仁示範', true, false, false, false),
      ('${U.dcc}', '${lid('e')}', '文管示範丙', true, false, false, true);`);

  const b = await chromium.launch();
  // 示範圖面：把原型的示範 SVG 截成 PNG 當作「上傳的圖面」
  const drawingPng = path.join(require('os').tmpdir(), 'dev-web-drawing.png');
  {
    const pg = await b.newPage({ viewport: { width: 1600, height: 1000 } });
    await pg.goto('file://' + ROOT + '/prototype/dev-confirm/sample-drawing.svg');
    await pg.screenshot({ path: drawingPng });
    await pg.close();
  }
  // 示範 PDF 圖面：右下角有圖框（圖名、圖號），用來測「自動帶入圖名」
  const titlePdf = path.join(require('os').tmpdir(), 'dev-web-title.pdf');
  {
    const pg = await b.newPage();
    await pg.setContent(`<html><body style="margin:0;font-family:'Noto Sans TC','WenQuanYi Zen Hei',sans-serif">
      <svg width="1000" height="560" style="display:block"><rect x="20" y="20" width="960" height="520" fill="none" stroke="#000"/>
      <circle cx="300" cy="250" r="120" fill="none" stroke="#000"/></svg>
      <table style="position:absolute;right:30px;bottom:30px;border-collapse:collapse;font-size:14px" border="1">
      <tr><td style="padding:4px 8px">圖名</td><td style="padding:4px 8px">示範插銷座 B 型</td></tr>
      <tr><td style="padding:4px 8px">圖號</td><td style="padding:4px 8px">DEMO-B-01</td></tr>
      <tr><td style="padding:4px 8px">比例</td><td style="padding:4px 8px">1:5</td></tr></table>
      <table style="position:absolute;left:40px;bottom:30px;border-collapse:collapse;font-size:14px;text-align:center" border="1">
      <tr><td style="width:70px;height:24px">業務</td><td style="width:70px">設計</td><td style="width:70px">主管</td></tr>
      <tr><td style="height:56px"></td><td></td><td></td></tr></table></body></html>`);
    await pg.pdf({ path: titlePdf, width: '1060px', height: '620px', printBackground: true });
    await pg.close();
  }
  async function login(who, extra = '', init = null) {
    global.CURRENT = U[who];
    const ctx = await b.newContext({ ...devices['iPhone 13'], acceptDownloads: true, reducedMotion: 'reduce', colorScheme: SCHEME });
    await ctx.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
      `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake.id.token-for-testing',getDecodedIDToken:()=>({sub:'U'+'9'.repeat(32)})};` }));
    await ctx.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
    await ctx.route(SB + '/**', api);
    // 測試用：Playwright 讀不到含檔案的 multipart 內容，所以上傳前在頁面裡把檔案取出來直接送（只在測試）
    await ctx.addInitScript(() => {
      const orig = window.fetch;
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (init && init.body instanceof FormData && url.includes('/storage/v1/object/')) {
          let file = null; init.body.forEach(v => { if (v instanceof Blob) file = v; });
          if (file) {
            const headers = new Headers(init.headers || {}); headers.delete('content-type'); headers.set('content-type', file.type || 'application/octet-stream');
            return orig(input, { ...init, headers, body: await file.arrayBuffer() });
          }
        }
        return orig(input, init);
      };
    });
    if (init) await ctx.addInitScript(init);
    const p = await ctx.newPage();
    p.on('pageerror', e => ok(false, 'page error ' + e));
    if (process.env.DEV_DEBUG) p.on('console', m => console.log('  [console]', m.type(), m.text()));
    await p.goto(PAGE + extra);
    if (!extra.startsWith('dashboard')) await p.waitForSelector('#tabs:not([hidden])');
    return p;
  }
  async function sign(p) {
    await p.waitForSelector('.sig-ov canvas');
    await p.waitForTimeout(150);
    const bb = await p.locator('.sig-ov canvas').boundingBox();
    const y = bb.y + bb.height * 0.55;
    await p.mouse.move(bb.x + bb.width * 0.2, y); await p.mouse.down();
    for (let i = 0; i <= 20; i++) await p.mouse.move(bb.x + bb.width * (0.2 + i * 0.03), y - Math.sin(i / 2) * 30, { steps: 2 });
    await p.mouse.up();
    await p.click('.sig-ov [data-ok]');
    await p.waitForSelector('.sig-ov', { state: 'detached' });
  }
  const status = async no => (await pool.query('select status from public.dev_cases where case_no = $1', [no])).rows[0]?.status;
  const waitStatus = async (no, want) => { for (let i = 0; i < 50; i++) { if (await status(no) === want) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
  const errs = p => p.$$eval('#view-dev .field-error', els => els.filter(e => e.textContent.trim()).length);

  // ---------- 一般同仁：每個人都可以申請開發 ----------
  {
    const p = await login('other');
    ok(await p.locator('#tabs a[data-tab="dev"]').isVisible(), 'every active colleague sees 新產品開發');
    await p.click('#tabs a[data-tab="dev"]'); await p.waitForSelector('#view-dev .empty-state');
    const subs = (await p.locator('.dev-subtabs a').allInnerTexts()).join('|');
    ok(subs.includes('申請開發') && !subs.includes('建立開發案'), 'colleague gets 申請開發, not 建立開發案');
    await p.context().close();
  }

  // ---------- 開發部建案 ----------
  const pd = await login('dev');
  ok(await p_visible(pd, '#tabs a[data-tab="dev"]'), 'dev member sees 新產品開發 tab');
  await pd.click('#tabs a[data-tab="dev"]');
  await pd.waitForSelector('.dev-subtabs');
  ok((await pd.locator('.dev-subtabs a').allInnerTexts()).join('|').includes('建立開發案'), 'dev sub tabs include 建立開發案');
  ok(await pd.locator('#view-dev .page-head h2').innerText() === '新產品開發' && await pd.locator('#view-dev .page-head [data-help]').count() === 1 &&
     await pd.locator('#view-dev .page-head #dev-refresh').count() === 1, 'list header: tab name as title, 怎麼用？ and 重新整理 on the right');
  ok((await pd.locator('#view-dev .dev-intro').innerText()).includes('還沒做過的產品'), 'list header: says it is for products never made before');
  // 怎麼用？：各角色的簡短步驟，Esc 關閉
  await pd.click('[data-help]');
  await pd.waitForSelector('#help-title');
  await pd.waitForFunction(() => document.activeElement && document.activeElement.closest('.dev-help'));   // 焦點移進來之後才看捲動位置
  ok(await pd.locator('.dev-help').evaluate((el) => el.scrollTop) === 0 && (await pd.locator('.dev-help').innerText()).includes('還沒做過的產品'), 'help sheet opens at the top and says what the tab is for');
  ok((await pd.locator('.dev-help').innerText()).includes('主管') && (await pd.locator('.dev-help').innerText()).includes('分享'), 'help sheet lists steps for each role and the PDF tip');
  await pd.keyboard.press('Escape');
  ok(await pd.locator('.dev-help').count() === 0, 'help sheet closes with Escape');
  await pd.click('.dev-subtabs a[href="#dev/new"]');
  await pd.click('.dev-create-switch [data-go="#dev/urgent"]');
  await pd.waitForSelector('#f-go');
  await pd.waitForFunction(() => document.querySelectorAll('#f-sales option').length > 1);
  await pd.fill('#f-func', '草稿測試');
  await pd.waitForTimeout(600);
  await pd.click('.dev-subtabs a[href="#dev"]'); await pd.waitForSelector('#dev-refresh');
  await pd.click('.dev-subtabs a[href="#dev/new"]'); await pd.click('.dev-create-switch [data-go="#dev/urgent"]'); await pd.waitForFunction(() => document.querySelectorAll('#f-sales option').length > 1);
  await pd.waitForFunction(() => document.querySelector('#f-func').value === '草稿測試');
  ok((await pd.locator('#dev-flash').innerText()).includes('上次沒送出'), 'create form restores the unsent draft');
  await pd.fill('#f-func', '');
  await pd.click('#f-go');
  if (process.env.DEV_DEBUG) console.log('  flash:', await pd.locator('#dev-flash').innerText().catch(() => ''), await pd.locator('#f-sales').innerHTML());
  ok(await errs(pd) === 3, 'create: drawing, sales and sample name required');
  ok(await pd.locator('#view-dev').innerText().then(t => !t.includes('設計簽名')), 'create: no design signature step (設計 box stays blank)');
  await pd.setInputFiles('#f-file-0', drawingPng);
  await pd.waitForSelector('[data-place="0"]:not([hidden])');
  ok(await pd.locator('#f-name-0').inputValue() === 'dev-web-drawing', 'image drawing: no title block text, file name used as sample name');
  ok(await pd.locator('[data-msg="0"]').innerText().then(t => t.startsWith('已載入：dev-web-drawing.png') && !t.includes('指紋')), 'loaded line shows the file name only (no fingerprint)');
  await pd.selectOption('#f-sales', U.sales);
  await pd.fill('#f-name-0', '示範輔助桿 0.25m（網頁測試）');
  await pd.fill('#f-func', '輕型輔助桿，要插銷孔。');
  await pd.fill('#f-dno', 'DEMO-WEB-01');
  await pd.click('#f-go');
  ok((await pd.locator('.field-error[data-for="f-boxok-0"]').innerText()).includes('放大圖'), 'create: must confirm the signature box against the zoomed view');
  ok((await pd.locator('[data-placemsg="0"]').innerText()).includes('找不到'), 'image drawing: no stamp cells found, asks to drag the box');
  ok(await pd.locator('[data-place="0"] .dev-zoom canvas').evaluate(c => c.width > 0 && c.height > 0), 'zoomed view of the signature box is drawn');
  // 鍵盤調整藍框：方向鍵移動、Shift＋方向鍵調整大小（電腦上比拖曳精準）
  {
    const box = pd.locator('[data-place="0"] .dev-box');
    const at = () => box.evaluate(e => ({ l: parseFloat(e.style.left), t: parseFloat(e.style.top), w: parseFloat(e.style.width), h: parseFloat(e.style.height) }));
    const b0 = await at();
    await box.focus();
    await pd.keyboard.press('ArrowLeft'); await pd.keyboard.press('ArrowUp');
    const b1 = await at();
    ok(b1.l < b0.l && b1.t < b0.t && Math.abs(b1.w - b0.w) < 1e-6 && Math.abs(b1.h - b0.h) < 1e-6, 'signature box: arrow keys move it without resizing');
    await pd.keyboard.press('Shift+ArrowRight'); await pd.keyboard.press('Shift+ArrowDown');
    const b2 = await at();
    ok(b2.w > b1.w && b2.h > b1.h && Math.abs(b2.l - b1.l) < 1e-6 && Math.abs(b2.t - b1.t) < 1e-6, 'signature box: Shift+arrow keys resize it in place');
    ok((await pd.locator('[data-placemsg="0"]').innerText()).includes('已調整藍框') && await box.evaluate(e => e === document.activeElement),
       'signature box: message says it was adjusted and focus stays on the box');
  }
  await pd.check('#f-boxok-0');
  ok(await errs(pd) === 0, 'create: errors clear after filling');
  if (SHOT) await pd.screenshot({ path: SHOT + '/dev-create.png', fullPage: true });
  // 送出成功時按鈕變成「已送出」（減少動態效果時不播紙飛機，和申請頁一樣）
  await pd.evaluate(() => { window.__sent = ''; new MutationObserver(() => { const b = document.querySelector('#f-go.is-sent'); if (b) window.__sent = b.textContent; })
    .observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] }); });
  await pd.click('#f-go');
  await pd.waitForSelector('#confirm-sheet:not([hidden])');
  ok((await pd.locator('#sheet-title').innerText()).includes('送給') && (await pd.locator('#sheet-body').innerText()).includes('1 張圖面'), 'create: asks to confirm the sales recipient before sending');
  await pd.click('#confirm-sheet .sheet-ok');
  await pd.waitForFunction(() => window.__sent, null, { timeout: 10000 }).catch(() => {});
  ok(await pd.evaluate(() => window.__sent) === '已送出', 'send button switches to 已送出 (paper-plane animation class)');
  await pd.waitForSelector('.dev-meta');
  ok(await pd.locator('#view-dev .dev-case-no .copy-btn').count() === 1 && await pd.locator('#dev-flash .copy-btn').count() === 1, 'case number has copy buttons (back row and success message)');
  const NO = (await pd.locator('#view-dev .dev-case-no .mono').textContent()).trim();
  ok((await pd.locator('#view-dev .page-head h2').first().innerText()) !== '新產品開發' && await pd.locator('#view-dev .eyebrow').count() === 0, 'case page: title is the sample name, no eyebrow above it');
  ok(/^DEV-\d{8}-\d{3}$/.test(NO), 'case created ' + NO);
  ok(await status(NO) === '待業務確認', 'status 待業務確認');
  const CID = (await pool.query('select id from public.dev_cases where case_no = $1', [NO])).rows[0].id;
  ok([...files.keys()].filter(k => k.startsWith('dev/' + CID + '/')).length === 1, 'only the drawing is uploaded (no design signature)');
  const rev1 = (await pool.query('select sha256, file_size from public.dev_revisions where case_id = $1', [CID])).rows[0];
  const realSha = require('crypto').createHash('sha256').update(fs.readFileSync(drawingPng)).digest('hex');
  ok(rev1.sha256 === realSha, 'drawing SHA-256 recorded matches the uploaded file');
  const storedDrawing = [...files.entries()].find(([k]) => k.startsWith('dev/' + CID + '/drawing-'));
  if (process.env.DEV_DEBUG) console.log('  stored:', storedDrawing[1].buf.length, fs.statSync(drawingPng).size, storedDrawing[1].buf.slice(0, 60).toString('latin1').replace(/[^\x20-\x7e]/g, '.'));
  ok(require('crypto').createHash('sha256').update(storedDrawing[1].buf).digest('hex') === realSha, 'stored drawing bytes are identical to the original file');
  ok(notifyCalls > 0, 'LINE notify triggered after create');
  ok(await pd.locator('#dev-flash.success').isVisible(), 'success message shown');
  await pd.waitForSelector('.dev-preview img, #dev-view .message.error', { timeout: 15000 }).catch(() => {});
  if (process.env.DEV_DEBUG) console.log('  dev-view:', (await pd.locator('#dev-view').innerHTML()).slice(0, 300), pd.url());
  await pd.waitForSelector('.dev-preview img', { timeout: 15000 });
  ok(true, 'drawing preview with signature rendered');

  // ---------- 業務：從 LINE 連結打開 → 機密聲明 → 填表 → 簽名 → 傳 LINE 給主管 ----------
  const ps = await login('sales', '?tab=dev&case=' + NO);
  await ps.waitForSelector('.ack-backdrop');
  ok(await ps.locator('#tabs a[data-tab="dev"]').isVisible(), 'sales with a case sees 新產品開發 tab');
  ok(await ps.locator('#dev-count').innerText() === '1', 'tab shows todo count 1');
  ok(await ps.locator('.dev-preview').count() === 0 && await ps.locator('#s-sign').count() === 0, 'confidentiality notice blocks drawing and form');
  ok(new URL(ps.url()).hash === '#dev/c/' + NO, 'LINE link opened the case');
  await ps.click('.ack-check:not(.ack-cancel)');
  await ps.click('#ack-go');
  await ps.waitForSelector('#s-sign');
  ok((await pool.query("select count(*)::int n from public.dev_events where case_id = $1 and action = '同意機密聲明'", [CID])).rows[0].n === 1, 'ack recorded in database');
  ok(await ps.evaluate(() => {
    const at = id => document.getElementById(id).compareDocumentPosition(document.getElementById('s-more'));
    return ['s-customer', 's-func', 's-use'].every(id => at(id) & Node.DOCUMENT_POSITION_FOLLOWING);
  }) && !(await ps.locator('#s-more').evaluate(e => e.open)) && await ps.locator('#s-contact').isHidden(),
    'sales: required fields come first, optional customer data is collapsed');
  await ps.click('#s-more summary');
  ok(await ps.locator('#s-contact').isVisible() && await ps.locator('#s-quote').isVisible(), 'sales: 更多客戶資料 opens the optional fields');
  await ps.click('#s-sign');
  ok(await errs(ps) === 3, 'sales: customer, use date and confirmation required');
  await ps.fill('#s-customer', '大明營造（示範）');
  await ps.fill('#s-use', '2027-01-31');
  await ps.check('#s-ok');
  if (SHOT) await ps.screenshot({ path: SHOT + '/dev-sales.png', fullPage: true });
  // 簽名板：Esc 等於「不簽了，返回」
  await ps.click('#s-sign');
  await ps.waitForSelector('.sig-ov');
  await ps.keyboard.press('Escape');
  ok(await ps.locator('.sig-ov').count() === 0 && await ps.locator('#q-sup').count() === 0, 'sign pad: Escape closes without signing');
  await ps.click('#s-sign');
  await sign(ps);
  await ps.waitForSelector('#q-sup');
  // 簽了名的選主管視窗：點背景不會關；按 Esc 要先確認放棄，選「繼續」就還在
  await ps.mouse.click(5, 5);
  ok(await ps.locator('#q-sup').isVisible(), 'sales: tapping outside does not discard the signature');
  await ps.keyboard.press('Escape');
  await ps.waitForSelector('#confirm-sheet:not([hidden])');
  ok((await ps.locator('#sheet-title').innerText()).includes('放棄這次簽名'), 'sales: Escape asks before discarding the signature');
  await ps.click('#confirm-sheet .sheet-cancel');
  ok(await ps.locator('#q-sup').isVisible(), 'sales: choosing 繼續 keeps the supervisor sheet');
  await ps.selectOption('#q-sup', U.sup);
  // 送出失敗：視窗不關、簽名保留，錯誤是中文；再按一次就送成功
  global.FAIL_ONCE = 'dev_sales_sign';
  await ps.click('[data-face="0"]');
  await ps.waitForSelector('.dev-sheet-err:not([hidden])');
  const se = await ps.locator('.dev-sheet-err').innerText();
  ok(/簽名還在/.test(se) && !/internal error/.test(se) && await ps.locator('[data-face="0"]').isEnabled(), 'sales: failed send keeps the sheet and signature, shows a plain-language error');
  await ps.click('[data-face="0"]');
  ok(await waitStatus(NO, '待主管簽核'), 'sales signed and sent to supervisor by LINE');
  ok((await pool.query("select customer, use_date::text u from public.dev_cases where id = $1", [CID])).rows[0].customer === '大明營造（示範）', 'form data saved');
  // 業務簽完、等主管：可以自己提醒一次；標題下方顯示客戶，不顯示指紋
  await ps.waitForSelector('#d-remind');
  ok(!(await ps.locator('.dev-meta').innerText()).includes('指紋') && (await ps.locator('.dev-meta').innerText()).includes('客戶：大明營造'), 'case header shows the customer, not the fingerprint');
  ok(await ps.evaluate(() => { const n = getComputedStyle(document.querySelector('.dev-case-no')), k = getComputedStyle(document.querySelector('.dev-meta-k')), v = getComputedStyle(document.querySelector('.dev-meta-v'));
       return n.fontWeight === '600' && n.fontSize === '14px' && n.color !== k.color && v.color === n.color && /^業務：.+客戶：.+版次：\d+$/.test(document.querySelector('.dev-meta-info').textContent) &&
         getComputedStyle(document.querySelectorAll('.dev-meta-pair')[1], '::before').content === '"・"'; }),
     'case header: case number uses the doc-number style; meta reads 標籤：值・…');
  await ps.click('#d-remind');
  await ps.waitForFunction(() => /再提醒/.test(document.querySelector('#dev-flash').textContent));
  ok((await pool.query("select note from public.dev_events where case_id = $1 and action = '提醒'", [CID])).rows[0].note === '業務手動提醒', 'sales can remind the supervisor once');
  await ps.context().close();

  // ---------- 主管：同意開發 → 已簽認 → 自動產生並登記結案 PDF ----------
  const pm = await login('sup', '#dev');
  await pm.waitForSelector('#view-dev .request-item');
  ok(await pm.locator('#view-dev .request-item').count() === 1, 'supervisor todo lists the case');
  await pm.click('#view-dev .request-item a');
  await pm.waitForSelector('input[name="m-dec"]');
  // 看圖畫面：Esc 關閉，焦點回到原本的圖
  await pm.waitForSelector('.dev-preview img', { timeout: 15000 });
  ok(await pm.evaluate(() => { const b = document.querySelector('.dev-preview'), img = b.querySelector('img').getBoundingClientRect(), bar = b.querySelector('.dev-zoom-bar').getBoundingClientRect();
       return !b.querySelector('.dev-zoom-hint') && bar.top >= img.bottom - 1 && bar.height >= 36 && b.textContent.includes('全螢幕檢視'); }),
     'zoom hint sits in a strip under the drawing (does not cover the title block)');
  await pm.focus('.dev-preview'); await pm.keyboard.press('Enter');
  await pm.waitForSelector('.vw-ov');
  ok(await pm.waitForFunction(() => document.querySelector('.vw-ov').contains(document.activeElement), null, { timeout: 2000 }).then(() => true, () => false), 'viewer: focus moves into the viewer');
  await pm.keyboard.press('Escape');
  ok(await pm.locator('.vw-ov').count() === 0 && await pm.evaluate(() => document.activeElement.classList.contains('dev-preview')), 'viewer: Escape closes and focus returns to the drawing');
  ok(await pm.locator('#m-sign').isHidden() && await pm.locator('.dev-decide-opt').count() === 3, 'supervisor: decide first (同意開發／退回修改／否決), sign step hidden');
  await pm.check('input[name="m-dec"][value="退回修改"]');
  ok(await pm.locator('#r-box').isVisible() && await pm.locator('#m-sign').isHidden(), 'supervisor: 退回修改 shows only the reason box (no signature)');
  await pm.check('input[name="m-dec"][value="同意開發"]');
  ok(await pm.locator('#r-box').isHidden() && await pm.locator('#m-chair').isVisible() && (await pm.locator('#m-sign').innerText()) === '簽名同意', 'supervisor: 同意開發 shows chairman option and 簽名同意');
  ok(await pm.evaluate(() => { const t = document.getElementById('m-chair-wrap').textContent;
       return t.includes('需最高主管批示') && !t.includes('董事長') && Common.relabel('待董事長批示') === '待最高主管批示'; }),
     'supervisor: 最高主管 wording (DB code 待董事長批示 shown as 待最高主管批示)');
  await pm.click('#m-sign');
  ok(await errs(pm) === 1, 'supervisor: confirmation required');
  await pm.check('#m-ok');
  global.FAIL_ONCE = 'dev_supervisor_sign';
  await pm.click('#m-sign');
  await sign(pm);
  await pm.waitForSelector('.dev-act-err .dev-retry');
  ok(await pm.locator('.dev-act-err').isVisible() && (await pm.locator('.dev-act-err').innerText()).includes('再試一次'), 'supervisor: failed send shows the error under the button');
  await pm.click('.dev-act-err .dev-retry');
  ok(await waitStatus(NO, '已簽認'), 'supervisor approved → 已簽認 (retry without signing again)');
  let pdfRow = null;
  for (let i = 0; i < 80 && !pdfRow; i++) { pdfRow = (await pool.query("select file_path, sha256 from public.dev_files where case_id = $1 and kind = 'signed_pdf'", [CID])).rows[0]; if (!pdfRow) await new Promise(r => setTimeout(r, 150)); }
  ok(!!pdfRow, 'signed PDF generated and registered after closing');
  if (pdfRow) {
    const pdf = files.get(pdfRow.file_path).buf;
    ok(pdf.slice(0, 5).toString() === '%PDF-' && (pdf.toString('latin1').match(/\/Type \/Page /g) || []).length === 3, 'stored PDF has 3 pages');
    ok(require('crypto').createHash('sha256').update(pdf).digest('hex') === pdfRow.sha256, 'registered SHA-256 matches the stored PDF');
  }
  await pm.waitForSelector('#d-pdf');
  const [dl] = await Promise.all([pm.waitForEvent('download'), pm.click('#d-pdf')]);
  const got = fs.readFileSync(await dl.path());
  ok(got.slice(0, 5).toString() === '%PDF-', 'download PDF works');
  if (SHOT) await pm.screenshot({ path: SHOT + '/dev-signed.png', fullPage: true });
  await pm.context().close();

  // ---------- 有新進度、搜尋、重新整理（同我的申請、查詢） ----------
  {
    // 這支手機上次看到時，這個開發案還是「待主管簽核」
    const p = await login('sales', '#dev/all', `localStorage.setItem('dev-seen:${U.sales}', JSON.stringify({ '${NO}': '待主管簽核' }))`);
    await p.waitForSelector('#view-dev [data-f="all"]'); await p.click('#view-dev [data-f="all"]');
    await p.waitForSelector('#view-dev .request-item');
    const c1 = p.locator('#view-dev .request-item').filter({ hasText: NO });
    ok(await c1.locator('.new-badge').count() === 1, 'sales sees 有新進度 after the supervisor signed');
    await p.click('#dev-refresh'); await p.waitForSelector('#view-dev .request-item');
    ok(await p.evaluate(() => { const l = document.querySelector('#view-dev .request-list'); return l.classList.contains('settled') && getComputedStyle(l.querySelector('.request-item')).animationName === 'none'; }),
       'dev list: refresh swaps the cards without replaying the entrance');
    ok(await p.locator('#view-dev .request-item').filter({ hasText: NO }).locator('.new-badge').count() === 0, 'after viewing the list, 有新進度 clears (refresh button works)');
    await p.fill('#dev-q', '找不到的關鍵字'); await p.click('#dev-search button[type=submit]');
    await p.waitForSelector('#view-dev .empty-state');
    ok((await p.locator('#view-dev .empty-state').innerText()).includes('找不到'), 'search: no match shows empty state');
    await p.fill('#dev-q', '網頁測試'); await p.click('#dev-search button[type=submit]');
    await p.waitForSelector('#view-dev .request-item');
    ok(await p.locator('#view-dev .result-count').innerText() === '找到 1 筆', 'search by sample name finds the case');
    await p.context().close();
  }

  // ---------- 退回 → 改版；開發取消對業務隱藏 ----------
  async function newCase(p, name) {
    await p.goto(PAGE + '#dev/urgent'); await p.waitForSelector('#f-go');
    await p.setInputFiles('#f-file-0', drawingPng); await p.waitForSelector('[data-place="0"]:not([hidden])');
    await p.selectOption('#f-sales', U.sales); await p.fill('#f-name-0', name); await p.check('#f-boxok-0');
    await p.click('#f-go'); await p.click('#confirm-sheet .sheet-ok'); await p.waitForSelector('.dev-meta');
    return (await p.locator('#view-dev .dev-case-no .mono').textContent()).trim();
  }
  const NO2 = await newCase(pd, '示範插銷座（網頁測試）');
  const NO3 = await newCase(pd, '示範加長款（網頁測試）');
  const ps2 = await login('sales', '#dev/c/' + NO2);
  await ps2.waitForSelector('.ack-backdrop'); await ps2.click('.ack-check:not(.ack-cancel)'); await ps2.click('#ack-go');
  await ps2.waitForSelector('#s-return'); await ps2.click('#s-return');
  await ps2.click('#r-go');
  ok(await ps2.locator('#r.invalid').count() === 1, 'return requires a reason');
  await ps2.click('[data-for="r"][data-q="孔位需要調整"]'); await ps2.click('#r-go');
  await ps2.waitForSelector('#confirm-sheet:not([hidden])');
  ok((await ps2.locator('#confirm-sheet .sheet-title').innerText()).includes('退回') , 'return asks for confirmation first (same panel as approve/withdraw)');
  await ps2.click('#confirm-sheet .sheet-ok');
  ok(await waitStatus(NO2, '退回修改'), 'sales returned the case');
  // 開發：改版
  await pd.goto(PAGE + '#dev'); await pd.waitForSelector('#view-dev .request-item, #view-dev .empty-state');
  ok((await pd.locator('#view-dev .request-item').allInnerTexts()).join('').includes(NO2), 'returned case shows in dev todo');
  await pd.goto(PAGE + '#dev/c/' + NO2); await pd.waitForSelector('#d-rev'); await pd.click('#d-rev');
  await pd.waitForSelector('#f-revnote');
  await pd.click('#f-go');
  ok(await pd.locator('.field-error[data-for="f-file-0"]').innerText() === '請至少換一張修改後的圖面。', 'revise: needs at least one new drawing');
  await pd.setInputFiles('#f-file-0', drawingPng);
  await pd.waitForFunction(() => /一模一樣/.test(document.querySelector('[data-msg="0"]').textContent));
  ok(true, 'revise: the same drawing as before is refused');
  await pd.setInputFiles('#f-file-0', titlePdf); await pd.waitForSelector('[data-place="0"]:not([hidden])');
  ok(await pd.locator('#f-name-0').inputValue() === '示範插銷座（網頁測試）', 'revise: replacing the drawing keeps the item name');
  await pd.fill('#f-revnote', '插銷孔下移 10mm');
  await pd.check('#f-boxok-0');
  await pd.click('#f-go');
  ok(await waitStatus(NO2, '待業務確認'), 'revised case goes back to sales');
  ok((await pool.query('select rev from public.dev_cases where case_no = $1', [NO2])).rows[0].rev === 2, 'revision number is 2');
  // 開發取消
  await pd.goto(PAGE + '#dev/c/' + NO3); await pd.waitForSelector('#d-cancel'); await pd.click('#d-cancel');
  await pd.click('[data-for="dx"][data-q="業務口頭表示不做了"]'); await pd.click('#dx-go'); await sign(pd);
  ok(await waitStatus(NO3, '開發取消'), 'dev cancelled a case');
  await ps2.goto(PAGE + '#dev/all'); await ps2.waitForSelector('#view-dev [data-f="all"]'); await ps2.click('#view-dev [data-f="all"]'); await ps2.waitForSelector('#view-dev .request-item');
  const card3 = ps2.locator('#view-dev .request-item').filter({ hasText: NO3 });
  ok(await card3.locator('.badge').innerText() === '已結案', 'sales sees dev-cancelled case as 已結案');
  await card3.locator('a').click(); await ps2.waitForSelector('.dev-meta');
  await ps2.click('[data-sub="log"]');
  const txt = await ps2.locator('#view-dev').innerText();
  ok(!txt.includes('開發取消') && !txt.includes('業務口頭表示不做了') && await ps2.locator('#d-pdf').count() === 0, 'sales cannot see dev-cancel reason or PDF');
  ok(await ps2.locator('#d-cancel').count() === 0, 'sales never sees the dev cancel option');
  // 當面簽：業務簽完把手機交給主管；主管否決
  await ps2.goto(PAGE + '#dev/c/' + NO2); await ps2.waitForSelector('#s-sign');
  ok(await ps2.locator('.ack-backdrop').count() === 0, 'ack is not asked again after a revision');
  await ps2.fill('#s-customer', '示範工程行'); await ps2.fill('#s-func', '插銷座，孔位下移。'); await ps2.fill('#s-use', '2027-02-28'); await ps2.check('#s-ok');
  await ps2.click('#s-sign'); await sign(ps2);
  await ps2.waitForSelector('#q-sup'); await ps2.selectOption('#q-sup', U.sup);
  const before = notifyCalls;
  await ps2.click('[data-face="1"]');
  await ps2.waitForSelector('.dev-face');
  ok((await ps2.locator('.dev-face').innerText()).includes('業一經理示範') && (await ps2.locator('.dev-face').innerText()).includes('名下'), 'face-to-face: page says who signs on whose phone');
  await ps2.check('input[name="m-dec"][value="否決"]');
  await ps2.fill('#m-reason', '尺寸不適合');
  await ps2.check('#m-ok'); await ps2.click('#m-sign'); await sign(ps2);
  ok(await waitStatus(NO2, '主管否決'), 'face-to-face veto → 主管否決');
  await ps2.waitForSelector('#dev-flash:not([hidden])');
  ok(await ps2.locator('#dev-flash.success').count() === 0 && await ps2.locator('#dev-flash.info').count() === 1, 'veto result is not shown as a green success');
  const fs2 = (await pool.query("select s.signer_id, s.operator_id, s.method from public.dev_signatures s join public.dev_cases c on c.id = s.case_id where c.case_no = $1 and s.role = 'supervisor'", [NO2])).rows[0];
  ok(fs2.signer_id === U.sup && fs2.operator_id === U.sales && fs2.method === '當面簽', 'face-to-face: signer is the supervisor, operator is the sales phone');
  if (SHOT) await ps2.screenshot({ path: SHOT + '/dev-veto.png', fullPage: true });
  await ps2.context().close();

  // ---------- 業務資料欄草稿：填一半離開，回來還在 ----------
  {
    const NO4 = await newCase(pd, '示範草稿案（網頁測試）');
    const p = await login('sales', '#dev/c/' + NO4);
    await p.waitForSelector('.ack-backdrop'); await p.click('.ack-check:not(.ack-cancel)'); await p.click('#ack-go');
    await p.waitForSelector('#s-customer'); await p.fill('#s-customer', '草稿營造（示範）'); await p.waitForTimeout(600);
    await p.goto(PAGE + '#dev'); await p.waitForSelector('#dev-refresh');
    await p.goto(PAGE + '#dev/c/' + NO4); await p.waitForSelector('#s-customer');
    ok(await p.locator('#s-customer').inputValue() === '草稿營造（示範）' && (await p.locator('#dev-flash').innerText()).includes('上次沒送出'), 'sales form restores the unsent draft');
    await p.context().close();
  }

  // ---------- 多個品項：一張紀錄表兩張圖、自動帶入圖名、結案 PDF 4 頁 ----------
  let NOM = null;
  {
    // 讀圖名的規則（標籤在左、在上、同一格冒號後面）
    const t = await pd.evaluate(() => [
      DevPdf.titleFromItems([{ str: '圖名', x: 10, y: 50, w: 20, h: 10 }, { str: '示範桿 A', x: 40, y: 50, w: 40, h: 10 }, { str: '圖號', x: 10, y: 35, w: 20, h: 10 }, { str: 'D-1', x: 40, y: 35, w: 20, h: 10 }]),
      DevPdf.titleFromItems([{ str: '品 名', x: 10, y: 50, w: 20, h: 10 }, { str: '示範桿 B', x: 12, y: 36, w: 40, h: 10 }]),
      DevPdf.titleFromItems([{ str: '圖名：示範桿 C', x: 10, y: 50, w: 60, h: 10 }]),
      DevPdf.titleFromItems([{ str: '圖號', x: 10, y: 50, w: 20, h: 10 }, { str: 'D-1', x: 40, y: 50, w: 20, h: 10 }]),
    ]);
    ok(t[0] === '示範桿 A' && t[1] === '示範桿 B' && t[2] === '示範桿 C' && t[3] === '', 'title detection: label left, above, with colon; nothing when there is no 圖名 ' + JSON.stringify(t));
    await pd.goto(PAGE + '#dev/urgent'); await pd.waitForSelector('#f-go');
    await pd.waitForFunction(() => document.querySelectorAll('#f-sales option').length > 1);
    await pd.setInputFiles('#f-file-0', drawingPng); await pd.waitForSelector('[data-place="0"]:not([hidden])');
    await pd.fill('#f-name-0', '示範插銷座 A 型（多品項）');
    await pd.click('#f-add');
    ok(await pd.locator('.dev-item').count() === 2 && await pd.locator('.dev-item-del').count() === 2, 'add a second item (each can be removed)');
    ok(await pd.locator('.dev-item-no').first().evaluate(e => getComputedStyle(e).borderRadius) === '6px', 'item number tag: 6px corners (not a pill)');
    ok(await pd.locator('#f-name-0').inputValue() === '示範插銷座 A 型（多品項）', 'adding an item keeps what was typed');
    await pd.setInputFiles('#f-file-1', drawingPng);
    await pd.waitForFunction(() => /其他品項相同/.test(document.querySelector('[data-msg="1"]').textContent));
    ok(true, 'the same drawing cannot be used for two items');
    await pd.setInputFiles('#f-file-1', titlePdf); await pd.waitForSelector('[data-place="1"]:not([hidden])');
    ok(await pd.locator('#f-name-1').inputValue() === '示範插銷座 B 型', 'PDF drawing: 圖名 read from the title block');
    ok((await pd.locator('[data-msg="1"]').innerText()).includes('圖名'), 'tells the user the name came from the 圖名');
    // 圖框上有「業務｜設計｜主管」章格：自動對準
    ok((await pd.locator('[data-placemsg="1"]').innerText()).includes('已自動對準'), 'PDF drawing: stamp cells found and the box placed automatically');
    const bx = await pd.locator('[data-place="1"] .dev-box').evaluate(e => ({ l: parseFloat(e.style.left), t: parseFloat(e.style.top), w: parseFloat(e.style.width) }));
    ok(Math.abs(bx.l - 40 / 10.6) < 1.5 && Math.abs(bx.w - 210 / 10.6) < 2.5 && bx.t > 75, 'auto box sits on the 業務｜設計｜主管 cells ' + JSON.stringify(bx));
    await pd.check('#f-boxok-0'); await pd.check('#f-boxok-1');
    await pd.selectOption('#f-sales', U.sales);
    if (SHOT) await pd.screenshot({ path: SHOT + '/dev-create-multi.png', fullPage: true });
    await pd.click('#f-go'); await pd.click('#confirm-sheet .sheet-ok'); await pd.waitForSelector('.dev-meta');
    NOM = (await pd.locator('#view-dev .dev-case-no .mono').textContent()).trim();
    const cm = (await pool.query('select id, sample_name from public.dev_cases where case_no = $1', [NOM])).rows[0];
    const rows = (await pool.query('select item_no, sample_name, file_name from public.dev_revisions where case_id = $1 order by item_no', [cm.id])).rows;
    ok(rows.length === 2 && rows[1].sample_name === '示範插銷座 B 型' && rows[1].file_name === 'dev-web-title.pdf', 'two items saved, each with its own drawing');
    ok(cm.sample_name === '示範插銷座 A 型（多品項）、示範插銷座 B 型', 'case title lists both items');
    ok((await pd.locator('.dev-title-more').innerText()) === '等共 2 個品項' && !(await pd.locator('.dev-meta').innerText()).includes('個品項'), 'case header shows item count once (under the title)');
    await pd.waitForSelector('.dev-preview img', { timeout: 15000 });
    ok(await pd.locator('.dev-preview').count() === 2 && await pd.locator('.dev-preview-cap').count() === 2, 'drawing tab shows both drawings with captions');
    ok(await pd.locator('.dev-jump-btn').count() === 2 && (await pd.locator('.page-head').filter({ has: pd.locator('.dev-title') }).innerText()).includes('等共 2 個品項'), 'multi-item: jump bar with thumbnails and 「等共 N 個品項」 title');
    // 業務看到品項（唯讀）
    const p = await login('sales', '#dev/c/' + NOM);
    await p.waitForSelector('.ack-backdrop'); await p.click('.ack-check:not(.ack-cancel)'); await p.click('#ack-go');
    await p.waitForSelector('#s-sign');
    ok(await p.locator('.dev-item-list li').count() === 2 && await p.locator('#s-name').count() === 0, 'sales sees the item list read-only');
    await p.fill('#s-customer', '多品項營造（示範）'); await p.fill('#s-func', 'A、B 兩型插銷座。'); await p.fill('#s-use', '2027-03-31');
    ok((await p.locator('label:has(#s-ok)').innerText()).includes('本案 2 張圖面'), 'multi-item: confirmation names the number of drawings');
    // 每張圖都看過才能勾「已確認」
    await p.waitForSelector('.dev-preview img', { timeout: 15000 });
    await p.evaluate(() => window.scrollTo(0, 0));
    ok(await p.locator('#s-ok').isDisabled() && (await p.locator('#s-seen').innerText()).includes('沒看'), 'multi-item: confirm stays locked until every drawing is viewed');
    ok(await p.locator('#act-thumbs .dev-thumb').count() === 2, 'multi-item: thumbnails right above the confirm checkbox');
    for (const el of await p.locator('.dev-preview').all()) { await el.scrollIntoViewIfNeeded(); await p.waitForTimeout(150); }
    await p.waitForFunction(() => !document.querySelector('#s-ok').disabled);
    ok(await p.locator('.dev-seen').count() === 2, 'multi-item: each drawing gets an 已看 mark');
    await p.check('#s-ok');
    await p.click('#s-sign'); await sign(p);
    await p.waitForSelector('#q-sup'); await p.selectOption('#q-sup', U.sup); await p.click('[data-face="1"]');
    await p.waitForSelector('input[name="m-dec"]');
    ok((await p.locator('#dev-act .detail').innerText()).includes('2. 示範插銷座 B 型'), 'supervisor sees both items');
    await p.check('input[name="m-dec"][value="同意開發"]'); await p.check('#m-ok'); await p.click('#m-sign'); await sign(p);
    ok(await waitStatus(NOM, '已簽認'), 'one sales and one supervisor signature close the multi-item case');
    let row = null;
    for (let i = 0; i < 80 && !row; i++) { row = (await pool.query("select file_path from public.dev_files where case_id = $1 and kind = 'signed_pdf'", [cm.id])).rows[0]; if (!row) await new Promise(r => setTimeout(r, 150)); }
    const pdf = row && files.get(row.file_path).buf;
    ok(!!pdf && (pdf.toString('latin1').match(/\/Type \/Page /g) || []).length === 4, 'multi-item PDF has 4 pages (form, 2 drawings, signature log)');
    await p.waitForSelector('#d-pdf');
    ok((await p.locator('.dev-act').innerText()).includes('PDF 共 4 頁'), 'status panel says the PDF has 4 pages');
    if (SHOT) { await p.click('[data-sub="form"]'); await p.waitForSelector('.dev-preview img'); await p.screenshot({ path: SHOT + '/dev-multi-form.png', fullPage: true }); }
    await p.context().close();
  }

  // ---------- 電腦：一次拖進兩個圖檔，依序放到品項，不夠就自動加品項 ----------
  {
    global.CURRENT = U.dev;
    const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', colorScheme: SCHEME });
    await ctx.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
      `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake',getDecodedIDToken:()=>({sub:'U'+'9'.repeat(32)})};` }));
    await ctx.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
    await ctx.route(SB + '/**', api);
    const p = await ctx.newPage();
    await p.goto(PAGE + '#dev/urgent'); await p.waitForSelector('#f-file-0', { state: 'attached' });
    const files = [['dev-drop-a.png', fs.readFileSync(drawingPng).toString('base64'), 'image/png'], ['dev-drop-b.pdf', fs.readFileSync(titlePdf).toString('base64'), 'application/pdf']];
    const dt = await p.evaluateHandle(list => {
      const dt = new DataTransfer();
      for (const [n, b64, t] of list) dt.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], n, { type: t }));
      return dt;
    }, files);
    await p.dispatchEvent('.dev-form', 'dragover', { dataTransfer: dt });
    ok(await p.locator('.dev-form').evaluate(e => e.classList.contains('is-drop')), 'drop: dragging files over the form highlights it');
    await p.dispatchEvent('.dev-form', 'drop', { dataTransfer: dt });
    await p.waitForSelector('[data-place="1"]:not([hidden])', { timeout: 15000 }).catch(() => {});
    await p.waitForSelector('[data-place="0"]:not([hidden])', { timeout: 15000 }).catch(() => {});
    ok(await p.locator('.dev-form').evaluate(e => !e.classList.contains('is-drop')) &&
       (await p.locator('[data-msg="0"]').innerText()).includes('dev-drop-a.png') && (await p.locator('[data-msg="1"]').innerText()).includes('dev-drop-b.pdf'),
       'drop: two files go to item 1 and a new item 2, in order');
    await ctx.close();
  }

  // ---------- 版面：7 種寬度沒有橫向捲動、觸控點擊目標至少 44px（同申請頁的檢查） ----------
  {
    const issues = () => {
      const vw = document.documentElement.clientWidth, out = [];
      const name = el => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).join('.') : '');
      if (Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > vw + 1) out.push('horizontal scroll');
      for (const el of document.querySelectorAll('#view-dev *')) {
        if (el.closest('.tabs, .status-filter')) continue;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        if (r.right > vw + 1 || r.left < -1) out.push('overflow ' + name(el));
      }
      // 子分頁的字不能換行或被截掉
      for (const a of document.querySelectorAll('#view-dev .dev-subtabs a')) {
        if (a.scrollWidth > a.clientWidth + 1 || a.getBoundingClientRect().height > 52) out.push('sub tab wraps: ' + a.textContent.trim());
      }
      if (matchMedia('(pointer: coarse)').matches) {
        for (const el of document.querySelectorAll('#view-dev button, #view-dev a, #view-dev select, #view-dev input:not([type=checkbox]):not([type=radio]):not([type=file]), #view-dev .chip span')) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || el.closest('.request-item .item-head') && el.tagName !== 'A') continue;
          if (el.classList.contains('copy-btn')) continue;   // 複製按鈕和申請頁同尺寸（行內小按鈕）
          if (r.height < 43.5) out.push('tap target ' + name(el) + ' ' + Math.round(r.height) + 'px');
        }
      }
      return out.slice(0, 5);
    };
    const bad = [];
    for (const w of [320, 375, 414, 768, 1024, 1280, 1440]) {
      global.CURRENT = U.sales;
      const ctx = await b.newContext({ viewport: { width: w, height: 900 }, hasTouch: w < 800, isMobile: w < 800, reducedMotion: 'reduce', colorScheme: SCHEME });
      await ctx.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
        `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake',getDecodedIDToken:()=>({sub:'U'+'9'.repeat(32)})};` }));
      await ctx.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
      await ctx.route(SB + '/**', api);
      const p = await ctx.newPage();
      for (const [label, url, sel] of [['list', '#dev/all', '#view-dev .request-item'], ['case', '#dev/c/' + NO, '.dev-preview img'], ['form', '#dev/c/' + NO2, '#s-sign, #m-sign, .dev-act'],
        ['multi', '#dev/c/' + NOM, '.dev-preview-cap']]) {
        await p.goto(PAGE + url); await p.waitForSelector(sel, { timeout: 15000 }).catch(() => {});
        await p.waitForTimeout(300);
        (await p.evaluate(issues)).forEach(x => bad.push(w + 'px ' + label + ': ' + x));
        if (SHOT && (w === 375 || w === 1280)) await p.screenshot({ path: `${SHOT}/dev-w${w}-${label}.png`, fullPage: true });
      }
      await ctx.close();
      // 建案頁：載入圖面後（簽名框、放大圖）也不能撐出橫向捲動
      if (w <= 414) {
        global.CURRENT = U.dev;
        const c2 = await b.newContext({ viewport: { width: w, height: 900 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
        await c2.route('https://static.line-scdn.net/**', r => r.fulfill({ contentType: 'application/javascript', body:
          `window.liff={init:async()=>{},isLoggedIn:()=>true,login:()=>{},logout:()=>{},getIDToken:()=>'fake',getDecodedIDToken:()=>({sub:'U'+'9'.repeat(32)})};` }));
        await c2.route('https://cdn.jsdelivr.net/**', r => r.fulfill({ body: UMD, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' } }));
        await c2.route(SB + '/**', api);
        const p2 = await c2.newPage();
        await p2.goto(PAGE + '#dev/urgent'); await p2.waitForSelector('#f-file-0', { state: 'attached' });
        await p2.setInputFiles('#f-file-0', titlePdf); await p2.waitForSelector('[data-place="0"]:not([hidden])');
        await p2.waitForTimeout(300);
        (await p2.evaluate(issues)).forEach(x => bad.push(w + 'px create: ' + x));
        await c2.close();
      }
    }
    ok(bad.length === 0, 'layout: no horizontal scroll or small tap targets at 7 widths' + (bad.length ? '  [' + bad.slice(0, 6).join('; ') + ']' : ''));
  }

  // ---------- 管理看板：新產品開發（文管、開發部主管） ----------
  {
    const p = await login('dcc', 'dashboard.html');
    await p.waitForSelector('#dash:not([hidden])');
    ok(await p.locator('#dash-views').isVisible(), 'dashboard: 文管 sees the 圖面申請／新產品開發 switch');
    // 記下 #dash 的 class 變化：第一次切到新產品開發時先放灰色區塊，讀到就拿掉
    await p.evaluate(() => { window.__fl = []; new MutationObserver(() => window.__fl.push(document.getElementById('dash').className))
      .observe(document.getElementById('dash'), { attributes: true, attributeFilter: ['class'] }); });
    await p.click('#dash-views [data-view="dev"]');
    await p.waitForSelector('#dev-tiles .tile');
    await p.waitForFunction(() => !document.getElementById('dash').hasAttribute('aria-busy'));
    ok((await p.evaluate(() => window.__fl)).some(c => c.includes('first-load')) && !(await p.getAttribute('#dash', 'class')).includes('first-load'),
       'dashboard: first visit to 新產品開發 shows placeholders, removed once loaded');
    ok(await p.locator('#dash-title').innerText() === '新產品開發概況' && await p.locator('#req-view').isHidden(), 'dashboard: switches to 新產品開發');
    ok((await p.locator('#dev-tiles').innerText()).includes('已簽認'), 'dashboard: dev tiles');
    ok(await p.locator('#dev-waiting a.text-link').count() >= 1, 'dashboard: waiting list links to the case');
    ok((await p.locator('#dev-reasons').innerText()).includes('開發取消'), 'dashboard: reasons include dev cancel');
    const [csv] = await Promise.all([p.waitForEvent('download'), p.click('#export-btn')]);
    const text = fs.readFileSync(await csv.path(), 'utf8');
    ok(text.startsWith('\ufeff單號,來源,樣品名稱,狀態') && text.includes('製圖人') && text.includes(NO), 'dashboard: export 開發案總表 CSV');
    if (SHOT) await p.screenshot({ path: SHOT + '/dev-dashboard.png', fullPage: true });
    // 切回圖面申請：已經讀過，不再放灰色區塊（舊圖表變淡，讀到再換掉）
    await p.evaluate(() => { window.__fl = []; });
    await p.click('#dash-views [data-view="req"]');
    await p.waitForFunction(() => !document.getElementById('dash').hasAttribute('aria-busy'));
    ok(!(await p.evaluate(() => window.__fl)).some(c => c.includes('first-load')) && await p.locator('#tiles .tile').count() > 0,
       'dashboard: switching back to 圖面申請 keeps the charts (no placeholders)');
    await p.context().close();
    await pool.query(`update public.departments set manager_id = '${U.other}' where name = '開發部'`);
    const pm2 = await login('other', 'dashboard.html');
    await pm2.waitForSelector('#dev-tiles .tile');
    ok(await pm2.locator('#dash-views').isHidden() && await pm2.locator('#req-view').isHidden(), 'dashboard: 開發部主管 sees only 新產品開發');
    await pm2.context().close();
    const pso = await login('sales', 'dashboard.html');
    await pso.waitForSelector('#status.error, #status.message.error', { timeout: 10000 }).catch(() => {});
    ok((await pso.locator('#status').innerText()).includes('只開放給') && await pso.locator('#dash').isHidden(), 'dashboard: sales denied');
    await pso.context().close();
  }

  // ---------- 先申請、同意後才製圖 ----------
  if (!process.env.SKIP_FLOW) {
    const F = { ap: 'eeeeeeee-0000-4000-8000-000000000001', dm: 'eeeeeeee-0000-4000-8000-000000000002', boss: 'eeeeeeee-0000-4000-8000-000000000003',
      vip: 'eeeeeeee-0000-4000-8000-000000000004' };
    Object.assign(U, F);
    await pool.query(`insert into auth.users values ('${F.ap}'),('${F.dm}'),('${F.boss}'),('${F.vip}');
      insert into public.profiles (id, line_user_id, display_name, active, is_dev) values ('${F.ap}', '${lid()}', '外銷示範業務', true, false),
        ('${F.dm}', '${lid()}', '外銷主管示範', true, false), ('${F.boss}', '${lid()}', '開發主管示範', true, true), ('${F.vip}', '${lid()}', '副總示範', true, false);
      insert into public.departments (name, sort_order, manager_id) values ('外銷示範課', 60, '${F.dm}');
      update public.departments set manager_id = '${F.boss}' where name = '開發部';`);
    const shotF = async (p, n) => { if (SHOT) await p.screenshot({ path: SHOT + '/flow-' + n + '.png', fullPage: true }); };
    const lastNo = async () => (await pool.query("select case_no from public.dev_cases order by created_at desc limit 1")).rows[0].case_no;
    const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const open = async (p, no) => { await p.evaluate(() => { location.hash = '#dev'; }); await p.waitForSelector('#dev-refresh'); await p.evaluate(n => { location.hash = '#dev/c/' + n; }, no); await p.waitForSelector('.dev-title'); };

    // 業務申請：必填、送到誰、照片、草稿
    const pa1 = await login('ap', '#dev/new');
    await pa1.waitForSelector('#dev-request');
    await pa1.click('#q-go');
    ok(await errs(pa1) === 5 && !(await pa1.locator('.sig-ov').count()), 'request: department, name, function, customer and date required');
    await pa1.selectOption('#q-dept', { label: '外銷示範課' });
    await pa1.waitForFunction(() => document.querySelector('#q-route').textContent.includes('外銷主管示範'));
    ok(true, 'request: says which manager it goes to');
    await pa1.fill('#s-name', '快拆扣件示範'); await pa1.fill('#s-func', '要能單手快拆，承重 200kg'); await pa1.fill('#s-customer', '遠洋貿易（示範）'); await pa1.fill('#s-use', day(60));
    await pa1.waitForTimeout(600);
    await pa1.click('.dev-subtabs a[href="#dev"]'); await pa1.waitForSelector('#dev-refresh'); await pa1.click('.dev-subtabs a[href="#dev/new"]');
    await pa1.waitForSelector('#dev-request');
    ok(await pa1.inputValue('#s-name') === '快拆扣件示範' && (await pa1.locator('#dev-flash').innerText()).includes('上次沒送出'), 'request: draft restored');
    await pa1.setInputFiles('#q-file', [drawingPng, titlePdf]);
    await pa1.waitForFunction(() => document.querySelectorAll('#q-refs .dev-ref img').length === 2);
    ok(true, 'request: photo and PDF previews');
    await shotF(pa1, 'request');
    ok(await pa1.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'request: no horizontal overflow');
    global.FAIL_ONCE = 'dev_request';
    await pa1.click('#q-go'); await pa1.waitForSelector('.dev-act-err');
    ok(await pa1.inputValue('#s-name') === '快拆扣件示範', 'request: a server error keeps the form');
    await pa1.click('#q-go'); await pa1.waitForSelector('.dev-req-card');
    const N1 = await lastNo();
    ok(await status(N1) === '待部門主管同意' && (await pa1.locator('#dev-flash').innerText()).includes(N1), 'request: submitted to the department manager');
    ok((await pool.query("select count(*)::int as n from storage.objects where name like '%/ref-%'")).rows[0].n === 2, 'request: photos not uploaded twice after the error');
    await pa1.waitForFunction(() => document.querySelectorAll('.dev-req-card .dev-ref-tile img').length === 2);
    ok((await pa1.locator('.dev-act-title').innerText()).includes('等 外銷主管示範 同意') && await pa1.locator('#d-remind').isVisible(), 'request: shows who it is waiting for, can remind');
    ok(!(await pa1.locator('.dev-view-tabs').innerText()).includes('圖面') , 'request: no drawing tab before there is a drawing');
    await shotF(pa1, 'waiting');

    // 部門主管：待我處理有數字、退回補資料
    const pm3 = await login('dm', '#dev');
    await pm3.waitForSelector('#view-dev .request-item');
    ok((await pm3.locator('#dev-count').innerText()).trim() === '1', 'manager: tab count 1');
    await pm3.click('#view-dev .request-item a'); await pm3.waitForSelector('#g-dec');
    await shotF(pm3, 'dept-gate');
    await pm3.check('input[name="g-dec"][value="退回補資料"]');
    await pm3.click('#b-go'); ok(await errs(pm3) === 1, 'manager: return needs a reason');
    await pm3.fill('#b', '請寫出管徑'); await pm3.click('#b-go');
    ok(await waitStatus(N1, '申請退回'), 'manager: returned for more data');

    await open(pa1, N1);
    ok((await pa1.locator('.dev-act').innerText()).includes('請寫出管徑'), 'applicant: sees what to add');
    await pa1.click('[data-go^="#dev/edit/"]'); await pa1.waitForSelector('#dev-request');
    ok(await pa1.inputValue('#s-customer') === '遠洋貿易（示範）', 'applicant: form keeps what was filled in');
    await pa1.fill('#s-func', '要能單手快拆，承重 200kg，管徑 48.6mm'); await pa1.click('#q-go');
    ok(await waitStatus(N1, '待部門主管同意'), 'applicant: resubmitted to the same stage');

    await open(pm3, N1); await pm3.waitForSelector('#g-dec');
    await pm3.check('input[name="g-dec"][value="同意開發"]'); await pm3.click('#g-ok');
    ok(await waitStatus(N1, '待開發主管審核'), 'manager: agrees without signing');

    // 開發主管：同時指派製圖人和日期
    const pb = await login('boss', '#dev/c/' + N1); await pb.waitForSelector('#g-dec');
    await pb.check('input[name="g-dec"][value="同意開發"]');
    await pb.waitForFunction(() => document.querySelectorAll('#q-designer option').length > 1);
    await pb.click('#g-ok'); ok(await errs(pb) === 2, 'dev manager: designer and date required');
    await pb.selectOption('#q-designer', { label: '開發示範甲' }); await pb.fill('#q-plan', day(10));
    await shotF(pb, 'dev-gate');
    await pb.click('#g-ok'); ok(await waitStatus(N1, '製圖中'), 'dev manager: agrees and assigns in one step');
    await pb.waitForSelector('#q-assign-box');
    ok((await pb.locator('.dev-devonly').innerText()).includes('停止開發'), 'dev manager: can reassign or stop while drawing');

    // 製圖人：上傳圖面，申請資料自動帶入
    await open(pd, N1); await pd.waitForSelector('[data-go^="#dev/draw/"]');
    ok((await pd.locator('.dev-act-title').innerText()).includes('輪到你製圖'), 'designer: told it is their turn');
    await shotF(pd, 'drawing');
    await pd.click('[data-go^="#dev/draw/"]'); await pd.waitForSelector('#f-go');
    ok(await pd.inputValue('#f-func') === '要能單手快拆，承重 200kg，管徑 48.6mm' && !(await pd.locator('#f-sales').count()), 'designer: request data carried over, no need to pick the sales');
    await pd.setInputFiles('#f-file-0', drawingPng); await pd.waitForSelector('#f-boxok-0', { state: 'visible' });
    ok(await pd.inputValue('#f-name-0') === '快拆扣件示範', 'designer: product name from the request when the drawing has no title');
    await pd.locator('#f-boxok-0').check(); await pd.fill('#f-dno', 'EXP-01');
    await shotF(pd, 'upload');
    await pd.click('#f-go'); await pd.waitForSelector('#confirm-sheet:not([hidden])');
    ok((await pd.locator('#confirm-sheet').innerText()).includes('外銷示範業務'), 'designer: confirm names the applicant');
    await pd.click('#confirm-sheet .primary'); ok(await waitStatus(N1, '待業務確認'), 'designer: drawing sent to the applicant');

    // 業務看圖簽名：資料已收合帶入，主管自動帶出
    await open(pa1, N1); await pa1.waitForSelector('#ack-ok'); await pa1.check('#ack-ok'); await pa1.click('#ack-go');
    await pa1.waitForSelector('#s-sign'); await pa1.waitForSelector('.dev-preview img');
    ok(!(await pa1.locator('#s-customer').isVisible()) && await pa1.inputValue('#s-customer') === '遠洋貿易（示範）', 'applicant: data already there, folded away');
    ok((await pa1.locator('.dev-view-tabs').innerText()).includes('申請內容'), 'applicant: 申請內容 tab stays available');
    await shotF(pa1, 'sales-sign');
    await pa1.check('#s-ok'); await pa1.click('#s-sign'); await sign(pa1);
    await pa1.waitForSelector('.dev-sup-name');
    ok((await pa1.locator('.dev-sup-name').innerText()).includes('外銷主管示範') && !(await pa1.locator('#q-sup').count()), 'applicant: department manager filled in, nothing to choose');
    await shotF(pa1, 'ask-sup');
    await pa1.click('[data-face="0"]'); ok(await waitStatus(N1, '待主管簽核'), 'applicant: signed and sent');
    await open(pm3, N1); await pm3.waitForSelector('#m-dec');
    await pm3.check('input[name="m-dec"][value="同意開發"]'); await pm3.check('#m-ok'); await pm3.click('#m-sign'); await sign(pm3);
    ok(await waitStatus(N1, '已簽認'), 'manager: signs the drawing, case closed');
    await pm3.waitForSelector('#d-pdf');
    await pm3.click('[data-sub="log"]');
    const log = await pm3.locator('.dev-log').innerText();
    ok(['申請', '退回補資料', '重新送出', '部門主管同意', '開發主管同意', '完成製圖', '業務簽名', '主管簽名'].every(x => log.includes(x)), 'log: the whole story under one case number');

    // 開發部代高階主管填表 → 本人簽一次
    await pd.goto(PAGE + '#dev/new'); await pd.reload(); await pd.waitForSelector('#q-for');   // 重新整理：同仁名單是這段測試才加的
    await pd.waitForFunction(() => document.querySelectorAll('#q-for option').length > 1);
    await pd.click('#q-go'); ok(await errs(pd) === 3, 'proxy: only executive, name and function required');
    await pd.selectOption('#q-for', { label: '副總示範' }); await pd.fill('#s-name', '輕量支架示範'); await pd.fill('#s-func', '比現有款輕三成');
    await shotF(pd, 'proxy');
    await pd.click('#q-go'); await pd.waitForSelector('.dev-req-card');
    const N2 = await lastNo();
    ok(await status(N2) === '待開發主管審核', 'proxy: goes straight to the dev manager');
    await open(pb, N2); await pb.waitForSelector('#g-dec');
    await pb.check('input[name="g-dec"][value="同意開發"]'); await pb.waitForFunction(() => document.querySelectorAll('#q-designer option').length > 1);
    await pb.selectOption('#q-designer', { index: 1 }); await pb.fill('#q-plan', day(5)); await pb.click('#g-ok'); await waitStatus(N2, '製圖中');
    await open(pd, N2); await pd.click('[data-go^="#dev/draw/"]'); await pd.waitForSelector('#f-go');
    await pd.setInputFiles('#f-file-0', titlePdf); await pd.waitForSelector('#f-boxok-0', { state: 'visible' }); await pd.locator('#f-boxok-0').check();
    ok((await pd.locator('#f-go').innerText()).includes('副總示範'), 'proxy: button names the executive');
    await pd.click('#f-go'); await pd.click('#confirm-sheet .primary'); ok(await waitStatus(N2, '待主管簽核'), 'proxy: drawing goes to the executive');
    const pv = await login('vip', '#dev/c/' + N2); await pv.waitForSelector('#m-dec'); await pv.waitForSelector('.dev-preview img');
    await pv.check('input[name="m-dec"][value="同意開發"]');
    ok(await pv.locator('#m-chair-wrap').isHidden(), 'executive: no 需最高主管批示 option');
    ok(!(await pv.locator('.dev-progress-card').innerText()).includes('業務'), 'executive: progress has no sales step');
    await shotF(pv, 'executive');
    await pv.check('#m-ok'); await pv.click('#m-sign'); await sign(pv);
    ok(await waitStatus(N2, '已簽認'), 'executive: one signature closes the case');
    await pv.waitForSelector('#d-pdf'); await pv.click('[data-sub="form"]'); await pv.waitForSelector('.dev-preview img'); await shotF(pv, 'executive-form');

    // 撤回、開發主管停止
    await pa1.evaluate(() => { location.hash = '#dev/new'; }); await pa1.waitForSelector('#dev-request');
    ok(await pa1.locator('#q-dept option:checked').innerText() === '外銷示範課', 'request: remembers the department');
    await pa1.fill('#s-name', '撤回示範'); await pa1.fill('#s-func', '測試'); await pa1.fill('#s-customer', '遠洋貿易（示範）'); await pa1.fill('#s-use', day(30));
    await pa1.click('#q-go'); await pa1.waitForSelector('[data-toggle="w"]');
    const N3 = await lastNo();
    await pa1.click('[data-toggle="w"]'); await pa1.fill('#w', '客戶不需要了'); await pa1.click('#w-go'); await pa1.click('#confirm-sheet button:has-text("撤回")');
    ok(await waitStatus(N3, '申請撤回') && !(await pa1.locator('.sig-ov').count()), 'applicant: withdraws without signing');
    await pa1.waitForFunction(() => document.querySelector('.dev-act-title').textContent.includes('已撤回'));
    await shotF(pa1, 'withdrawn');
    for (const p of [pa1, pm3, pb, pv]) await p.context().close();
  }

  // ---------- 管理設定：三個新開關 ----------
  await pool.query(`update public.profiles set is_admin = true where id = '${U.dcc}'`);
  const pa = await login('dcc', '#admin');
  await pa.waitForSelector(`.user-row[data-id="${U.other}"]`);
  await pa.click(`.user-row[data-id="${U.other}"] .user-head`);
  await pa.locator(`.user-row[data-id="${U.other}"] input.switch[data-field="is_dev_approver"]`).check();
  let flag = false;
  for (let i = 0; i < 30 && !flag; i++) { flag = (await pool.query('select is_dev_approver from public.profiles where id = $1', [U.other])).rows[0].is_dev_approver; if (!flag) await new Promise(r => setTimeout(r, 100)); }
  ok(flag && (await pa.locator(`.user-row[data-id="${U.other}"] .user-tags`).innerText()).includes('開發簽核主管'), 'admin turns on 開發簽核主管 switch');
  await pa.context().close();

  await pd.context().close();
  await b.close(); server.close(); await pool.end();
  console.log(`dev web: ${passed} passed, ${failed} failed`);
})().catch(e => { console.error(e); process.exit(1); });

async function p_visible(p, sel) { try { await p.waitForSelector(sel, { state: 'visible', timeout: 5000 }); return true; } catch { return false; } }
