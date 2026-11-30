// 測試期的支援工具（兩個頁面共用）
// 1. 自動記錄錯誤：畫面顯示錯誤（伺服器拒絕、連線失敗）或程式出錯時，記到資料庫給系統管理員看。
//    只記錯誤訊息、版本、頁面、裝置；不記表單內容。同一個訊息 1 分鐘內只記一次。
// 2. 回報問題：頁尾按鈕，自動附上版本、帳號、畫面、單號、裝置、最近的錯誤，複製後貼到測試群組。
// 3. 新版提示：離開超過 1 分鐘再回來（或開著每 30 分鐘）檢查網站版本，有新版就在下方提示更新。
(function () {
  "use strict";
  var C = window.Common;
  var page = /dashboard\.html$/.test(location.pathname) ? "dashboard" : "index";
  var recent = [];          // 最近的錯誤 { text, at }（回報問題時附上）
  var lastLogged = {};      // 訊息 → 上次記錄時間
  var loggedCount = 0;

  // ---------- 裝置與開啟方式 ----------
  function deviceName(ua) {
    var m;
    if ((m = ua.match(/iPhone OS (\d+)[_.](\d+)/))) return "iPhone・iOS " + m[1] + "." + m[2];
    if ((m = ua.match(/iPad.*? OS (\d+)[_.](\d+)/))) return "iPad・iPadOS " + m[1] + "." + m[2];
    if ((m = ua.match(/Android (\d+(?:\.\d+)?)(?:;\s*([^;)]+))?/))) {
      var model = (m[2] || "").replace(/\s*Build\/.*$/, "").trim();
      return "Android " + m[1] + (model && model !== "K" && !/^wv$/i.test(model) ? "・" + model : "");
    }
    if (/Macintosh/.test(ua)) return navigator.maxTouchPoints > 1 ? "iPad" : "Mac";
    if (/Windows/.test(ua)) return "Windows 電腦";
    return "其他裝置";
  }
  function openedWith(ua) {
    var m = ua.match(/\bLine\/([\d.]+)/i);
    if (m) return "LINE " + m[1];
    if (window.DrawingAuth && window.DrawingAuth.isStandalone()) return "主畫面 App";
    if (/SamsungBrowser/i.test(ua)) return "Samsung 網際網路";
    if (/Edg\//.test(ua)) return "Edge";
    if (/CriOS|Chrome\//.test(ua)) return "Chrome";
    if (/Firefox|FxiOS/.test(ua)) return "Firefox";
    if (/Safari/.test(ua)) return "Safari";
    return "瀏覽器";
  }
  function currentView() {
    if (page === "dashboard") return "管理看板";
    if (document.querySelector(".app-login")) return "主畫面 App 登入畫面";
    var a = document.querySelector("#tabs:not([hidden]) a.active");
    if (!a) return "登入／開始畫面";
    return (a.firstChild && a.firstChild.textContent || a.textContent).trim();
  }
  function openDocs() {
    var docs = [];
    document.querySelectorAll(".request-item[data-doc]").forEach(function (li) {
      if (li.offsetParent === null) return;
      if (li.classList.contains("spotlight") || li.querySelector('[aria-expanded="true"]')) docs.push(li.dataset.doc);
    });
    return docs.slice(0, 3);
  }
  function hm(d) {
    try {
      return new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
    } catch (e) {
      return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
    }
  }

  // ---------- 1. 自動記錄錯誤 ----------
  function logError(text, detail) {
    text = String(text || "").trim();
    if (!text) return;
    var now = Date.now();
    recent.unshift({ text: text, at: new Date(now) });
    recent.length = Math.min(recent.length, 3);
    if (lastLogged[text] && now - lastLogged[text] < 60 * 1000) return;
    if (loggedCount >= 20) return;   // 同一次開啟最多記 20 筆
    lastLogged[text] = now;
    loggedCount++;
    var auth = window.DrawingAuth;
    if (!auth || !auth.client) return;
    try {
      auth.client.rpc("log_client_error", {
        p_message: text,
        p_detail: detail ? String(detail).slice(0, 2000) : null,
        p_version: C.version || null,
        p_page: page,
        p_view: currentView(),
        p_user_agent: navigator.userAgent.slice(0, 300),
      }).then(function () {}, function () {});
    } catch (e) { /* 記錄失敗不影響使用 */ }
  }

  // 畫面上的錯誤訊息都經過 describeError 轉成中文：在這裡順便記錄
  var describe = C.describeError;
  C.describeError = function (error) {
    var text = describe.call(C, error);
    var raw = error && (error.message || error.code) ? [error.code, error.message, error.details, error.hint].filter(Boolean).join(" | ") : "";
    logError(text, raw && raw !== text ? raw : null);
    return text;
  };
  window.addEventListener("error", function (e) {
    if (!e.message) return;   // 圖片等資源載入失敗不記
    logError("程式錯誤：" + e.message, (e.filename || "") + ":" + (e.lineno || "") + ":" + (e.colno || "") +
      (e.error && e.error.stack ? "\n" + e.error.stack : ""));
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason || {};
    logError("程式錯誤：" + (r.message || String(r)), r.stack || null);
  });

  // ---------- 2. 回報問題 ----------
  function reportText(what) {
    var who = (document.getElementById("who") || {}).textContent || "";
    var docs = openDocs();
    var lines = [
      "【圖面申請 問題回報】",
      "發生什麼事：" + (what.trim() || "（未填寫）"),
      "版本：v" + (C.version || "?"),
      "帳號：" + (who.trim() || "（未登入）"),
      "畫面：" + currentView(),
    ];
    if (docs.length) lines.push("單號：" + docs.join("、"));
    lines.push("裝置：" + deviceName(navigator.userAgent));
    lines.push("開啟方式：" + openedWith(navigator.userAgent));
    lines.push("時間：" + C.formatTime(new Date().toISOString()));
    if (recent.length) lines.push("最近的錯誤：" + recent.map(function (r) { return r.text + "（" + hm(r.at) + "）"; }).join("；"));
    return lines.join("\n");
  }

  function openReport(opener) {
    var back = C.el("div", "sheet-backdrop report-backdrop");
    var sheet = C.el("div", "sheet report-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-labelledby", "report-title");
    var title = C.el("h3", "sheet-title", "回報問題");
    title.id = "report-title";
    sheet.appendChild(title);
    sheet.appendChild(C.el("p", "sheet-body", "寫下發生什麼事，按「複製」後貼到測試群組，有截圖更好。下面的資訊會自動附上。"));
    var label = C.el("label", "visually-hidden", "發生什麼事");
    label.setAttribute("for", "report-what");
    sheet.appendChild(label);
    var what = C.el("textarea", "report-what");
    what.id = "report-what";
    what.rows = 3;
    what.placeholder = "例如：按「核准」後一直轉圈圈";
    sheet.appendChild(what);
    var pre = C.el("pre", "report-preview");
    pre.setAttribute("aria-label", "會附上的資訊");
    function refresh() { pre.textContent = reportText(what.value).split("\n").slice(2).join("\n"); }
    refresh();
    what.addEventListener("input", refresh);
    sheet.appendChild(pre);
    var actions = C.el("div", "sheet-actions");
    var cancel = C.el("button", "secondary", "關閉");
    cancel.type = "button";
    var copy = C.el("button", "primary report-copy", "複製內容");
    copy.type = "button";
    actions.appendChild(cancel);
    actions.appendChild(copy);
    sheet.appendChild(actions);
    var status = C.el("p", "report-status");
    status.setAttribute("aria-live", "polite");
    sheet.appendChild(status);
    back.appendChild(sheet);
    document.body.appendChild(back);
    document.documentElement.classList.add("sheet-open");
    what.focus();

    copy.addEventListener("click", async function () {
      var ok = await C.copyText(reportText(what.value));
      copy.textContent = ok ? "已複製" : "複製內容";
      status.textContent = ok ? "已複製，請到測試群組貼上。" : "無法自動複製，請長按上方文字選取後複製。";
    });
    function close() {
      back.remove();
      document.documentElement.classList.remove("sheet-open");
      document.removeEventListener("keydown", onKey, true);
      if (opener) opener.focus();
    }
    function onKey(e) { if (e.key === "Escape") close(); }
    cancel.addEventListener("click", close);
    back.addEventListener("click", function (e) { if (e.target === back) close(); });
    document.addEventListener("keydown", onKey, true);
  }

  var reportBtn = document.getElementById("report-open");
  if (reportBtn) reportBtn.addEventListener("click", function () { openReport(reportBtn); });

  // ---------- 3. 新版提示 ----------
  var toast = null;
  async function checkVersion() {
    if (!C.version || toast) return;
    try {
      var res = await fetch(location.pathname + "?check=" + Date.now(), { cache: "no-store" });
      if (!res.ok) return;
      var m = (await res.text()).match(/common\.js\?v=(\d+)/);
      if (m && Number(m[1]) > Number(C.version)) showUpdate(m[1]);
    } catch (e) { /* 沒網路：下次再檢查 */ }
  }
  function showUpdate(v) {
    toast = C.el("div", "update-toast");
    toast.setAttribute("role", "status");
    var text = C.el("span", "update-text", "有新版本 v" + v + "，更新後畫面會重新載入。");
    var btn = C.el("button", "primary small update-now", "更新");
    btn.type = "button";
    btn.addEventListener("click", function () { location.reload(); });
    toast.appendChild(text);
    toast.appendChild(btn);
    document.body.appendChild(toast);
  }
  C.onReturn(checkVersion, 60 * 1000);
  setInterval(function () { if (document.visibilityState === "visible") checkVersion(); }, 30 * 60 * 1000);

  window.Support = { deviceName: deviceName, checkVersion: checkVersion, logError: logError };
})();
