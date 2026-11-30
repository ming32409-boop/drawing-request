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
 *   - 完整備份.json：全部資料，還原時用
 *   - 申請單.csv、逐筆品項.csv、簽核紀錄.csv、帳號.csv、部門.csv、產品主檔.csv：用 Excel 打開查看
 *   - 摘要.txt：各表筆數
 * 保留最近 60 天；另外每個月 1 號的備份保留 24 個月。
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

var TABLES = [
  ['requests', '申請單'],
  ['request_items', '逐筆品項'],
  ['request_events', '簽核紀錄'],
  ['profiles', '帳號'],
  ['departments', '部門'],
  ['products', '產品主檔'],
];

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
    var summary = ['圖面資料申請 備份', '產生時間：' + Utilities.formatDate(new Date(data.generated_at), TZ, 'yyyy-MM-dd HH:mm:ss'), ''];
    TABLES.forEach(function (t) {
      var rows = (data.tables && data.tables[t[0]]) || [];
      folder.createFile(Utilities.newBlob('﻿' + toCsv(rows), 'text/csv', t[1] + '.csv'));
      summary.push(t[1] + '：' + rows.length + ' 筆');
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
  } catch (err) {
    var to = Session.getEffectiveUser().getEmail();
    if (to) MailApp.sendEmail(to, '圖面資料申請：自動備份失敗', '今天的自動備份沒有完成：\n\n' + err.message +
      '\n\n請打開 Apps Script 專案手動執行 backupNow 看看；若是備份碼錯誤，請到系統「管理設定 → 系統」重新產生並更新指令碼屬性。');
    throw err;
  }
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

function getOrCreateFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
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

if (typeof module !== 'undefined') module.exports = { toCsv: toCsv, foldersToDelete: foldersToDelete };
