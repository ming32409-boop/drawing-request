// 手機主畫面 App（PWA）：註冊 service worker，以及「加到手機主畫面」的引導
// - LINE 裡不能直接加到主畫面：先取得登入碼，再用 Safari／Chrome 打開本頁加入。
// - Android Chrome 支援安裝提示時，直接顯示「安裝」按鈕。
// - 從主畫面打開時（獨立視窗）不顯示引導。
(function () {
  "use strict";
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function (e) { console.warn("service worker", e); });
    });
  }

  var deferred = null;   // Android Chrome 的安裝提示
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferred = e;
  });
  window.addEventListener("appinstalled", function () { deferred = null; });

  var foot = document.getElementById("app-foot");
  var openBtn = document.getElementById("install-open");
  if (!foot || !openBtn) return;

  var ua = navigator.userAgent;
  var inLine = /\bLine\//i.test(ua);
  var ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var android = /Android/i.test(ua);
  var mobile = inLine || ios || android || (window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  if (window.DrawingAuth.isStandalone() || !mobile) return;
  foot.hidden = false;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function addStepText() {
    if (ios) return "在 Safari 按下方的「分享」按鈕，往下找「加入主畫面」，再按「新增」。";
    if (android) return "在 Chrome 按右上角「⋮」，選「安裝應用程式」或「加到主畫面」。";
    return "在瀏覽器的選單裡選「加到主畫面」或「安裝應用程式」。";
  }

  // 取得登入碼：顯示 8 碼與複製按鈕
  function codeBlock() {
    var box = el("div", "install-code");
    var btn = el("button", "secondary install-code-btn", "取得登入碼");
    btn.type = "button";
    var out = el("div", "install-code-out");
    out.hidden = true;
    out.setAttribute("aria-live", "polite");
    btn.addEventListener("click", async function () {
      btn.disabled = true;
      btn.textContent = "取得中…";
      var r = await window.DrawingAuth.client.rpc("create_login_code");
      btn.disabled = false;
      out.hidden = false;
      out.textContent = "";
      if (r.error) {
        btn.textContent = "取得登入碼";
        out.appendChild(el("p", "install-code-error", window.Common.describeError(r.error)));
        return;
      }
      btn.textContent = "重新取得";
      var code = r.data.code.slice(0, 4) + "-" + r.data.code.slice(4);
      var row = el("div", "install-code-row");
      row.appendChild(el("span", "install-code-value", code));
      row.appendChild(window.Common.copyButton(code, "複製"));
      out.appendChild(row);
      var until = new Date(r.data.expires_at);
      var hm = String(until.getHours()).padStart(2, "0") + ":" + String(until.getMinutes()).padStart(2, "0");
      out.appendChild(el("p", "install-code-note", "10 分鐘內有效（到 " + hm + "），只能用一次。重新取得後，舊的碼就不能用。"));
    });
    box.appendChild(btn);
    box.appendChild(out);
    return box;
  }

  function step(list, text, extra) {
    var li = el("li");
    li.appendChild(el("p", "install-step-text", text));
    if (extra) li.appendChild(extra);
    list.appendChild(li);
  }

  function openSheet() {
    var back = el("div", "sheet-backdrop install-backdrop");
    var sheet = el("div", "sheet install-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-labelledby", "install-title");
    var title = el("h3", "sheet-title", "加到手機主畫面");
    title.id = "install-title";
    sheet.appendChild(title);
    sheet.appendChild(el("p", "sheet-body", "加入後，點主畫面的「圖面申請」圖示就能直接打開，不用每次從 LINE 進來。簽核通知一樣會在 LINE 收到。"));
    var list = el("ol", "install-steps");

    if (inLine) {
      step(list, "先取得登入碼（主畫面 App 第一次打開時要用）。", codeBlock());
      var openExt = el("button", "primary install-open-ext", ios ? "用 Safari 打開" : "用瀏覽器打開");
      openExt.type = "button";
      openExt.addEventListener("click", function () {
        var url = location.origin + location.pathname;
        try {
          liff.openWindow({ url: url, external: true });
        } catch (e) {
          window.Common.copyText(url);
          openExt.textContent = "已複製網址，請貼到瀏覽器";
        }
      });
      step(list, "用手機的瀏覽器打開本頁。", openExt);
      step(list, addStepText());
      step(list, "打開主畫面的「圖面申請」，輸入剛才的登入碼。");
    } else {
      if (deferred) {
        var install = el("button", "primary install-now", "安裝到主畫面");
        install.type = "button";
        install.addEventListener("click", async function () {
          var ev = deferred;
          deferred = null;
          ev.prompt();
          var choice = await ev.userChoice;
          if (choice && choice.outcome === "accepted") close();
        });
        step(list, "按下面的按鈕，再按「安裝」。", install);
      } else {
        step(list, addStepText());
      }
      step(list, "打開主畫面的「圖面申請」。如果要求登入，可以用 LINE 登入，或輸入登入碼：", codeBlock());
    }
    sheet.appendChild(list);

    var actions = el("div", "install-actions");
    var closeBtn = el("button", "secondary", "關閉");
    closeBtn.type = "button";
    actions.appendChild(closeBtn);
    sheet.appendChild(actions);
    back.appendChild(sheet);
    document.body.appendChild(back);
    document.documentElement.classList.add("sheet-open");
    closeBtn.focus();

    function onKey(e) { if (e.key === "Escape") close(); }
    function close() {
      back.remove();
      document.documentElement.classList.remove("sheet-open");
      document.removeEventListener("keydown", onKey, true);
      openBtn.focus();
    }
    closeBtn.addEventListener("click", close);
    back.addEventListener("click", function (e) { if (e.target === back) close(); });
    document.addEventListener("keydown", onKey, true);
  }

  openBtn.addEventListener("click", openSheet);
})();
