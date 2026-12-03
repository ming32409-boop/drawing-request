/**
 * 圖面資料申請：每天自動備份到 Google 雲端硬碟（Google Apps Script）
 *
 * 設定方式見「文件/自動備份設定.md」。簡單說：
 *   1. 在 script.google.com 新增專案，貼上這整個檔案。
 *   2. 專案設定 → 指令碼屬性 → 新增 BACKUP_TOKEN（在系統「管理設定 → 系統」產生的備份碼）。
 *   3. 執行 backupNow 一次並授權；確認雲端硬碟出現「圖面申請備份」資料夾。
 *   4. 執行 installDailyTrigger 一次：之後每天凌晨 3 點自動備份。
 *
 * 備份內容：每天一個資料夾（例如 圖面申請備份/2026-12-01），裡面有
 *   - 申請概況_2026-12-01.xlsx：和看板「匯出 Excel」一樣的欄位（全部期間，新的在前）
 *   - 完整備份.json：全部資料，還原時用
 *   - 申請單.csv、逐筆品項.csv、簽核紀錄.csv、帳號.csv、部門.csv、產品主檔.csv：用 Excel 打開查看
 *     （中文欄名、人員與部門顯示名字、台灣時間；完整備份.json 則是原始資料）
 *   - 摘要.txt：各表筆數
 * 保留最近 60 天；另外每個月 1 號的備份保留 24 個月。
 *
 * 開發確認封存：備份完成後，把「結案超過 30 天」的開發案的結案 PDF 與最後一版圖面
 * 存到「圖面申請備份/開發確認封存/年份」（不會被自動清掉），SHA-256 核對相同後，
 * 系統才刪掉 Supabase 上的檔案（節省空間）。系統裡仍看得到資料與簽核紀錄。
 * 這一步需要 Edge Function「dev-archive」；還沒部署時會略過，不影響備份。
 * 備份失敗會寄信給執行這個程式的 Google 帳號。
 *
 * 這個檔案沒有任何機密：網址與 publishable key 本來就公開在網頁裡；
 * 備份碼放在「指令碼屬性」，不要寫進程式。
 */

var SUPABASE_URL = 'https://xpluguqndjgkzolvixxc.supabase.co';
var PUBLISHABLE_KEY = 'sb_publishable_jFlA-xp8-tYgpBEQykYY4g_GdYBB8Au';
var ROOT_FOLDER = '圖面申請備份';
var KEEP_DAYS = 60;
var KEEP_MONTHS = 24;
var TZ = 'Asia/Taipei';
var DEV_ARCHIVE_FOLDER = '開發確認封存';


/** 立刻備份一次（每天的排程也是執行這個） */
function backupNow() {
  try {
    var token = PropertiesService.getScriptProperties().getProperty('BACKUP_TOKEN');
    if (!token) throw new Error('還沒設定備份碼：請到「專案設定 → 指令碼屬性」新增 BACKUP_TOKEN。');

    var res = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/rpc/backup_export', {
      method: 'post',
      contentType: 'application/json',
      headers: { apikey: PUBLISHABLE_KEY },
      payload: JSON.stringify({ p_token: token.trim() }),
      muteHttpExceptions: true,
    });
    var body = res.getContentText();
    if (res.getResponseCode() !== 200) {
      var msg = body;
      try { msg = JSON.parse(body).message || body; } catch (e) { /* 不是 JSON */ }
      throw new Error('系統回應 ' + res.getResponseCode() + '：' + msg);
    }
    var data = JSON.parse(body);

    var root = getOrCreateFolder_(DriveApp.getRootFolder(), ROOT_FOLDER);
    var day = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
    var old = root.getFoldersByName(day);
    while (old.hasNext()) old.next().setTrashed(true);   // 同一天重跑：以最新的為準
    var folder = root.createFolder(day);

    folder.createFile(Utilities.newBlob(JSON.stringify(data), 'application/json', '完整備份.json'));
    if (data.export) saveExportXlsx_(folder, data.export, day);
    var summary = ['圖面資料申請 備份', '產生時間：' + taipeiTime(data.generated_at), ''];
    if (data.export) summary.push('申請概況（xlsx）：' + data.export.length + ' 筆');
    readableTables(data.tables || {}).forEach(function (t) {
      folder.createFile(Utilities.newBlob('\uFEFF' + toCsv(t[1]), 'text/csv', t[0] + '.csv'));
      summary.push(t[0] + '：' + t[1].length + ' 筆');
    });
    folder.createFile(Utilities.newBlob(summary.join('\n'), 'text/plain', '摘要.txt'));

    // 清掉太舊的備份
    var names = [];
    var it = root.getFolders();
    while (it.hasNext()) names.push(it.next().getName());
    foldersToDelete(names, day, KEEP_DAYS, KEEP_MONTHS).forEach(function (name) {
      var f = root.getFoldersByName(name);
      while (f.hasNext()) f.next().setTrashed(true);
    });
    console.log('備份完成：' + day + '（' + summary.slice(3).join('、') + '）');
    // 開發確認封存：失敗不影響備份（明天會再試）
    try { archiveDevFiles_(token.trim(), root); } catch (e) { console.log('開發確認封存失敗：' + e.message); }
  } catch (err) {
    var to = Session.getEffectiveUser().getEmail();
    if (to) MailApp.sendEmail(to, '圖面資料申請：自動備份失敗', '今天的自動備份沒有完成：\n\n' + err.message +
      '\n\n請打開 Apps Script 專案手動執行 backupNow 看看；若是備份碼錯誤，請到系統「管理設定 → 系統」重新產生並更新指令碼屬性。');
    throw err;
  }
}

/** 開發確認封存（備份完成後自動執行；也可以手動執行 archiveDevNow 立刻封存） */
function archiveDevNow() {
  var token = PropertiesService.getScriptProperties().getProperty('BACKUP_TOKEN');
  if (!token) throw new Error('還沒設定備份碼：請到「專案設定 → 指令碼屬性」新增 BACKUP_TOKEN。');
  archiveDevFiles_(token.trim(), getOrCreateFolder_(DriveApp.getRootFolder(), ROOT_FOLDER));
}
function devArchive_(body) {
  var res = UrlFetchApp.fetch(SUPABASE_URL + '/functions/v1/dev-archive', {
    method: 'post', contentType: 'application/json', headers: { apikey: PUBLISHABLE_KEY },
    payload: JSON.stringify(body), muteHttpExceptions: true,
  });
  var text = res.getContentText(), data = null;
  try { data = JSON.parse(text); } catch (e) { /* 不是 JSON */ }
  if (res.getResponseCode() !== 200) throw new Error('dev-archive 回應 ' + res.getResponseCode() + '：' + (data && data.error || text));
  return data;
}
function archiveDevFiles_(token, root) {
  var list;
  try { list = devArchive_({ action: 'list', token: token }); }
  catch (e) { if (/404/.test(e.message)) { console.log('還沒部署 dev-archive，略過開發確認封存'); return; } throw e; }
  var base = getOrCreateFolder_(root, DEV_ARCHIVE_FOLDER);
  (list.items || []).forEach(function (it) {
    var year = getOrCreateFolder_(base, String(it.closed_at).slice(0, 4));
    // 每個品項一張圖（舊版回應只有 drawing_url，當作一個品項）
    var drawings = it.drawings && it.drawings.length ? it.drawings
      : [{ item_no: 1, url: it.drawing_url, name: it.drawing_name, sha256: it.drawing_sha256 }];
    var pdf = UrlFetchApp.fetch(it.pdf_url).getBlob();
    var blobs = drawings.map(function (d) { return UrlFetchApp.fetch(d.url).getBlob(); });
    var pdfSha = sha256Hex(pdf.getBytes());
    var shas = blobs.map(function (b) { return sha256Hex(b.getBytes()); });
    if (pdfSha !== it.pdf_sha256 || shas.some(function (h, i) { return h !== drawings[i].sha256; })) {
      console.log(it.case_no + '：下載的檔案指紋不符，跳過'); return;
    }
    var names = devArchiveNames(it, drawings);
    var f1 = year.createFile(pdf.setName(names.pdf));
    var done = drawings.map(function (d, i) {
      var f = year.createFile(blobs[i].setName(names.drawings[i]));
      return { item_no: d.item_no, sha256: shas[i], drive_id: f.getId() };
    });
    var r = devArchive_({ action: 'done', token: token, case_id: it.case_id, pdf_sha256: pdfSha, pdf_drive_id: f1.getId(), drawings: done });
    console.log('已封存 ' + it.case_no + '（刪除 Supabase 檔案 ' + r.deleted + ' 個）');
  });
}

/** 設定每天凌晨 3 點自動備份（執行一次即可；重複執行不會重複排程） */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'backupNow') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('backupNow').timeBased().everyDays(1).atHour(3).inTimezone(TZ).create();
  console.log('已設定：每天凌晨 3 點自動備份');
}

// ---------- 以下是工具函式（也給自動測試用） ----------

// 和看板「匯出 Excel」相同的欄位與順序（dashboard.js 的 EXPORT_COLUMNS）
var EXPORT_COLUMNS = [
  ['doc_no', '單號', 130], ['created_at', '申請時間', 125, 'time'], ['applicant', '申請人', 80], ['department', '部門', 80],
  ['data_types', '申請資料別', 100], ['items', '品號／零件名稱／規格', 300], ['test_reports', '測試報告', 220], ['material_note', '材質證明需求', 200], ['purpose', '申請用途', 140], ['is_external', '外部用途', 70, 'yn'],
  ['formats', '需求格式', 110], ['need_date', '需要日期', 90, 'date'], ['external_note', '外發對象／備註', 160], ['status', '狀態', 100],
  ['stage1_result', '第一關', 70], ['stage1_by', '第一關簽核人', 95], ['stage1_at', '第一關時間', 125, 'time'], ['stage1_reason', '第一關駁回原因', 170],
  ['stage2_result', '第二關', 70], ['stage2_by', '第二關簽核人', 95], ['stage2_at', '第二關時間', 125, 'time'], ['stage2_reason', '第二關駁回原因', 170],
  ['delivery_method', '發放方式', 100], ['delivery_note', '發放連結／備註', 170], ['delivered_by', '發放人', 80], ['delivered_at', '發放時間', 125, 'time'],
];

/** 申請概況的表格內容：時間轉成日期時間（Excel 可排序篩選）、是／否；開頭是 = + - @ 的文字加 ' 避免被當成公式 */
function exportSheetValues(rows) {
  var header = EXPORT_COLUMNS.map(function (c) { return c[1]; });
  var values = rows.map(function (r) {
    return EXPORT_COLUMNS.map(function (c) {
      var v = r[c[0]];
      if (c[3] === 'yn') return v ? '是' : '否';
      if (v === null || v === undefined || v === '') return '';
      if (c[3] === 'time') return new Date(v);
      if (c[3] === 'date') {   // 台灣日期的 00:00
        var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
        return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) - 8 * 3600 * 1000) : String(v);
      }
      var s = String(v);
      return /^[=+\-@]/.test(s) ? "'" + s : s;
    });
  });
  return { header: header, values: values };
}

/** 建立暫時的 Google 試算表 → 轉成 .xlsx 存到備份資料夾 → 刪掉暫時的試算表 */
function saveExportXlsx_(folder, rows, day) {
  var name = '申請概況_' + day;
  var ss = SpreadsheetApp.create(name);
  try {
    ss.setSpreadsheetTimeZone(TZ);
    var sh = ss.getSheets()[0];
    sh.setName('申請概況');
    var v = exportSheetValues(rows);
    var n = v.header.length;
    sh.getRange(1, 1, 1, n).setValues([v.header]).setFontWeight('bold').setBackground('#eef1f5');
    if (v.values.length) {
      sh.getRange(2, 1, v.values.length, n).setValues(v.values).setVerticalAlignment('top');
      EXPORT_COLUMNS.forEach(function (c, i) {
        if (c[3] === 'time') sh.getRange(2, i + 1, v.values.length, 1).setNumberFormat('yyyy/mm/dd hh:mm');
        if (c[3] === 'date') sh.getRange(2, i + 1, v.values.length, 1).setNumberFormat('yyyy/mm/dd');
      });
      sh.getRange(2, 6, v.values.length, 1).setWrap(true);   // 品號可能有好幾行
    }
    EXPORT_COLUMNS.forEach(function (c, i) { sh.setColumnWidth(i + 1, c[2]); });
    sh.setFrozenRows(1);
    sh.getRange(1, 1, v.values.length + 1, n).createFilter();
    SpreadsheetApp.flush();
    var res = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx', {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) throw new Error('轉成 Excel 失敗（' + res.getResponseCode() + '）');
    folder.createFile(res.getBlob().setName(name + '.xlsx'));
  } finally {
    DriveApp.getFileById(ss.getId()).setTrashed(true);
  }
}

function getOrCreateFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/** ISO 時間 → 台灣時間 2026/12/01 14:05（台灣沒有日光節約時間，固定 +8 小時） */
function taipeiTime(iso) {
  if (!iso) return '';
  var t = Date.parse(iso);
  if (isNaN(t)) return String(iso);
  var d = new Date(t + 8 * 3600 * 1000).toISOString();
  return d.slice(0, 4) + '/' + d.slice(5, 7) + '/' + d.slice(8, 10) + ' ' + d.slice(11, 16);
}

/**
 * 把資料庫的原始資料轉成方便用 Excel 看的表：中文欄名、人員與部門換成名字、台灣時間、多選用「、」連接。
 * 回傳 [[檔名, 資料列], ...]。資料庫以後多了新欄位，會以原欄名附在最後，不會漏掉。
 */
function readableTables(t) {
  var people = {}, depts = {}, docs = {}, itemCount = {};
  (t.profiles || []).forEach(function (p) { people[p.id] = p.display_name; });
  (t.departments || []).forEach(function (d) { depts[d.id] = d.name; });
  (t.requests || []).forEach(function (r) { docs[r.id] = r.doc_no; });
  (t.request_items || []).forEach(function (i) { itemCount[i.request_id] = (itemCount[i.request_id] || 0) + 1; });
  var who = function (id) { return id ? people[id] || '（已刪除的帳號）' : ''; };
  var yn = function (v) { return v === true ? '是' : v === false ? '否' : ''; };
  var list = function (v) { return Array.isArray(v) ? v.join('、') : v == null ? '' : String(v); };
  var withOther = function (main, other) { return other ? list(main) + '（' + other + '）' : list(main); };
  var stage = function (n) { return n === 1 ? '第一關' : n === 2 ? '第二關' : n === 3 ? '發放' : n == null ? '' : String(n); };

  function table(rows, spec) {
    var used = {};
    spec.forEach(function (c) { (c[2] || [c[0]]).forEach(function (k) { used[k] = true; }); });
    return rows.map(function (r) {
      var out = {};
      spec.forEach(function (c) { out[c[1]] = c[3] ? c[3](r) : r[c[0]] == null ? '' : r[c[0]]; });
      Object.keys(r).forEach(function (k) { if (!used[k]) out[k] = r[k]; });
      return out;
    });
  }
  // 欄位規格：[主要欄位, 中文欄名, 用到的欄位（省略＝只有主要欄位）, 轉換函式]
  var trByReq = {};
  (t.request_test_reports || []).forEach(function (x) {
    (trByReq[x.request_id] = trByReq[x.request_id] || []).push(x.category + '：' + (x.source ? x.source + ' ' : '') + x.name);
  });
  var requests = table(t.requests || [], [
    ['doc_no', '單號'],
    ['created_at', '申請時間', null, function (r) { return taipeiTime(r.created_at); }],
    ['status', '狀態'],
    ['applicant_id', '申請人', null, function (r) { return who(r.applicant_id); }],
    ['department_id', '所屬部門', ['department_id', 'department_other'], function (r) { return r.department_other ? '其他：' + r.department_other : depts[r.department_id] || ''; }],
    ['data_types', '申請資料別', null, function (r) { return list(r.data_types); }],
    ['items', '產品明細'],
    ['id', '產品筆數', [], function (r) { return itemCount[r.id] || ''; }],
    ['material_note', '材質證明需求'],
    ['test_report_other', '測試報告', ['test_report_other'], function (r) { return (trByReq[r.id] || []).concat(r.test_report_other ? ['其他：' + r.test_report_other] : []).join('、'); }],
    ['purpose', '申請用途', ['purpose', 'purpose_other'], function (r) { return withOther(r.purpose, r.purpose_other); }],
    ['formats', '需求格式', ['formats', 'format_other'], function (r) { return withOther(r.formats, r.format_other); }],
    ['need_date', '需要日期'],
    ['is_external', '外部用途', null, function (r) { return yn(r.is_external); }],
    ['external_note', '外發對象／備註'],
    ['stage1_result', '第一關結果'],
    ['stage1_by', '第一關簽核人', null, function (r) { return who(r.stage1_by); }],
    ['stage1_at', '第一關時間', null, function (r) { return taipeiTime(r.stage1_at); }],
    ['stage1_reason', '第一關駁回原因'],
    ['stage2_result', '第二關結果'],
    ['stage2_by', '第二關簽核人', null, function (r) { return who(r.stage2_by); }],
    ['stage2_at', '第二關時間', null, function (r) { return taipeiTime(r.stage2_at); }],
    ['stage2_reason', '第二關駁回原因'],
    ['claimed_by', '認領文管', null, function (r) { return who(r.claimed_by); }],
    ['claimed_at', '認領時間', null, function (r) { return taipeiTime(r.claimed_at); }],
    ['delivery_method', '發放方式', ['delivery_method', 'delivery_method_other'], function (r) { return withOther(r.delivery_method, r.delivery_method_other); }],
    ['delivery_note', '發放連結／備註'],
    ['delivered_by', '發放人', null, function (r) { return who(r.delivered_by); }],
    ['delivered_at', '發放時間', null, function (r) { return taipeiTime(r.delivered_at); }],
    ['id', '系統編號'],
  ]);
  var items = table(t.request_items || [], [
    ['request_id', '單號', null, function (r) { return docs[r.request_id] || r.request_id; }],
    ['seq', '序號'],
    ['code', '品號'],
    ['name', '品名／規格'],
    ['note', '備註'],
    ['from_master', '來源', null, function (r) { return r.from_master ? '產品主檔' : '手動輸入'; }],
  ]);
  var events = table(t.request_events || [], [
    ['created_at', '時間', null, function (r) { return taipeiTime(r.created_at); }],
    ['request_id', '單號', null, function (r) { return docs[r.request_id] || r.request_id; }],
    ['action', '動作'],
    ['stage', '關卡', null, function (r) { return stage(r.stage); }],
    ['actor_id', '操作人', null, function (r) { return who(r.actor_id); }],
    ['note', '說明'],
    ['id', '紀錄編號'],
  ]);
  var profiles = table(t.profiles || [], [
    ['display_name', '名稱'],
    ['active', '已啟用', null, function (r) { return yn(r.active); }],
    ['is_admin', '系統管理員', null, function (r) { return yn(r.is_admin); }],
    ['is_issuer', '核發主管', null, function (r) { return yn(r.is_issuer); }],
    ['is_dcc', '文管', null, function (r) { return yn(r.is_dcc); }],
    ['away_until', '休假到', null, function (r) { return r.away_until === 'infinity' ? '直到關掉' : r.away_until || ''; }],
    ['created_at', '首次登入', null, function (r) { return taipeiTime(r.created_at); }],
    ['line_user_id', 'LINE 識別碼'],
    ['id', '系統編號'],
  ]);
  var departments = table(t.departments || [], [
    ['name', '部門'],
    ['manager_id', '部門主管', null, function (r) { return who(r.manager_id); }],
    ['active', '啟用', null, function (r) { return yn(r.active); }],
    ['sort_order', '排序'],
    ['id', '部門編號'],
  ]);
  var products = table(t.products || [], [
    ['code', '品號'],
    ['name', '品名'],
    ['spec', '規格'],
    ['category', '產品分類'],
    ['category_name', '類別名稱'],
    ['active', '啟用', null, function (r) { return yn(r.active); }],
    ['updated_at', '最後更新', null, function (r) { return taipeiTime(r.updated_at); }],
  ]);
  var reportList = table(t.test_reports || [], [
    ['category', '架體'], ['name', '報告名稱'], ['test_date', '試驗日期'], ['source', '試驗單位'],
    ['dia', '管徑'], ['sizes', '尺寸（長×寬 m）', null, function (r) { return list(r.sizes); }], ['height', '高度 m'],
    ['material', '材質'], ['variants', '樣式', null, function (r) { return list(r.variants); }],
    ['files', '檔案（相對於報告資料夾）', null, function (r) { return (r.files || []).map(function (f) { return f.label + '：' + f.rel_path; }).join('\n'); }],
    ['path', '資料夾路徑（手動建立）'], ['note', '備註'],
    ['active', '啟用', null, function (r) { return yn(r.active); }], ['sort_order', '排序'],
    ['updated_at', '最後更新', null, function (r) { return taipeiTime(r.updated_at); }], ['id', '報告編號'],
  ]);
  var out = [['申請單', requests], ['逐筆品項', items], ['簽核紀錄', events], ['帳號', profiles], ['部門', departments], ['產品主檔', products],
    ['測試報告清單', reportList]];
  // 開發確認（有資料才加）：完整內容在完整備份.json；這裡是給人看的總表
  if (t.dev_cases && t.dev_cases.length) {
    out.push(['開發案', table(t.dev_cases, [
      ['case_no', '單號'], ['status', '狀態'], ['rev', '版次'], ['sample_name', '樣品名稱'],
      ['sales_id', '業務', null, function (r) { return who(r.sales_id); }],
      ['supervisor_id', '主管', null, function (r) { return who(r.supervisor_id); }],
      ['created_by', '建案人', null, function (r) { return who(r.created_by); }],
      ['customer', '客戶名稱'], ['project', '工程名稱'], ['qty', '預計數量'], ['use_date', '預計使用（出貨）時間'], ['drawing_no', '圖號'],
      ['created_at', '建案時間', null, function (r) { return taipeiTime(r.created_at); }],
      ['closed_at', '結案時間', null, function (r) { return taipeiTime(r.closed_at); }],
      ['archived_at', '封存時間', null, function (r) { return taipeiTime(r.archived_at); }],
    ])]);
  }
  return out;
}

/** 轉成 CSV：欄位取所有資料列出現過的欄位；陣列、物件轉成文字；開頭是 = + - @ 的加上 ' 避免被 Excel 當成公式 */
function toCsv(rows) {
  var cols = [];
  rows.forEach(function (r) {
    Object.keys(r).forEach(function (k) { if (cols.indexOf(k) === -1) cols.push(k); });
  });
  function cell(v) {
    if (v === null || v === undefined) return '';
    var s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  var lines = [cols.map(cell).join(',')];
  rows.forEach(function (r) { lines.push(cols.map(function (c) { return cell(r[c]); }).join(',')); });
  return lines.join('\r\n') + '\r\n';
}

/** SHA-256（位元組陣列 → 64 個小寫十六進位字元；Apps Script 的位元組是 -128～127） */
function sha256Hex(bytes) {
  var d = typeof Utilities !== 'undefined' ? Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)
    : Array.prototype.slice.call(require('crypto').createHash('sha256').update(Buffer.from(bytes.map(function (b) { return b & 255; }))).digest());
  return d.map(function (b) { var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
}

/** 封存檔名：DEV-20261101-001_已簽認_示範輔助桿.pdf、DEV-20261101-001_圖面_版次1.pdf
 *  多個品項：DEV-20261101-001_圖面2_示範插銷座B_版次1.pdf（去掉檔名不能用的字元） */
function devArchiveNames(it, drawings) {
  var clean = function (s) { return String(s || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60); };
  var extOf = function (n) { return (/\.(pdf|png|jpe?g)$/i.exec(n || '') || ['', 'pdf'])[1].toLowerCase(); };
  drawings = drawings || [{ item_no: 1, name: it.drawing_name }];
  var names = drawings.map(function (d) {
    return drawings.length > 1
      ? it.case_no + '_圖面' + d.item_no + '_' + clean(d.sample_name) + '_版次' + it.rev + '.' + extOf(d.name)
      : it.case_no + '_圖面_版次' + it.rev + '.' + extOf(d.name);
  });
  return { pdf: it.case_no + '_' + clean(it.status) + '_' + clean(it.sample_name) + '.pdf', drawing: names[0], drawings: names };
}

/** 要刪除的備份資料夾：超過 keepDays 天、而且不是「每月 1 號且在 keepMonths 個月內」的 */
function foldersToDelete(names, today, keepDays, keepMonths) {
  var t = Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10));
  var monthIndex = +today.slice(0, 4) * 12 + (+today.slice(5, 7) - 1);
  return names.filter(function (n) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(n);
    if (!m) return false;   // 不是備份資料夾，不動
    var age = Math.round((t - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000);
    if (age < keepDays) return false;
    if (m[3] === '01' && monthIndex - (+m[1] * 12 + (+m[2] - 1)) < keepMonths) return false;
    return true;
  });
}

if (typeof module !== 'undefined') module.exports = { sha256Hex: sha256Hex, devArchiveNames: devArchiveNames, toCsv: toCsv, foldersToDelete: foldersToDelete, readableTables: readableTables, taipeiTime: taipeiTime, exportSheetValues: exportSheetValues, EXPORT_COLUMNS: EXPORT_COLUMNS };
