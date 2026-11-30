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
  var onInstallable = [];
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferred = e;
    onInstallable.forEach(function (fn) { fn(); });
  });
  var onInstalled = [];
  window.addEventListener("appinstalled", function () {
    deferred = null;
    onInstalled.forEach(function (fn) { fn(); });
  });

  var foot = document.getElementById("app-foot");
  var openBtn = document.getElementById("install-open");
  if (!foot || !openBtn) return;

  var ua = navigator.userAgent;
  var inLine = /\bLine\//i.test(ua);
  var ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var android = /Android/i.test(ua);
  var samsung = /SamsungBrowser/i.test(ua);
  var mobile = inLine || ios || android || (window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
  if (window.DrawingAuth.isStandalone()) return;
  if (window.DrawingAuth.isInstallLanding()) { showLanding(); return; }
  if (!mobile) return;
  // 帳號開通後才顯示（待啟用的人還不能使用，先不引導加到主畫面）
  document.addEventListener("drawing:profile", function (e) {
    openBtn.hidden = !(e.detail && e.detail.active);
  });

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function addStepText() {
    if (ios) return "在 Safari 按下方的「分享」按鈕，往下找「加入主畫面」，再按「新增」。";
    if (samsung) return "在 Samsung 網際網路按下方的選單「≡」，選「新增頁面至」→「主畫面」。";
    if (android && inLine) return "在瀏覽器的選單裡選「安裝應用程式」或「加到主畫面」（Chrome 在右上角「⋮」；Samsung 網際網路在下方「≡」→「新增頁面至」→「主畫面」）。";
    if (android) return "在 Chrome 按右上角「⋮」，選「安裝應用程式」或「加到主畫面」。";
    return "在瀏覽器的選單裡選「加到主畫面」或「安裝應用程式」。";
  }

  // 從 LINE 用瀏覽器打開後的說明頁（不要求登入）
  function showLanding() {
    var wrap = el("div", "app-login install-landing");
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-labelledby", "landing-title");
    var card = el("div", "app-login-card");
    var icon = el("img", "app-login-icon");
    icon.src = "icon.svg"; icon.alt = ""; icon.width = 56; icon.height = 56;
    card.appendChild(icon);
    var title = el("h2", "app-login-title", "加到主畫面");
    title.id = "landing-title";
    card.appendChild(title);
    card.appendChild(el("p", "app-login-sub", "已經用瀏覽器打開了。把本頁加入主畫面，再從主畫面的「圖面申請」圖示打開，輸入剛才在 LINE 取得的登入碼。"));
    var install = el("button", "primary app-login-line install-now", "安裝到主畫面");
    install.type = "button";
    install.hidden = true;
    install.addEventListener("click", async function () {
      var ev = deferred;
      if (!ev) return;
      deferred = null;
      install.hidden = true;
      ev.prompt();
      try { await ev.userChoice; } catch (e) { /* 忽略 */ }
    });
    card.appendChild(install);
    var how = el("p", "install-landing-step", addStepText());
    card.appendChild(how);
    var done = el("p", "install-landing-done", "已加入主畫面。請關掉瀏覽器，從主畫面的「圖面申請」打開。");
    done.hidden = true;
    card.appendChild(done);
    var skip = el("a", "install-landing-skip", "不加入，直接在瀏覽器使用");
    skip.href = location.pathname + location.hash;
    card.appendChild(skip);
    wrap.appendChild(card);
    document.body.appendChild(wrap);
    document.documentElement.classList.add("sheet-open");

    function showInstall() { if (deferred) { install.hidden = false; how.hidden = true; } }
    showInstall();
    onInstallable.push(showInstall);
    onInstalled.push(function () { install.hidden = true; how.hidden = true; done.hidden = false; });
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
        var url = location.origin + location.pathname + "?install=1";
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
