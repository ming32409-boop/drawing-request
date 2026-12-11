// LINE 登入 → Supabase 登入（所有頁面共用）
// 用法：const { client, user } = await window.DrawingAuth.signIn();
//
// 兩種環境：
//   - LINE 裡（或一般瀏覽器）：用 LIFF 取得 LINE 身分，換成 Supabase 登入。
//   - 手機主畫面 App（PWA）：和 LINE 是分開的環境。已登入過就直接使用；
//     還沒登入時顯示登入畫面，可「用 LINE 登入」，或輸入在 LINE 裡取得的一次性登入碼。
(function () {
  "use strict";
  var cfg = window.APP_CONFIG;
  var SUB_KEY = "drawing-line-sub";

  var client = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "drawing-auth" },
  });

  // 從主畫面圖示打開（獨立視窗，沒有瀏覽器網址列）
  function isStandalone() {
    return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true;
  }

  async function post(body) {
    var res = await fetch(cfg.supabaseUrl + "/functions/v1/line-login", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: cfg.supabaseKey },
      body: JSON.stringify(body),
    });
    var data = {};
    try { data = await res.json(); } catch (e) { /* 忽略 */ }
    if (!res.ok) {
      var err = new Error(data.error || "登入失敗（" + res.status + "）");
      err.code = data.code;
      throw err;
    }
    return data;
  }

  async function useTokens(tokens) {
    var result = await client.auth.setSession({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
    });
    if (result.error) throw result.error;
    return { client: client, user: result.data.user };
  }

  // LIFF 已登入：確認是同一個 LINE 帳號，必要時換一次 Supabase 登入
  async function lineSession() {
    var decoded = liff.getDecodedIDToken();
    var sub = decoded && decoded.sub;

    // 已有 Supabase 登入，且是同一個 LINE 帳號：直接使用
    var current = (await client.auth.getSession()).data.session;
    if (current && sub && localStorage.getItem(SUB_KEY) === sub) {
      return { client: client, user: current.user };
    }

    var idToken = liff.getIDToken();
    if (!idToken) throw new Error("無法取得 LINE 登入資訊，請確認 LIFF 已開啟 openid 權限");
    var tokens;
    try {
      tokens = await post({ id_token: idToken });
    } catch (err) {
      if (err.code === "invalid_id_token") {
        // LINE 登入過期：重新登入一次
        liff.logout();
        liff.login({ redirectUri: location.href });
        return new Promise(function () {});
      }
      throw err;
    }
    var session = await useTokens(tokens);
    if (sub) localStorage.setItem(SUB_KEY, sub);
    return session;
  }

  // 從 LINE 的「加到手機主畫面」用瀏覽器打開（網址帶 ?install=1）：先不要求登入，
  // 讓 pwa.js 顯示加入主畫面的說明；否則會跳到 LINE 登入頁，加到主畫面的會是登入頁。
  function isInstallLanding() {
    return !isStandalone() && new URLSearchParams(location.search).get("install") === "1";
  }

  async function signIn() {
    if (isStandalone()) return appSignIn();
    if (isInstallLanding()) return new Promise(function () {});
    await liff.init({ liffId: cfg.liffId, withLoginOnExternalBrowser: true });
    if (!liff.isLoggedIn()) {
      liff.login({ redirectUri: location.href });
      return new Promise(function () {}); // 轉到 LINE 登入頁
    }
    return lineSession();
  }

  // ---------- 主畫面 App ----------
  var liffReady = null;
  function initLiff() {
    if (!liffReady) {
      liffReady = window.liff ? liff.init({ liffId: cfg.liffId }).then(function () { return true; }, function () { return false; })
        : Promise.resolve(false);
    }
    return liffReady;
  }

  async function appSignIn() {
    // 登入過：直接使用（過期會自動用 refresh token 換新）
    var saved = (await client.auth.getSession()).data.session;
    if (saved) return { client: client, user: saved.user };

    // 從 LINE 登入頁跳回來（網址帶 code）時，由 LIFF 完成登入
    var lineError = "";
    if (await initLiff()) {
      try {
        if (liff.isLoggedIn()) return await lineSession();
      } catch (err) {
        lineError = err.message || "LINE 登入失敗";
      }
    }
    return showLoginPanel(lineError);
  }

  function formatCode(v) {
    var s = String(v || "").toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 8);
    return s.length > 4 ? s.slice(0, 4) + "-" + s.slice(4) : s;
  }

  function showLoginPanel(initialError) {
    return new Promise(function (resolve) {
      var wrap = document.createElement("div");
      wrap.className = "app-login";
      wrap.setAttribute("role", "dialog");
      wrap.setAttribute("aria-modal", "true");
      wrap.setAttribute("aria-labelledby", "app-login-title");
      wrap.innerHTML =
        '<div class="app-login-card">' +
        '<img class="app-login-icon" src="icon.svg" alt="" width="56" height="56">' +
        '<h2 id="app-login-title" class="app-login-title">登入圖面資料申請</h2>' +
        '<p class="app-login-sub">第一次在這個主畫面 App 使用，請選一種方式登入。登入後會記住，之後點圖示就能直接用。</p>' +
        '<button type="button" class="primary app-login-line">' +
        // 白色單色的對話框圖示：按鈕維持主色藍，不用 LINE 綠
        '<svg class="line-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
        '<mask id="line-icon-cut"><rect width="24" height="24" fill="#fff"/>' +
        '<path d="M6.6 9v4.1h2.5M10.4 9v4.1M12.3 13.1V9l2.8 4.1V9M18.4 9h-2.3v4.1h2.3M16.1 11.05h2.1" fill="none" stroke="#000" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></mask>' +
        '<path fill="currentColor" mask="url(#line-icon-cut)" d="M12 3C6.48 3 2 6.6 2 11.04c0 3.98 3.55 7.31 8.34 7.94.33.07.77.22.88.5.1.25.07.65.03.9l-.14.85c-.04.25-.2.98.86.53 1.06-.45 5.72-3.37 7.8-5.77C21.2 14.4 22 12.82 22 11.04 22 6.6 17.52 3 12 3z"/>' +
        '</svg><span>用 LINE 登入</span></button>' +
        '<div class="app-login-or"><span>或輸入登入碼</span></div>' +
        '<form class="app-login-form" novalidate>' +
        '<label for="app-login-code" class="visually-hidden">登入碼</label>' +
        '<input type="text" id="app-login-code" class="app-login-code" inputmode="text" autocapitalize="characters" ' +
        'autocomplete="one-time-code" autocorrect="off" spellcheck="false" placeholder="例如 ABCD-EFGH">' +
        '<button type="submit" class="secondary app-login-submit" disabled>登入</button>' +
        '</form>' +
        '<p class="app-login-help">登入碼在 LINE 裡取得：打開「圖面資料申請」→ 頁面最下方「加到手機主畫面」→「取得登入碼」。</p>' +
        '<div class="message error app-login-error" role="alert" hidden></div>' +
        '</div>';
      document.body.appendChild(wrap);
      document.documentElement.classList.add("sheet-open");

      var input = wrap.querySelector(".app-login-code");
      var submit = wrap.querySelector(".app-login-submit");
      var lineBtn = wrap.querySelector(".app-login-line");
      var errEl = wrap.querySelector(".app-login-error");
      function showError(text) {
        errEl.textContent = text;
        errEl.hidden = !text;
      }
      showError(initialError ? "LINE 登入沒有完成：" + initialError + "。可以改用登入碼。" : "");

      // 滿 8 碼才能按「登入」（大小寫、橫線都不用管，會自動整理）
      function syncSubmit() { submit.disabled = input.value.replace(/[^0-9A-Z]/g, "").length !== 8; }
      input.addEventListener("input", function () {
        var f = formatCode(input.value);
        if (f !== input.value) input.value = f;
        showError("");
        syncSubmit();
      });

      lineBtn.addEventListener("click", async function () {
        lineBtn.disabled = true;
        if (await initLiff()) {
          liff.login({ redirectUri: location.origin + location.pathname });
          return;
        }
        lineBtn.disabled = false;
        showError("目前無法連到 LINE 登入，請改用登入碼。");
      });

      wrap.querySelector(".app-login-form").addEventListener("submit", async function (e) {
        e.preventDefault();
        var code = input.value.replace(/[^0-9A-Z]/g, "");
        if (code.length !== 8) {
          showError("登入碼是 8 碼英數字，例如 ABCD-EFGH。");
          input.focus();
          return;
        }
        submit.disabled = true;
        submit.textContent = "登入中…";
        try {
          var session = await useTokens(await post({ login_code: code }));
          localStorage.removeItem(SUB_KEY);
          wrap.remove();
          document.documentElement.classList.remove("sheet-open");
          resolve(session);
        } catch (err) {
          showError(err.message || "登入失敗，請再試一次。");
          submit.textContent = "登入";
          syncSubmit();
          input.select();
        }
      });
      // 不自動聚焦輸入框：大多數人會按「用 LINE 登入」，自動跳出鍵盤反而擋住畫面
    });
  }

  async function signOut() {
    await client.auth.signOut();
    localStorage.removeItem(SUB_KEY);
    try {
      if (window.liff && liff.isLoggedIn()) liff.logout();
    } catch (e) { /* LIFF 還沒初始化（主畫面 App 用登入碼登入）：不用登出 LINE */ }
  }

  window.DrawingAuth = { client: client, signIn: signIn, signOut: signOut, isStandalone: isStandalone, isInstallLanding: isInstallLanding };
})();
