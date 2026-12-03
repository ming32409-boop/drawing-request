// 進入點：登入 → 讀取帳號 → 顯示對應頁面
(function () {
  "use strict";
  var C = window.Common;
  var statusEl = document.getElementById("status");
  var retryBtn = document.getElementById("retry-btn");
  var views = { status: "view-status", new: "view-new", mine: "view-mine", review: "view-review", issue: "view-issue", search: "view-search", admin: "view-admin", dev: "view-dev" };
  var ready = false;
  var current = "status";   // 目前顯示的分頁
  var authFailed = false;   // 這次失敗是不是登入本身的問題（重新登入時才需要清掉登入）

  function showView(name) {
    current = name;
    Object.keys(views).forEach(function (k) {
      document.getElementById(views[k]).hidden = k !== name;
    });
    document.querySelectorAll("#tabs a").forEach(function (a) {
      a.classList.toggle("active", a.dataset.tab === name);
      if (a.dataset.tab === name) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    updateTabsOverflow();
    if (name === "mine") window.MyRequests.load();
    if (name === "review") window.ReviewQueue.load();
    if (name === "issue") window.IssueQueue.load();
    if (name === "search") window.SearchPanel.load();
    if (name === "admin") window.AdminPanel.load();
  }

  // 分頁太多、手機放不下時：右邊淡出提示可以左右滑，並把目前的分頁捲進畫面
  function updateTabsOverflow() {
    var tabs = document.getElementById("tabs");
    if (tabs.hidden) return;
    var more = tabs.scrollWidth > tabs.clientWidth + 1;
    tabs.classList.toggle("more", more && tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 4);
    var active = tabs.querySelector("a.active");
    if (more && active) {
      var l = active.offsetLeft, r = l + active.offsetWidth;
      if (l < tabs.scrollLeft || r > tabs.scrollLeft + tabs.clientWidth) tabs.scrollLeft = r - tabs.clientWidth + 24;
    }
  }
  document.getElementById("tabs").addEventListener("scroll", function () {
    var tabs = this;
    tabs.classList.toggle("more", tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 4);
  }, { passive: true });
  window.addEventListener("resize", updateTabsOverflow);

  function route() {
    if (!ready) return;
    var tab = location.hash.replace("#", "");
    // 開發確認：#dev、#dev/all、#dev/new、#dev/c/單號（畫面由 dev.js 處理）
    if (/^dev(\/|$)/.test(tab)) {
      if (!window.DevPanel.canDev()) { showView("new"); return; }
      showView("dev");
      window.DevPanel.show(tab.replace(/^dev\/?/, ""));
      return;
    }
    if (tab === "review" && !window.ReviewQueue.canReview()) tab = "new";
    if (tab === "issue" && !window.IssueQueue.canIssue()) tab = "new";
    if (tab === "search" && !window.SearchPanel.canSearch()) tab = "new";
    if (tab === "admin" && !window.AdminPanel.canAdmin()) tab = "new";
    showView(views[tab] && tab !== "status" ? tab : "new");
  }

  // LINE 通知的連結會帶 ?tab=review&doc=單號 等參數：轉成頁面內的分頁，並記下要捲到哪張單
  function applyTabParam() {
    var params = new URLSearchParams(location.search);
    var tab = params.get("tab");
    if (!tab) return;
    var doc = params.get("doc");
    if (doc && /^DOC-\d{8}-\d{3,}$/.test(doc)) C.setPendingDoc(tab, doc);
    // 開發確認的通知：?tab=dev&case=DEV-… 直接打開那個開發案
    var devCase = params.get("case");
    if (tab === "dev" && devCase && /^DEV-\d{8}-\d{3,}$/.test(devCase)) tab = "dev/c/" + devCase;
    params.delete("tab");
    params.delete("doc");
    params.delete("case");
    var qs = params.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + "#" + tab);
  }

  async function main() {
    showView("status");
    C.showMessage(statusEl, "info loading", "登入中…");
    retryBtn.hidden = true;
    try {
      var session = await window.DrawingAuth.signIn();
      applyTabParam();
      var client = session.client;
      var me = await client.from("profiles")
        .select("id, display_name, is_admin, is_issuer, is_dcc, is_dev, is_dev_approver, is_chairman, active, away_until")
        .eq("id", session.user.id).single();
      if (me.error) throw me.error;
      document.getElementById("who").textContent = me.data.display_name;
      document.getElementById("dash-link").hidden =
        !(me.data.active && (me.data.is_admin || me.data.is_issuer || me.data.is_dcc));

      // 讓其他元件（加到手機主畫面）知道帳號狀態
      document.dispatchEvent(new CustomEvent("drawing:profile", { detail: me.data }));
      if (!me.data.active) {
        C.showMessage(statusEl, "info", "登入成功：" + me.data.display_name + "（待啟用）");
        document.getElementById("pending-hint").hidden = false;
        C.triggerNotify();   // 送出「新帳號待啟用」通知給系統管理員（登入時已排入待發清單）
        return;
      }

      var depts = await client.from("departments").select("id, name, manager_id")
        .eq("active", true).order("sort_order").order("id");
      if (depts.error) throw depts.error;
      var managed = depts.data.filter(function (d) { return d.manager_id === me.data.id; })
        .map(function (d) { return d.id; });
      // 開發部主管也能看管理看板（開發確認）
      if (depts.data.some(function (d) { return d.name === "開發部" && d.manager_id === me.data.id; })) document.getElementById("dash-link").hidden = false;

      var ctx = { client: client, profile: me.data, departments: depts.data, managedDepartmentIds: managed };
      window.RequestForm.init(ctx);
      window.MyRequests.init(Object.assign({}, ctx, {
        // 複製內容重新申請：切到「新增申請」並帶入內容
        onCopy: function (r) {
          location.hash = "#new";
          showView("new");
          window.RequestForm.prefill(r);
        },
      }));
      window.ReviewQueue.init(ctx);
      window.IssueQueue.init(ctx);
      window.SearchPanel.init(ctx);
      window.AdminPanel.init(ctx);
      // 開發確認：先讀一次清單決定要不要顯示分頁（失敗不影響申請頁）
      await window.DevPanel.init(ctx);

      document.getElementById("tabs").hidden = false;
      ready = true;
      route();
      offerBadge();
    } catch (err) {
      console.error(err);
      var why = C.describeError(err);
      authFailed = /登入|JWT|token/i.test(why + " " + (err && err.message || ""));
      C.showMessage(statusEl, "error", "登入失敗：" + why);
      retryBtn.hidden = false;
    }
  }

  // iPhone 主畫面 App：要先允許通知，App 圖示才會顯示待辦數字。只問一次，可以選「不用了」。
  // 通知照舊用 LINE 傳，這裡只是讓圖示能顯示數字。
  function offerBadge() {
    var nav = window.navigator, ua = nav.userAgent;
    var ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1);
    if (!ios || !nav.setAppBadge || !("Notification" in window) || window.Notification.permission !== "default") return;
    if (!window.DrawingAuth.isStandalone() || C.store.get("badge-offer-done")) return;
    var box = C.el("div", "badge-offer");
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", "App 圖示數字");
    var text = C.el("div", "badge-offer-text");
    text.appendChild(C.el("p", "badge-offer-title", "讓 App 圖示顯示待辦數字？"));
    text.appendChild(C.el("p", "badge-offer-sub", "iPhone 會先詢問是否允許通知，請按「允許」。通知一樣用 LINE 傳送，不會多收訊息。"));
    box.appendChild(text);
    var actions = C.el("div", "badge-offer-actions");
    var yes = C.el("button", "primary small", "開啟");
    var no = C.el("button", "secondary small", "不用了");
    yes.type = no.type = "button";
    actions.appendChild(yes);
    actions.appendChild(no);
    box.appendChild(actions);
    function done() { C.store.set("badge-offer-done", true); box.remove(); }
    yes.addEventListener("click", async function () {
      yes.disabled = no.disabled = true;
      try { await window.Notification.requestPermission(); } catch (e) { /* 使用者關掉視窗 */ }
      done();
      C.refreshBadge();
    });
    no.addEventListener("click", done);
    var main = document.querySelector("main");
    main.insertBefore(box, main.firstChild);
  }

  // 切到別的 App 超過 1 分鐘再回來：重新載入目前分頁與待辦數字（主畫面 App 不會自己重新整理）。
  // 正在填寫的卡片（駁回原因、發放方式）不重新載入，免得內容被清掉。
  function busy(viewId) {
    var view = document.getElementById(viewId);
    return Array.prototype.some.call(view.querySelectorAll(".request-item textarea, .request-item input, .request-item select"), function (f) {
      return f === document.activeElement || (f.type !== "checkbox" && f.type !== "radio" && f.value);
    });
  }
  function refreshOnReturn() {
    if (!ready) return;
    if (window.ReviewQueue.canReview() && !busy("view-review")) window.ReviewQueue.load();
    if (window.IssueQueue.canIssue() && !busy("view-issue")) window.IssueQueue.load();
    if (window.AdminPanel.canAdmin()) window.AdminPanel.load();
    if (current === "mine") window.MyRequests.load();
    else window.MyRequests.checkUpdates();
    if (current === "search") window.SearchPanel.load();
    if (current === "dev") window.DevPanel.refresh();
    else window.DevPanel.refreshCount();
  }
  C.onReturn(refreshOnReturn, 60 * 1000);

  window.addEventListener("hashchange", route);
  retryBtn.addEventListener("click", async function () {
    // 主畫面 App 用登入碼登入：只是網路不穩時不要清掉登入，免得要重新取得登入碼
    if (authFailed || !window.DrawingAuth.isStandalone()) await window.DrawingAuth.signOut();
    main();
  });
  main();
})();
