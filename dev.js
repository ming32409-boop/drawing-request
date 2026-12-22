// 新產品開發（產品修改、樣品開發紀錄表＋圖面簽認）
// 開發建案 → 業務同意機密聲明、填資料欄、手寫簽名 → 主管（當面簽或 LINE）→ 偶爾最高主管 → 已簽認
// 所有狀態變更都由資料庫函式 dev_* 檢查權限與狀態；圖面與簽名存在 Storage「dev-files」。
// 畫面沿用申請頁的元件（卡片、進度圓點、表單區段、駁回原因、訊息、空狀態）。
(function () {
  "use strict";
  var C = window.Common, P = window.DevPdf;
  var BUCKET = "dev-files";
  var ACK_TITLE = "機密圖面管制通知";
  var ACK_BODY = "本圖面屬本公司機密管制文件，僅供內部開發確認及簽核使用，未經授權，嚴禁擅自複製、轉傳或對外揭露。";
  var ACK_CHECK = "本人已詳閱並同意遵守機密文件管制規範。";
  var OPEN = ["待業務確認", "待主管簽核", "待董事長批示", "退回修改"];
  var CLOSED = ["已簽認", "主管否決", "業務取消", "開發取消", "已結案"];
  var BADGE = { "待業務確認": "s-review", "待主管簽核": "s-review", "待董事長批示": "s-review", "退回修改": "s-issue",
    "已簽認": "s-done", "主管否決": "s-rejected", "業務取消": "s-withdrawn", "開發取消": "s-withdrawn", "已結案": "s-withdrawn" };
  var SIG_SLUG = { design: "design", sales: "sales", supervisor: "supervisor", chair: "chair", sales_cancel: "salescancel", dev_cancel: "devcancel" };
  var INK = "#14254a";
  var SAMPLE_BOX = { x: 0.08, y: 0.64, w: 0.19, h: 0.18, grid: false };

  var ctx = null, me = null, view = null;
  var cache = { list: null, people: null, blobs: {}, imgs: {}, logo: null };
  var ui = { tab: "todo", filter: "open", q: "", flash: null, sub: "drawing", draft: null, face: false, cancelOpen: null, d: null };

  // ---------- 小工具 ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function mkCanvas(w, h) { var c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
  function isDev() { return !!(me && me.is_dev); }
  function rand() { var a = new Uint8Array(8); crypto.getRandomValues(a); return Array.prototype.map.call(a, function (x) { return (x % 36).toString(36); }).join(""); }
  function ua() { return (navigator.userAgent || "").slice(0, 300); }
  function today() { return C.todayTaipei(); }
  function fmtDay(t) { return P.fmtDay(t); }
  function fmtFull(t) { return P.fmtFull(t); }
  function go(h) { if (location.hash === h) show(h.replace(/^#dev\/?/, "")); else location.hash = h; }
  function rpc(name, args) {
    return ctx.client.rpc(name, args || {}).then(function (r) { if (r.error) throw r.error; return r.data; });
  }
  function errText(e) { return C.relabel(C.describeError(e)); }

  // ---------- 檔案（Storage） ----------
  function upload(path, blob) {
    return ctx.client.storage.from(BUCKET).upload(path, blob, { contentType: blob.type || "application/octet-stream", upsert: false })
      .then(function (r) { if (r.error) throw r.error; return path; });
  }
  function download(path) {
    if (cache.blobs[path]) return cache.blobs[path];
    cache.blobs[path] = ctx.client.storage.from(BUCKET).download(path).then(function (r) {
      if (r.error) { delete cache.blobs[path]; throw r.error; }
      return r.data;
    });
    return cache.blobs[path];
  }
  function blobImage(path) {
    if (cache.imgs[path]) return cache.imgs[path];
    cache.imgs[path] = download(path).then(function (b) {
      var u = URL.createObjectURL(b);
      return P.loadImage(u);
    });
    return cache.imgs[path];
  }
  function dataUrlBlob(u) {
    var b = atob(u.split(",")[1]), a = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return new Blob([a], { type: u.split(";")[0].slice(5) });
  }
  // 手寫簽名 → 上傳 → 回傳 { path, sha }
  function saveSig(caseId, role, rev, dataUrl) {
    var blob = dataUrlBlob(dataUrl);
    var path = "dev/" + caseId + "/sig-" + SIG_SLUG[role] + "-r" + rev + "-" + rand() + ".png";
    return blob.arrayBuffer().then(P.sha256).then(function (sha) {
      return upload(path, blob).then(function () { return { path: path, sha: sha }; });
    });
  }
  function logo() {
    if (!cache.logo) cache.logo = P.loadImage("icons/dev-watermark.png").catch(function () { return null; });
    return cache.logo;
  }
  // 目前版次每個品項的圖面與所有簽名圖片
  function assets(d) {
    var items = P.currentItems(d);
    var sigs = d.signatures.filter(function (s) { return !s.void && s.rev === d.case.rev; });
    return Promise.all([
      Promise.all(items.map(function (it) {
        return download(it.file_path).then(function (b) { return P.renderFile(b, it.file_name); }).then(function (cv) { return { item: it, canvas: cv }; });
      })),
      Promise.all(sigs.map(function (s) { return blobImage(s.image_path).then(function (im) { return [s.id, im]; }, function () { return [s.id, null]; }); })),
      logo(),
    ]).then(function (r) {
      var imgs = {}; r[1].forEach(function (p) { imgs[p[0]] = p[1]; });
      return { drawings: r[0], imgs: imgs, logo: r[2] };
    });
  }

  // ---------- 訊息 ----------
  function flash(type, text, no) { ui.flash = { type: type, text: text, no: no }; showFlash(); }
  function showFlash() {
    var el = view && $("#dev-flash", view); if (!el || !ui.flash) return;
    var f = ui.flash; ui.flash = null;
    if (!f.no) { C.showMessage(el, f.type, f.text); return; }
    C.showMessage(el, f.type, "");
    var t = C.el("span", "message-text");
    var strong = C.el("strong", "nowrap", f.no);
    t.appendChild(strong); t.appendChild(document.createTextNode(" " + f.text));
    t.appendChild(C.copyButton(f.no, "複製單號"));
    el.appendChild(t);
  }
  function flashBox() { return '<div id="dev-flash" class="message" role="status" aria-live="polite" hidden></div>'; }
  function head(title, lead) {
    return '<div class="page-head"><h2>' + esc(title) + '</h2>' + (lead ? '<p class="lead">' + esc(lead) + '</p>' : "") + '</div>';
  }
  // 這個分頁是做什麼的：清單頁標題下與「怎麼用？」都用同一句
  var INTRO = "開發公司還沒做過的產品。開發部送圖面，業務確認並簽名，再由主管簽核。";
  function pageHead(actions) {
    return '<div class="page-head list-header"><h2>新產品開發</h2><div class="head-actions">' +
      '<button type="button" class="dev-text-btn dev-help-btn" data-help>怎麼用？</button>' + (actions || "") + '</div></div>' +
      '<p class="lead dev-intro">' + INTRO + '</p>';
  }
  function backRow(href, no) {
    return '<div class="dev-backrow"><a class="dev-back" href="' + href + '">返回</a>' +
      (no ? '<span class="dev-case-no"><span class="mono">' + esc(no) + '</span></span>' : "") + '</div>';
  }
  // 單頁標題下的「標籤：值」：標籤灰、值深色，項目之間用「・」隔開
  function metaPair(label, value) {
    return '<span class="dev-meta-pair"><span class="dev-meta-k">' + label + '：</span><span class="dev-meta-v">' + esc(String(value)) + '</span></span>';
  }
  function addCopy(no) { var cn = $(".dev-case-no", view); if (cn) cn.appendChild(C.copyButton(no, "複製")); }
  // 讀取單頁時的骨架：標題、進度、圖面的位置先畫出來
  function caseSkeleton() {
    return '<div class="skel-page" role="status"><span class="visually-hidden">讀取開發案…</span><div aria-hidden="true">' +
      '<span class="skel w18"></span><span class="skel w70 xl"></span><span class="skel w45"></span>' +
      '<div class="skel-card"><span class="skel w100"></span></div><div class="skel-paper" style="aspect-ratio:297/210"></div></div></div>';
  }

  // =====================================================================
  // 手寫簽名板、全螢幕看圖（和原型相同）
  // =====================================================================
  // 全螢幕面板：打開時把焦點移進去、Tab 不會跑到後面的頁面、Esc 關閉，關掉後焦點回到原本的按鈕
  function trapFocus(ov, onEsc) {
    var before = document.activeElement;
    function items() { return $$('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])', ov).filter(function (el) { return el.offsetParent !== null; }); }
    function key(e) {
      if (e.key === "Escape") { e.preventDefault(); onEsc(); return; }
      if (e.key !== "Tab") return;
      var f = items(); if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    // 掛在 document：焦點還沒移進來（或點過背景）時 Esc 也有效；只處理最上層的面板
    function onDoc(e) { var top = $$(".sig-ov, .vw-ov, .sheet-backdrop:not([hidden])").pop(); if (top === ov) key(e); }
    document.addEventListener("keydown", onDoc);
    setTimeout(function () { var f = items(); if (f[0]) f[0].focus(); }, 30);
    return function release() { document.removeEventListener("keydown", onDoc); if (before && before.focus && document.contains(before)) before.focus(); };
  }
  function signPad(title, sub) {
    return new Promise(function (resolve) {
      var ov = document.createElement("div");
      ov.className = "sig-ov"; ov.setAttribute("role", "dialog"); ov.setAttribute("aria-modal", "true");
      ov.setAttribute("aria-labelledby", "sig-title"); ov.setAttribute("aria-describedby", "sig-sub");
      ov.innerHTML =
        '<div class="sig-head"><div class="sig-head-text"><div class="sig-title" id="sig-title">' + esc(title) + '</div>' +
        '<div class="sig-sub" id="sig-sub">' + esc(sub || "") + '</div></div>' +
        '<button type="button" class="secondary small" data-x>不簽了，返回</button></div>' +
        '<div class="sig-area"><canvas role="img" aria-label="簽名區：用手指或觸控筆在這裡手寫簽名"></canvas><div class="sig-base"></div><div class="sig-ph">請在這裡手寫簽名</div></div>' +
        '<div class="sig-foot"><p class="sig-hint">手機轉橫向，簽名空間比較大</p>' +
        '<div class="sig-actions"><button type="button" class="secondary" data-clear>清除重簽</button>' +
        '<button type="button" class="primary" data-ok disabled>完成簽名</button></div></div>';
      document.body.appendChild(ov);
      document.documentElement.classList.add("sheet-open");
      var area = $(".sig-area", ov), cv = $("canvas", ov), x = cv.getContext("2d");
      var okBtn = $("[data-ok]", ov), ph = $(".sig-ph", ov);
      var dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
      var strokes = [], cur = null, W = 1, H = 1;
      function stopTouch(e) { e.preventDefault(); }
      ov.addEventListener("touchmove", stopTouch, { passive: false });

      function layout() {
        var r = area.getBoundingClientRect();
        W = r.width; H = r.height;
        cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
        cv.style.width = W + "px"; cv.style.height = H + "px";
        redraw();
      }
      function seg(ctx, p0, p1, p2, k) {
        // p 以「簽名區寬度」為單位；畫 p0-p1 中點到 p1-p2 中點的二次曲線
        var m1x = (p0.x + p1.x) / 2 * k, m1y = (p0.y + p1.y) / 2 * k, m2x = (p1.x + p2.x) / 2 * k, m2y = (p1.y + p2.y) / 2 * k;
        ctx.lineWidth = (p1.w + p2.w) / 2 * k;
        ctx.beginPath(); ctx.moveTo(m1x, m1y); ctx.quadraticCurveTo(p1.x * k, p1.y * k, m2x, m2y); ctx.stroke();
      }
      function drawStroke(ctx, s, k) {
        ctx.strokeStyle = INK; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.fillStyle = INK;
        if (s.length === 1) { ctx.beginPath(); ctx.arc(s[0].x * k, s[0].y * k, s[0].w * k / 2, 0, 7); ctx.fill(); return; }
        for (var i = 0; i < s.length - 1; i++) seg(ctx, s[Math.max(0, i - 1)], s[i], s[i + 1], k);
      }
      function redraw() {
        x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, cv.width, cv.height);
        var k = W * dpr; strokes.forEach(function (s) { drawStroke(x, s, k); });
      }
      function pt(e, prev) {
        var r = cv.getBoundingClientRect();
        var px = (e.clientX - r.left) / W, py = (e.clientY - r.top) / W;
        var base = 3.2 / W, w;
        if (e.pointerType === "pen" && e.pressure > 0) w = base * (0.45 + e.pressure * 1.3);
        else if (prev) {
          var dt = Math.max(1, e.timeStamp - prev.t), v = Math.hypot(px - prev.x, py - prev.y) * W / dt; // px/ms
          var target = base * clamp(1.5 - v * 0.35, 0.55, 1.5);
          w = prev.w * 0.6 + target * 0.4;
        } else w = base * 1.1;
        return { x: px, y: py, w: w, t: e.timeStamp };
      }
      cv.addEventListener("pointerdown", function (e) {
        e.preventDefault(); cv.setPointerCapture(e.pointerId);
        cur = [pt(e)]; strokes.push(cur); ph.hidden = true; okBtn.disabled = false; redraw();
      });
      cv.addEventListener("pointermove", function (e) {
        if (!cur) return; e.preventDefault();
        var evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e]; if (!evs.length) evs = [e];
        evs.forEach(function (ev) {
          var p = pt(ev, cur[cur.length - 1]);
          if (Math.hypot(p.x - cur[cur.length - 1].x, p.y - cur[cur.length - 1].y) * W < 0.8) return;
          cur.push(p);
          if (cur.length >= 2) {
            var n = cur.length, k = W * dpr;
            x.strokeStyle = INK; x.lineCap = "round"; x.lineJoin = "round";
            seg(x, cur[Math.max(0, n - 3)], cur[n - 2], cur[n - 1], k);
          }
        });
      });
      function end() { if (cur) { cur = null; redraw(); } }
      cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);

      var lastW = 0;
      function onResize() {
        var r = area.getBoundingClientRect();
        if (Math.abs(r.width - lastW) < 2 && Math.abs(r.height - H) < 2) return;
        lastW = r.width; layout();
      }
      window.addEventListener("resize", onResize);
      requestAnimationFrame(function () { lastW = area.getBoundingClientRect().width; layout(); });

      var release = trapFocus(ov, function () { close(null); });
      function close(val) {
        window.removeEventListener("resize", onResize);
        document.documentElement.classList.remove("sheet-open");
        release(); ov.remove(); resolve(val);
      }
      $("[data-x]", ov).onclick = function () { close(null); };
      $("[data-clear]", ov).onclick = function () { strokes = []; redraw(); ph.hidden = false; okBtn.disabled = true; };
      okBtn.onclick = function () {
        // 依筆畫範圍裁切，輸出透明背景 PNG（最長邊 900px）
        var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9, pw = 0;
        strokes.forEach(function (s) { s.forEach(function (p) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); pw = Math.max(pw, p.w); }); });
        var padU = pw * 1.5 + 4 / W;
        minX -= padU; minY -= padU; maxX += padU; maxY += padU;
        var k = Math.min(900 / ((maxX - minX) * W), 2) * W;
        var oc = mkCanvas(Math.max(1, Math.round((maxX - minX) * k)), Math.max(1, Math.round((maxY - minY) * k)));
        var ox = oc.getContext("2d"); ox.translate(-minX * k, -minY * k);
        strokes.forEach(function (s) { drawStroke(ox, s, k); });
        close(oc.toDataURL("image/png"));
      };
    });
  }

  // =====================================================================
  // 全螢幕看圖（雙指縮放、拖曳、點兩下放大）
  // =====================================================================
  function openViewer(src, title) {
    var ov = document.createElement("div");
    ov.className = "vw-ov"; ov.setAttribute("role", "dialog"); ov.setAttribute("aria-modal", "true"); ov.setAttribute("aria-labelledby", "vw-title");
    ov.innerHTML = '<div class="vw-head"><div class="vw-title" id="vw-title">' + esc(title) + '</div>' +
      '<button type="button" class="secondary small" data-x>關閉</button></div>' +
      '<div class="vw-stage"><img alt="' + esc(title) + '" draggable="false"></div>' +
      '<div class="vw-tools"><button type="button" class="secondary small" data-z="-" aria-label="縮小">－</button>' +
      '<button type="button" class="secondary small" data-z="fit">整張</button>' +
      '<button type="button" class="secondary small" data-z="+" aria-label="放大">＋</button></div>';
    document.body.appendChild(ov); document.documentElement.classList.add("sheet-open");
    var stage = $(".vw-stage", ov), img = $("img", ov);
    var s = 1, tx = 0, ty = 0, fit = 1, ptrs = {}, pinch = null, drag = null, lastTap = 0;
    function apply() { img.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + s + ")"; }
    function bound() {
      var r = stage.getBoundingClientRect(), w = img.naturalWidth * s, h = img.naturalHeight * s;
      tx = w <= r.width ? (r.width - w) / 2 : clamp(tx, r.width - w, 0);
      ty = h <= r.height ? (r.height - h) / 2 : clamp(ty, r.height - h, 0);
    }
    function zoomAt(ns, cx, cy) {
      ns = clamp(ns, fit, fit * 8);
      tx = cx - (cx - tx) * ns / s; ty = cy - (cy - ty) * ns / s; s = ns; bound(); apply();
    }
    function toFit() { var r = stage.getBoundingClientRect(); fit = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight); s = fit; bound(); apply(); }
    img.onload = toFit; img.src = src;
    function local(e) { var r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    stage.addEventListener("pointerdown", function (e) {
      stage.setPointerCapture(e.pointerId); ptrs[e.pointerId] = local(e);
      var ids = Object.keys(ptrs);
      if (ids.length === 2) {
        var a = ptrs[ids[0]], b = ptrs[ids[1]];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: s, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, tx: tx, ty: ty }; drag = null;
      } else if (ids.length === 1) {
        var p = ptrs[ids[0]], now = Date.now();
        if (now - lastTap < 300) { zoomAt(s > fit * 1.2 ? fit : fit * 3, p.x, p.y); lastTap = 0; }
        else lastTap = now;
        drag = { x: p.x, y: p.y, tx: tx, ty: ty };
      }
    });
    stage.addEventListener("pointermove", function (e) {
      if (!ptrs[e.pointerId]) return; ptrs[e.pointerId] = local(e);
      var ids = Object.keys(ptrs);
      if (pinch && ids.length === 2) {
        var a = ptrs[ids[0]], b = ptrs[ids[1]], d = Math.hypot(a.x - b.x, a.y - b.y);
        var ns = clamp(pinch.s * d / pinch.d, fit, fit * 8), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        tx = cx - (pinch.cx - pinch.tx) * ns / pinch.s; ty = cy - (pinch.cy - pinch.ty) * ns / pinch.s; s = ns; bound(); apply();
      } else if (drag) {
        var p = ptrs[e.pointerId]; tx = drag.tx + p.x - drag.x; ty = drag.ty + p.y - drag.y; bound(); apply();
      }
    });
    function up(e) { delete ptrs[e.pointerId]; if (Object.keys(ptrs).length < 2) pinch = null; if (!Object.keys(ptrs).length) drag = null; }
    stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
    stage.addEventListener("wheel", function (e) { e.preventDefault(); var p = local(e); zoomAt(s * (e.deltaY < 0 ? 1.15 : 1 / 1.15), p.x, p.y); }, { passive: false });
    ov.addEventListener("touchmove", function (e) { e.preventDefault(); }, { passive: false });
    $$("[data-z]", ov).forEach(function (b) {
      b.onclick = function () {
        var r = stage.getBoundingClientRect(), z = b.getAttribute("data-z");
        if (z === "fit") toFit(); else zoomAt(s * (z === "+" ? 1.6 : 1 / 1.6), r.width / 2, r.height / 2);
      };
    });
    var release = trapFocus(ov, function () { close(); });
    function close() { document.documentElement.classList.remove("sheet-open"); release(); ov.remove(); }
    $("[data-x]", ov).onclick = close;
  }


  // =====================================================================
  // 清單
  // =====================================================================
  function isMine(c) {      // 輪到我處理
    if (c.status === "待業務確認") return c.sales_id === me.id && !c.signed_sales;
    if (c.status === "待主管簽核") return c.supervisor_id === me.id;
    if (c.status === "待董事長批示") return !!me.is_chairman;
    if (c.status === "退回修改") return isDev();
    return false;
  }
  function progressSteps(c, signed) {
    var has = function (r) { return (signed || []).indexOf(r) >= 0; };
    var st = c.status;
    var steps = [["開發", "done"]];
    steps.push([st === "業務取消" ? "業務取消" : st === "退回修改" ? "退回修改" : "業務",
      st === "業務取消" ? "rejected" : has("sales") ? "done" : (st === "待業務確認" || st === "退回修改") ? "current" : "todo"]);
    steps.push([st === "主管否決" ? "主管否決" : "主管", st === "主管否決" ? "rejected" : has("supervisor") ? "done" : st === "待主管簽核" ? "current" : "todo"]);
    if (c.need_chair || st === "待董事長批示") steps.push(["最高主管", has("chair") ? "done" : st === "待董事長批示" ? "current" : "todo"]);
    steps.push(st === "已簽認" ? ["完成", "done"] : st === "開發取消" ? ["開發取消", "rejected"] : st === "已結案" ? ["已結案", "ended"] : ["完成", "todo"]);
    if (st === "開發取消" || st === "已結案") steps.forEach(function (s) { if (s[1] === "current") s[1] = "todo"; });
    var words = { done: "已完成", current: "進行中", todo: "尚未開始", rejected: "未通過", ended: "已結束" };
    return '<ol class="progress" style="grid-template-columns:repeat(' + steps.length + ',1fr)" aria-label="進度：' +
      esc(steps.map(function (s) { return s[0] + words[s[1]]; }).join("，")) + '">' +
      steps.map(function (s) { return '<li class="' + s[1] + '">' + esc(s[0]) + '</li>'; }).join("") + '</ol>';
  }
  function urgencyHtml(c, since) {
    if (OPEN.indexOf(c.status) < 0) return "";
    var u = C.urgency(since || c.updated_at, null);
    var h = u.el.innerHTML;
    if (c.use_date) {
      var days = Math.round((Date.parse(String(c.use_date).slice(0, 10) + "T00:00:00Z") - Date.parse(today() + "T00:00:00Z")) / 86400000);
      var md = String(c.use_date).slice(5, 10).replace("-", "/");
      h += days < 0 ? '<span class="u-chip u-need u-over">預計使用已過 ' + (-days) + ' 天</span>'
        : days <= 7 ? '<span class="u-chip u-need u-soon">預計使用剩 ' + days + ' 天（' + md + '）</span>'
        : '<span class="u-chip u-need">預計使用 ' + md + '</span>';
    }
    return '<div class="urgency">' + h + '</div>';
  }
  function card(c) {
    var upd = ui.updated && ui.updated[c.case_no];
    return '<li class="request-item' + (upd ? " is-updated" : "") + '" data-doc="' + esc(c.case_no) + '"><a class="item-head dev-item-link" href="#dev/c/' + esc(c.case_no) + '">' +
      '<div class="item-top"><span class="doc-no">' + esc(c.case_no) + '</span>' +
      (upd ? '<span class="item-flags"><span class="badge new-badge">有新進度</span></span>' : "") +
      '<span class="badge status ' + (BADGE[c.status] || "") + '">' + esc(C.relabel(c.status)) + '</span></div>' +
      '<p class="item-summary">' + esc(c.sample_name) + '</p>' +
      '<div class="item-meta-row"><p class="item-meta">業務 ' + esc(c.sales_name) + '・版次 ' + c.rev + '・' + esc(fmtDay(c.created_at)) + '</p>' +
      '<span class="chev dev-go" aria-hidden="true"></span></div>' +
      urgencyHtml(c, c.waiting_since) + progressSteps(c, c.signed) + '</a></li>';
  }
  function list(cases, emptyTitle, emptyHint) {
    if (!cases.length) return '<div class="empty-state"><p class="empty-title">' + esc(emptyTitle) + '</p>' + (emptyHint ? '<p class="empty-hint">' + esc(emptyHint) + '</p>' : "") + '</div>';
    return '<ul class="request-list' + (ui.listShown ? " settled" : "") + '">' + cases.map(card).join("") + '</ul>';
  }
  function byWait(a, b) { return String(a.waiting_since || a.updated_at) < String(b.waiting_since || b.updated_at) ? -1 : 1; }
  function byNew(a, b) { return String(a.updated_at) < String(b.updated_at) ? 1 : -1; }

  function subtabs(active) {
    var tabs = [["todo", "待我處理"], ["all", isDev() ? "開發案" : "我的開發案"]];
    if (isDev()) tabs.push(["new", "建立開發案"]);
    var n = (cache.list || []).filter(function (c) { c.signed_sales = (c.signed || []).indexOf("sales") >= 0; return isMine(c); }).length;
    return '<div class="subtabs dev-subtabs" role="tablist" aria-label="新產品開發">' + tabs.map(function (t) {
      return '<a role="tab" href="#dev' + (t[0] === "todo" ? "" : "/" + t[0]) + '" aria-selected="' + (t[0] === active) + '">' + t[1] +
        (t[0] === "todo" && n ? ' <span class="count">' + n + '</span>' : "") + '</a>';
    }).join("") + '</div>';
  }

  // ---------- 怎麼用？（各角色三、四步；完整說明在 文件/新產品開發操作說明.md） ----------
  var HELP = [
    ["開發部", ["「建立開發案」選圖面（PDF 會自動帶入圖名、對準章格），看放大圖確認簽名框，打勾。", "選業務 →「送給業務」，確認收件人。開發部不用簽名。", "被退回時打開案子 →「上傳修改後的圖面」，只換有改的圖。"]],
    ["業務", ["點 LINE 通知打開，先同意機密圖面管制。", "看每一張圖（多個品項要每張都看過），填客戶與預計使用時間。", "勾確認 →「簽名確認」→ 選主管：在旁邊就當面簽，不在就傳 LINE。", "圖不對按「退回修改」；客戶不要了按「取消此開發」。"]],
    ["主管", ["先選「同意開發／退回修改／否決」。", "同意或否決要勾確認並簽名；退回修改只要寫原因。", "偶爾需要最高主管看時，同意時勾「需最高主管批示」。"]],
    ["最高主管", ["收到 LINE 後打開，寫批示（可不填）→「簽名批示」。"]]
  ];
  function openHelp() {
    var bd = document.createElement("div");
    bd.className = "sheet-backdrop";
    // tabindex=0：焦點先放在視窗本身，內容從頭看起（不會一打開就捲到最下面的「知道了」），鍵盤也能捲動
    bd.innerHTML = '<div class="sheet dev-help" tabindex="0" role="dialog" aria-modal="true" aria-labelledby="help-title"><h3 class="sheet-title" id="help-title">新產品開發怎麼用</h3>' +
      '<p class="dev-help-p">' + INTRO + '</p>' +
      HELP.map(function (h) { return '<h4 class="dev-help-role">' + h[0] + '</h4><ol class="dev-help-steps">' + h[1].map(function (x) { return '<li>' + esc(x) + '</li>'; }).join("") + '</ol>'; }).join("") +
      '<h4 class="dev-help-role">結案 PDF</h4><p class="dev-help-p">「下載 PDF」或「分享」直接用 LINE 傳給工固。在 LINE 裡下載不了時，改按「分享」，或用手機瀏覽器開啟。</p>' +
      '<div class="sheet-actions"><button type="button" class="primary" data-x>知道了</button></div></div>';
    document.body.appendChild(bd); document.documentElement.classList.add("sheet-open");
    var release = trapFocus(bd, close);
    function close() { document.documentElement.classList.remove("sheet-open"); release(); bd.remove(); }
    $("[data-x]", bd).onclick = close;
    bd.addEventListener("click", function (e) { if (e.target === bd) close(); });
  }
  document.addEventListener("click", function (e) { var h = e.target.closest && e.target.closest("[data-help]"); if (h && view && view.contains(h)) openHelp(); });

  function seenKey() { return "dev-seen:" + me.id; }
  function updatedSet(rows) {
    var seen = C.store.get(seenKey());
    if (!seen) { markSeen(rows); return {}; }
    var out = {};
    rows.forEach(function (c) { if (seen[c.case_no] && seen[c.case_no] !== c.status) out[c.case_no] = true; });
    return out;
  }
  function markSeen(rows) {
    var map = C.store.get(seenKey()) || {};
    rows.forEach(function (c) { map[c.case_no] = c.status; });
    C.store.set(seenKey(), map);
  }
  function seenOne(no, st) { var map = C.store.get(seenKey()) || {}; map[no] = st; C.store.set(seenKey(), map); }

  function loadList() {
    return rpc("dev_list").then(function (rows) {
      cache.list = rows || [];
      cache.list.forEach(function (c) { c.signed_sales = (c.signed || []).indexOf("sales") >= 0; });
      updateCount();
      return cache.list;
    });
  }
  function updateCount() {
    var n = (cache.list || []).filter(isMine).length;
    C.setTabCount("dev", n);
  }

  function renderList(tab) {
    ui.tab = tab;
    view.innerHTML = pageHead('<button type="button" id="dev-refresh" class="secondary small">重新整理</button>') +
      subtabs(tab) + flashBox() + C.skeletonList(2);
    $("#dev-refresh", view).onclick = function () { ui.keepUpdated = false; renderList(tab); };
    showFlash();
    loadList().then(function (rows) {
      if (ui.tab !== tab || !document.contains($(".skel-list", view))) return;
      // 這次瀏覽清單期間，「有新進度」一直顯示（切換篩選、搜尋不會不見）；離開清單或按重新整理才清掉
      ui.updated = Object.assign({}, ui.keepUpdated ? ui.updated : {}, updatedSet(rows));
      ui.keepUpdated = true;
      var html;
      if (tab === "todo") {
        html = list(rows.filter(isMine).sort(byWait), "目前沒有要你處理的開發案",
          isDev() ? "業務退回要改圖時，會出現在這裡。" : "開發部送圖面來、或業務請你簽核時，會用 LINE 通知你。");
      } else {
        var f = ui.filter, q = ui.q.toLowerCase();
        var shown = rows.filter(function (c) {
          return f === "all" ? true : f === "return" ? c.status === "退回修改" : f === "open" ? OPEN.indexOf(c.status) >= 0 : OPEN.indexOf(c.status) < 0;
        }).filter(function (c) {
          return !q || [c.case_no, c.sample_name, c.sales_name, c.supervisor_name].join(" ").toLowerCase().indexOf(q) >= 0;
        }).sort(function (a, b) {
          var ra = a.status === "退回修改" ? 0 : 1, rb = b.status === "退回修改" ? 0 : 1;
          return ra !== rb ? ra - rb : (f === "open" ? byWait(a, b) : byNew(a, b));
        });
        html = '<form class="search-bar" id="dev-search" role="search" novalidate><label for="dev-q" class="visually-hidden">關鍵字</label>' +
          '<input type="text" id="dev-q" value="' + esc(ui.q) + '" placeholder="單號、樣品名稱、業務或主管" autocomplete="off" enterkeyhint="search">' +
          '<button type="submit" class="primary small">搜尋</button></form>' +
          (q ? '<p class="result-count">找到 ' + shown.length + ' 筆' + '</p>' : "") +
          '<div class="filter-row"><div class="status-filter" role="group" aria-label="狀態">' +
          [["open", "進行中"], ["return", "退回修改"], ["closed", "已結案"], ["all", "全部"]].map(function (t) {
            return '<button type="button" data-f="' + t[0] + '" aria-pressed="' + (f === t[0]) + '">' + t[1] + '</button>';
          }).join("") + '</div></div>' +
          list(shown, q ? "找不到符合「" + ui.q + "」的開發案" : f === "open" ? "沒有進行中的開發案" : "沒有開發案",
            q ? "換個關鍵字，或切到「全部」。" : isDev() && f === "open" ? "圖面內部審核 OK 後，到「建立開發案」送給業務確認。" : "");
      }
      $(".skel-list", view).outerHTML = html;
      if ($(".request-list", view)) ui.listShown = true;   // 之後換篩選、重新整理時卡片不再重播進場動畫
      $$("[data-f]", view).forEach(function (b) { b.onclick = function () { ui.filter = b.getAttribute("data-f"); renderList(tab); }; });
      var sf = $("#dev-search", view);
      if (sf) sf.onsubmit = function (e) { e.preventDefault(); ui.q = $("#dev-q", view).value.trim(); renderList(tab); };
      if (tab === "all") markSeen(rows);   // 看過全部清單就清掉「有新進度」
      C.revealDoc("dev", $(".request-list", view) || document.createElement("ul"), $("#dev-flash", view));
    }).catch(function (e) {
      var l = $(".skel-list", view); if (!l) return;
      l.outerHTML = '<div class="message error"><span class="message-text">讀不到開發案：' + esc(errText(e)) + '</span>' +
        '<button type="button" class="message-link" id="dev-list-retry">再試一次</button></div>';
      $("#dev-list-retry", view).onclick = function () { renderList(tab); };
    });
  }

  // =====================================================================
  // 表單小工具（和申請表單同樣的欄位、紅色 *、錯誤提示）
  // =====================================================================
  function field(id, label, control, o) {
    o = o || {};
    return '<div class="field">' + (label ? '<label for="' + id + '">' + esc(label) + (o.req ? ' <span class="req" aria-hidden="true">*</span>' : "") + '</label>' : "") +
      (o.hint ? '<p class="hint-text dev-hint">' + esc(o.hint) + '</p>' : "") + control +
      '<p class="field-error" data-for="' + id + '"></p></div>';
  }
  function input(id, value, type, extra) { return '<input id="' + id + '" type="' + (type || "text") + '" value="' + esc(value || "") + '"' + (extra || "") + '>'; }
  function section(no, title, body, sub) {
    return '<div class="form-section"><h3 class="section-title"><span class="step-no">' + no + '</span>' + esc(title) +
      (sub ? '<span class="sub">' + esc(sub) + '</span>' : "") + '</h3>' + body + '</div>';
  }
  function clearErrors() {
    $$(".invalid", view).forEach(function (e) { e.classList.remove("invalid"); });
    $$(".field-error", view).forEach(function (e) { e.textContent = ""; });
  }
  function showErrors(bad) {
    bad.forEach(function (b) {
      var el = document.getElementById(b[0]), err = $('.field-error[data-for="' + b[0] + '"]', view);
      if (err) err.textContent = b[1];
      if (el) (el.type === "file" ? el.parentNode : el.type === "checkbox" || el.type === "radio" ? el.closest(".dev-confirm, .choices") || el : el).classList.add("invalid");
    });
    var first = document.getElementById(bad[0][0]);
    if (first) (first.type === "file" || first.type === "checkbox" ? first.parentNode : first).scrollIntoView({ block: "center", behavior: "smooth" });
  }
  function reasonBox(id, label, reasons, placeholder, goLabel, hidden) {
    return '<div class="reject-box" id="' + id + '-box"' + (hidden ? " hidden" : "") + '>' +
      '<label for="' + id + '">' + esc(label) + '</label>' +
      '<div class="reason-chips" role="group" aria-label="常用原因">' + reasons.map(function (r) {
        return '<button type="button" class="reason-chip" data-for="' + id + '" data-q="' + esc(r) + '">' + esc(r) + '</button>';
      }).join("") + '</div>' +
      '<textarea id="' + id + '" rows="3" maxlength="500" placeholder="' + esc(placeholder) + '"></textarea>' +
      '<p class="field-error" data-for="' + id + '"></p>' +
      '<button type="button" class="danger confirm-reject" id="' + id + '-go">' + esc(goLabel) + '</button></div>';
  }
  function bindReasonChips() {
    $$(".reason-chip[data-q]", view).forEach(function (b) {
      b.onclick = function () {
        var t = document.getElementById(b.getAttribute("data-for")), q = b.getAttribute("data-q"), cur = t.value.trim();
        if (cur.indexOf(q) === -1) t.value = cur ? cur + "；" + q : q;
        t.classList.remove("invalid"); var e = $('.field-error[data-for="' + t.id + '"]', view); if (e) e.textContent = "";
        t.focus();
      };
    });
  }
  function needReason(id) {
    var t = document.getElementById(id), v = t.value.trim();
    if (!v) { t.classList.add("invalid"); $('.field-error[data-for="' + id + '"]', view).textContent = "請填寫原因。"; t.focus(); return null; }
    return v;
  }
  function toggleBox(id) {
    var b = $("#" + id + "-box", view); if (!b) return;
    b.hidden = !b.hidden;
    if (!b.hidden) { var t = $("#" + id, view); t.focus(); t.scrollIntoView({ block: "center", behavior: "smooth" }); }
  }
  function busyBtn(btn, text) { var old = btn.textContent; btn.disabled = true; btn.textContent = text; return function () { btn.disabled = false; btn.textContent = old; }; }

  // =====================================================================
  // 建案／改版（開發部）
  // =====================================================================
  function renderCreate(base) {
    if (!isDev()) { go("#dev"); return; }
    var isRev = !!base;
    if (isRev && base.case.status !== "退回修改") { go("#dev/c/" + base.case.case_no); return; }
    var lastBox = C.store.get("dev-last-box") || SAMPLE_BOX;
    // 每個品項：{ name, auto（名稱是系統帶入的）, file, sha, canvas, box, old（改版時上一版的圖面） }
    var newItem = function () { return { name: "", auto: true, file: null, sha: null, canvas: null, box: Object.assign({}, lastBox), old: null }; };
    var d = ui.draft = { id: isRev ? base.case.id : null,
      items: isRev ? P.currentItems(base).map(function (r) { return { name: r.sample_name, auto: false, file: null, sha: null, canvas: null, box: Object.assign({}, r.stamp_box), old: r }; })
        : [newItem()] };
    var lastReturn = isRev ? base.events.filter(function (e) { return e.action === "退回修改"; }).pop() : null;
    view.innerHTML = (isRev ? backRow("#dev/c/" + esc(base.case.case_no), base.case.case_no) +
        head("上傳修改後的圖面", "改成版次 " + (base.case.rev + 1) + "。只要換有修改的圖，其他品項沿用原圖。舊版的簽名會作廢，業務與主管要重新簽名；業務填過的資料會保留。")
      : pageHead("") + subtabs("new") +
        '<p class="lead dev-view-lead">圖面內部審核 OK 後建案。一張紀錄表可以有多個品項，每個品項一張圖。系統會用 LINE 通知業務確認並簽名。</p>') +
      (lastReturn ? '<div class="external dev-return-note">' + esc(lastReturn.actor_name) + ' 退回：' + esc(lastReturn.note) + '</div>' : "") +
      flashBox() +
      '<form class="card dev-form" novalidate>' +
      section("01", isRev ? "品項與圖面" : "品項與圖面",
        '<p class="hint-text dev-section-hint">' + (isRev ? "有修改的品項按「換成修改後的圖面」。" :
          "選好圖面會自動讀出圖框上的「圖名」當作樣品名稱，可以修改。PDF 只取第 1 頁，檔案最大 20MB。") + '</p>' +
        '<div class="dev-items" id="f-items"></div>' +
        (isRev ? '<p class="hint-text dev-hint">改版只能換圖，不能增加或移除品項；要增減品項，請取消此開發後重新建案。</p>'
          : '<button type="button" class="secondary dev-add-item" id="f-add">＋ 再加一個品項</button>' +
            '<p class="hint-text dev-hint" id="f-add-limit" hidden>已達 10 個品項上限。超過 10 個請分成兩個開發案。</p>') +
        '<p class="field-error" data-for="f-items"></p>') +
      (isRev
        ? section("02", "修改說明", field("f-revnote", "修改了什麼", '<textarea id="f-revnote" rows="3" maxlength="500" placeholder="例如：插銷孔位置下移 10mm"></textarea>', { req: true, hint: "會寫進簽核紀錄，業務重新確認時看得到。" }) +
            field("f-dno", "圖號", input("f-dno", base.case.drawing_no, "text", ' maxlength="60"')))
        : section("02", "案件資料",
            field("f-sales", "業務", '<select id="f-sales"><option value="">請選擇</option></select>', { req: true, hint: "誰提出這個開發。系統會用 LINE 通知他確認。" }) +
            field("f-func", "產品功能描述", '<textarea id="f-func" rows="3" maxlength="1000" placeholder="業務口頭說的需求，先幫他寫下來"></textarea>', { hint: "業務簽名時可以補充。" })) +
          section("03", "開發欄",
            field("f-dno", "圖號", input("f-dno", "", "text", ' maxlength="60"')) +
            field("f-init", "初估（原始）圖面", input("f-init", "", "text", ' maxlength="100" placeholder="例如：版次 1 初估圖"')) +
            field("f-quote", "報價完成時間", input("f-quote", "", "date")) +
            field("f-notes", "開發備註", '<textarea id="f-notes" rows="2" maxlength="500" placeholder="會寫進紀錄表的「開發部進度紀錄」"></textarea>'), "選填")) +
      '<div class="form-actions"><button type="button" class="primary" id="f-go">' + (isRev ? "送給業務重新確認" : "送給業務") + '</button></div></form>';
    showFlash();
    if (isRev) addCopy(base.case.case_no);

    if (!isRev) people().then(function (p) {
      var sel = $("#f-sales", view); if (!sel) return;
      // 最近送過的業務放最上面，少滑一點也比較不會選錯同名的人
      var recent = (C.store.get("dev-recent-sales") || []).map(function (id) { return p.users.filter(function (u) { return u.id === id; })[0]; }).filter(Boolean);
      function addTo(parent, u) { var o = document.createElement("option"); o.value = u.id; o.textContent = u.name; parent.appendChild(o); }
      if (recent.length) {
        var g1 = document.createElement("optgroup"); g1.label = "最近送過"; recent.forEach(function (u) { addTo(g1, u); }); sel.appendChild(g1);
        var g2 = document.createElement("optgroup"); g2.label = "全部同仁"; p.users.forEach(function (u) { if (recent.indexOf(u) < 0) addTo(g2, u); }); sel.appendChild(g2);
      } else p.users.forEach(function (u) { addTo(sel, u); });
      if (restoreCreateDraft()) flash("info", "已帶入上次沒送出的內容；圖面要重新選擇。");
      var t = null;
      $(".dev-form", view).addEventListener("input", function () { clearTimeout(t); t = setTimeout(saveCreateDraft, 400); });
      $(".dev-form", view).addEventListener("change", function () { clearTimeout(t); t = setTimeout(saveCreateDraft, 400); });
    }).catch(function (e) { flash("error", errText(e)); });

    var listEl = $("#f-items", view);
    function itemHtml(it, i) {
      var n = d.items.length;
      return '<div class="dev-item" data-i="' + i + '">' +
        '<div class="dev-item-head"><span class="dev-item-no">品項 ' + (i + 1) + (n > 1 ? " / " + n : "") + '</span>' +
        (!isRev && n > 1 ? '<button type="button" class="dev-text-btn dev-danger-text dev-item-del" data-del="' + i + '">移除</button>' : "") + '</div>' +
        (it.old ? '<p class="hint-text dev-hint dev-item-old">目前圖面：' + esc(it.old.file_name) + '</p>' : "") +
        '<div class="field"><div class="dev-upload"><label class="secondary dev-file">' + (isRev ? "換成修改後的圖面" : it.file ? "換一張圖面" : "選擇 PDF 或圖片") +
        '<input type="file" id="f-file-' + i + '" data-file="' + i + '" accept="application/pdf,image/png,image/jpeg"></label>' +
        (isRev && it.file ? '<button type="button" class="dev-text-btn" data-undo="' + i + '">沿用原圖</button>' : "") + '</div>' +
        '<p class="hint-text dev-hint" data-msg="' + i + '">' + (it.file ? esc("已載入：" + it.file.name) : isRev ? "沒有換圖就沿用原圖。" : "") + '</p>' +
        '<p class="field-error" data-for="f-file-' + i + '"></p></div>' +
        field("f-name-" + i, "樣品名稱", input("f-name-" + i, it.name, "text", ' maxlength="100" data-name="' + i + '" placeholder="選好圖面會自動帶入圖名"'), { req: true }) +
        '<div class="dev-item-place" data-place="' + i + '"' + (it.file ? "" : " hidden") + '>' +
        '<p class="hint-text dev-hint dev-place-hint" data-placemsg="' + i + '">' + placeMsg(it) + '</p>' +
        '<div class="dev-place"><canvas aria-label="品項 ' + (i + 1) + ' 圖面預覽"></canvas><div class="dev-box" tabindex="0" role="group" aria-label="品項 ' + (i + 1) + ' 簽名框：方向鍵移動，Shift＋方向鍵調整大小">' +
        '<div class="dev-box-head"><span>業務</span><span>設計</span><span>主管</span></div><div class="dev-box-cells"><span></span><span></span><span></span></div>' +
        '<div class="dev-box-handle" aria-hidden="true"></div></div></div>' +
        '<div class="dev-zoom"><canvas aria-label="品項 ' + (i + 1) + ' 簽名框放大"></canvas><span class="dev-zoom-cap">放大確認：簽名會寫在藍框的三格裡</span></div>' +
        '<div class="field"><div class="choices"><label class="chip"><input type="checkbox" data-grid="' + i + '"' + (it.box.grid ? " checked" : "") + '><span>圖面上沒有章，幫我畫出簽名框</span></label>' +
        '<label class="chip"><input type="checkbox" id="f-boxok-' + i + '" data-boxok="' + i + '"' + (it.boxOk ? " checked" : "") + '><span>簽名框已對準章格</span></label></div>' +
        '<p class="field-error" data-for="f-boxok-' + i + '"></p></div></div>' +
        '</div>';
    }
    function placeMsg(it) {
      if (it.boxFrom === "auto") return "<b>已自動對準章格。</b>看下面的放大圖，三格要對到圖上的「業務｜設計｜主管」；不對就拖藍框調整。";
      if (/moved|hand/.test(it.boxFrom || "")) return "<b>已調整藍框。</b>看下面的放大圖，三格要對到圖上的「業務｜設計｜主管」。";
      if (it.boxFrom === "old") return "<b>沿用上一版的章格位置。</b>看放大圖確認；圖框有移動就拖藍框調整。";
      return "<b>對準章格：</b>圖上找不到「業務｜設計｜主管」，請拖藍框到章格的位置，拖右下角圓點調整大小（「設計」格留白）。圖上沒有章就勾「幫我畫出簽名框」。";
    }
    function paint() {
      listEl.innerHTML = d.items.map(itemHtml).join("");
      d.items.forEach(function (it, i) { if (it.canvas) bindPlace(i); });
      var add = $("#f-add", view), full = d.items.length >= 10;
      if (add) { add.hidden = full; var lim = $("#f-add-limit", view); if (lim) lim.hidden = !full; }
    }
    function bindPlace(i) {
      var it = d.items[i], wrap = $('[data-place="' + i + '"]', view), cv = $("canvas", wrap), boxEl = $(".dev-box", wrap);
      cv.width = it.canvas.width; cv.height = it.canvas.height; cv.getContext("2d").drawImage(it.canvas, 0, 0);
      wrap.hidden = false;
      var zc = $(".dev-zoom canvas", wrap), zq = 0;
      function showBox() {
        boxEl.style.left = it.box.x * 100 + "%"; boxEl.style.top = it.box.y * 100 + "%";
        boxEl.style.width = it.box.w * 100 + "%"; boxEl.style.height = it.box.h * 100 + "%";
        if (!zq) zq = requestAnimationFrame(function () { zq = 0; drawZoom(zc, it); });
      }
      showBox();
      var dragging = null;
      boxEl.addEventListener("pointerdown", function (e) {
        e.preventDefault(); boxEl.setPointerCapture(e.pointerId);
        var r = cv.getBoundingClientRect();
        dragging = { mode: e.target.classList.contains("dev-box-handle") ? "size" : "move", sx: e.clientX, sy: e.clientY, b: Object.assign({}, it.box), W: r.width, H: r.height };
      });
      boxEl.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        var dx = (e.clientX - dragging.sx) / dragging.W, dy = (e.clientY - dragging.sy) / dragging.H, b = dragging.b;
        if (dragging.mode === "move") { it.box.x = clamp(b.x + dx, 0, 1 - b.w); it.box.y = clamp(b.y + dy, 0, 1 - b.h); }
        else { it.box.w = clamp(b.w + dx, 0.06, 1 - b.x); it.box.h = clamp(b.h + dy, 0.04, 1 - b.y); }
        showBox();
      });
      // 鍵盤：方向鍵移動、Shift＋方向鍵調整大小（電腦上比拖曳精準）
      boxEl.addEventListener("keydown", function (e) {
        var k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!k) return;
        e.preventDefault();
        var st = e.altKey ? 0.002 : 0.005, b = it.box;
        if (e.shiftKey) { b.w = clamp(b.w + k[0] * st, 0.06, 1 - b.x); b.h = clamp(b.h + k[1] * st, 0.04, 1 - b.y); }
        else { b.x = clamp(b.x + k[0] * st, 0, 1 - b.w); b.y = clamp(b.y + k[1] * st, 0, 1 - b.h); }
        it.boxFrom = "hand"; showBox();
        var pm = $('[data-placemsg="' + i + '"]', view); if (pm) pm.innerHTML = placeMsg(it);
      });
      function endDrag() {
        if (dragging) { it.boxFrom = "hand"; var pm = $('[data-placemsg="' + i + '"]', view); if (pm) pm.innerHTML = placeMsg(it); }
        dragging = null;
      }
      boxEl.addEventListener("pointerup", endDrag); boxEl.addEventListener("pointercancel", endDrag);
    }
    // 放大圖：藍框四周多留一點，畫出三格，讓新產品開發簽名會落在哪裡
    function drawZoom(zc, it) {
      if (!zc || !it.canvas) return;
      var W = it.canvas.width, H = it.canvas.height, b = it.box;
      var mx = b.w * 0.25, my = b.h * 0.35;
      var sx = Math.max(0, (b.x - mx) * W), sy = Math.max(0, (b.y - my) * H);
      var sw = Math.min(W - sx, (b.w + mx * 2) * W), sh = Math.min(H - sy, (b.h + my * 2) * H);
      var out = 640, scale = out / Math.max(sw, 1);
      zc.width = out; zc.height = Math.max(1, Math.round(sh * scale));
      var x = zc.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, zc.width, zc.height);
      x.drawImage(it.canvas, sx, sy, sw, sh, 0, 0, zc.width, zc.height);
      var bx = (b.x * W - sx) * scale, by = (b.y * H - sy) * scale, bw = b.w * W * scale, bh = b.h * H * scale, cw = bw / 3;
      x.strokeStyle = "#1f3a60"; x.lineWidth = 3; x.setLineDash([]);
      x.strokeRect(bx, by, bw, bh);
      x.lineWidth = 2; x.setLineDash([6, 4]); x.beginPath();
      x.moveTo(bx + cw, by); x.lineTo(bx + cw, by + bh); x.moveTo(bx + cw * 2, by); x.lineTo(bx + cw * 2, by + bh);
      x.moveTo(bx, by + bh * 0.32); x.lineTo(bx + bw, by + bh * 0.32); x.stroke(); x.setLineDash([]);
    }
    function loadFile(i, f) {
      var it = d.items[i], msg = $('[data-msg="' + i + '"]', view);
      if (f.size > 20971520) { msg.textContent = "檔案超過 20MB，請壓縮後再上傳。"; return; }
      if (!/^(application\/pdf|image\/png|image\/jpeg)$/.test(f.type) && !/\.(pdf|png|jpe?g)$/i.test(f.name)) { msg.textContent = "只能上傳 PDF、PNG 或 JPG。"; return; }
      msg.textContent = "讀取中…";
      Promise.all([f.arrayBuffer().then(P.sha256), P.readDrawing(f, f.name)]).then(function (r) {
        var dup = d.items.some(function (o, j) { return j !== i && o.sha === r[0]; });
        if (dup) { msg.textContent = "這張圖和其他品項相同，每個品項要上傳自己的圖面。"; return; }
        if (it.old && it.old.sha256 === r[0]) { msg.textContent = "這張圖和原圖一模一樣，請選修改後的圖面。"; return; }
        var nameEl = $("#f-name-" + i, view), cur = nameEl ? nameEl.value.trim() : it.name;
        it.file = f; it.sha = r[0]; it.canvas = r[1].canvas; it.boxOk = false;
        if (r[1].stamp) { it.box = Object.assign({}, r[1].stamp, { grid: false }); it.boxFrom = "auto"; }
        else it.boxFrom = it.old ? "old" : "none";
        var from = "";
        if (!cur || it.auto) {
          if (r[1].title) { it.name = r[1].title; from = "已從圖面的「圖名」帶入樣品名稱，請確認。"; }
          else { it.name = f.name.replace(/\.[^.]+$/, "").slice(0, 100); from = "圖面上讀不到圖名，先用檔名當樣品名稱，請確認。"; }
          it.auto = true;
        } else it.name = cur;
        if (nameEl) nameEl.value = it.name;
        paint();
        $('[data-msg="' + i + '"]', view).textContent = "已載入：" + f.name + (from ? "\n" + from : "");
        saveCreateDraftSoon();
      }).catch(function (e) { msg.textContent = "讀不到這個檔案：" + errText(e); });
    }
    var draftT = null;
    function saveCreateDraftSoon() { if (isRev) return; clearTimeout(draftT); draftT = setTimeout(saveCreateDraft, 400); }
    listEl.addEventListener("change", function (e) {
      var t = e.target;
      if (t.hasAttribute("data-file") && t.files[0]) loadFile(+t.getAttribute("data-file"), t.files[0]);
      if (t.hasAttribute("data-grid")) d.items[+t.getAttribute("data-grid")].box.grid = t.checked;
      if (t.hasAttribute("data-boxok")) d.items[+t.getAttribute("data-boxok")].boxOk = t.checked;
    });
    listEl.addEventListener("input", function (e) {
      var t = e.target; if (!t.hasAttribute("data-name")) return;
      var it = d.items[+t.getAttribute("data-name")]; it.name = t.value; it.auto = !t.value.trim();
    });
    listEl.addEventListener("click", function (e) {
      var t = e.target.closest("[data-del],[data-undo]"); if (!t) return;
      if (t.hasAttribute("data-del")) { d.items.splice(+t.getAttribute("data-del"), 1); paint(); saveCreateDraftSoon(); }
      else { var it = d.items[+t.getAttribute("data-undo")]; it.file = null; it.sha = null; it.canvas = null; it.box = Object.assign({}, it.old.stamp_box); paint(); }
    });
    var addBtn = $("#f-add", view);
    if (addBtn) addBtn.onclick = function () {
      if (d.items.length >= 10) return;
      d.items.push(newItem()); paint();
      var last = $('[data-i="' + (d.items.length - 1) + '"]', view);
      if (last) { last.scrollIntoView({ block: "center", behavior: "smooth" }); var fi = $(".dev-file", last); if (fi) fi.focus(); }
    };
    paint();
    listEl.addEventListener("dev-repaint", paint);
    // 電腦：一次拖進多個檔案，依序放到還沒有圖的品項，不夠就自動加品項（改版時只換對應的品項）
    var form = $(".dev-form", view);
    form.addEventListener("dragover", function (e) { if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], "Files") >= 0) { e.preventDefault(); form.classList.add("is-drop"); } });
    form.addEventListener("dragleave", function (e) { if (e.target === form) form.classList.remove("is-drop"); });
    form.addEventListener("drop", function (e) {
      form.classList.remove("is-drop");
      var files = e.dataTransfer && Array.prototype.slice.call(e.dataTransfer.files || []); if (!files || !files.length) return;
      e.preventDefault();
      var slot = e.target.closest && e.target.closest("[data-i]"), start = slot ? +slot.getAttribute("data-i") : -1;
      var targets = [];
      files.forEach(function (f, n) {
        var i = start >= 0 && n === 0 ? start : -1;
        if (i < 0) for (var j = 0; j < d.items.length; j++) { if (!d.items[j].file && targets.indexOf(j) < 0) { i = j; break; } }
        if (i < 0 && !isRev && d.items.length < 10) { d.items.push(newItem()); i = d.items.length - 1; }
        if (i >= 0) targets.push(i);
      });
      paint();
      targets.forEach(function (i, n) { loadFile(i, files[n]); });
      if (files.length > targets.length) flash("info", "最多 10 個品項，多的 " + (files.length - targets.length) + " 個檔案沒有加入。");
    });

    $("#f-go", view).onclick = async function () {
      clearErrors();
      var bad = [];
      d.items.forEach(function (it, i) {
        if (!isRev && !it.file) bad.push(["f-file-" + i, "請選擇品項 " + (i + 1) + " 的圖面。"]);
        if (!it.name.trim()) bad.push(["f-name-" + i, "請填寫樣品名稱。"]);
        if (it.file && !it.boxOk) bad.push(["f-boxok-" + i, "請看放大圖確認簽名框對準章格，再打勾。"]);
      });
      if (isRev) {
        if (!d.items.some(function (it) { return it.file; })) bad.push(["f-file-0", "請至少換一張修改後的圖面。"]);
        if (!$("#f-revnote", view).value.trim()) bad.push(["f-revnote", "請填寫修改說明。"]);
      } else if (!$("#f-sales", view).value) bad.push(["f-sales", "請選擇業務。"]);
      if (bad.length) { showErrors(bad); return; }
      if (!isRev) {
        // 送出前再確認一次收件人：選錯人，圖面就給了不該看的人
        var ss = $("#f-sales", view), salesName = ss.options[ss.selectedIndex].textContent;
        var ok = await C.confirm({ title: "送給 " + salesName + " 確認？", body: salesName + " 會收到 LINE 通知，確認 " + d.items.length + " 張圖面並簽名。送出後不能改業務。", ok: "送給 " + salesName });
        if (!ok) return;
      }
      var btn = $("#f-go", view), done = busyBtn(btn, "送出中…");
      var roundBox = function (b) { return { x: +b.x.toFixed(4), y: +b.y.toFixed(4), w: +b.w.toFixed(4), h: +b.h.toFixed(4), grid: !!b.grid }; };
      var firstNew = d.items.filter(function (it) { return it.file; })[0];
      if (firstNew) C.store.set("dev-last-box", roundBox(firstNew.box));
      var idP = isRev ? Promise.resolve(d.id) : rpc("dev_new_case_id");
      idP.then(function (id) {
        d.id = id;
        var rev = isRev ? base.case.rev + 1 : 1;
        // 圖面依序上傳（手機網路比較穩）
        var payload = [], chain = Promise.resolve();
        d.items.forEach(function (it, i) {
          chain = chain.then(function () {
            if (!it.file) { payload[i] = { sample_name: it.name.trim(), stamp_box: roundBox(it.box) }; return; }
            var ext = (it.file.type === "application/pdf" || /\.pdf$/i.test(it.file.name)) ? "pdf" : it.file.type === "image/png" ? "png" : "jpg";
            var path = "dev/" + id + "/drawing-r" + rev + "-i" + (i + 1) + "-" + rand() + "." + ext;
            btn.textContent = d.items.length > 1 ? "上傳圖面 " + (i + 1) + "/" + d.items.length + "…" : "送出中…";
            return upload(path, it.file).then(function () {
              payload[i] = { sample_name: it.name.trim(), file_path: path, file_name: it.file.name.slice(0, 200), sha256: it.sha, file_size: it.file.size, stamp_box: roundBox(it.box) };
            });
          });
        });
        return chain.then(function () {
          btn.textContent = "送出中…";
          if (isRev) {
            return rpc("dev_revise", { p_case: id, p_note: $("#f-revnote", view).value.trim(), p_drawing_no: $("#f-dno", view).value.trim(), p_items: payload })
              .then(function () { return base.case.case_no; });
          }
          return rpc("dev_create_case", { p_id: id, p_sales_id: $("#f-sales", view).value,
            p_func: $("#f-func", view).value.trim(), p_drawing_no: $("#f-dno", view).value.trim(), p_init_drawing: $("#f-init", view).value.trim(),
            p_quote_done: $("#f-quote", view).value || null, p_dev_note: $("#f-notes", view).value.trim(), p_items: payload });
        });
      }).then(function (no) {
        C.triggerNotify();
        ui.flash = { type: "success", no: no, text: isRev ? "已改版，業務會收到 LINE 通知重新確認。" : "已送出，業務會收到 LINE 通知。" };
        ui.sub = "drawing";
        C.store.remove(createDraftKey());
        if (!isRev) { var sid = $("#f-sales", view).value; C.store.set("dev-recent-sales", [sid].concat((C.store.get("dev-recent-sales") || []).filter(function (x) { return x !== sid; })).slice(0, 5)); }
        seenOne(no, "待業務確認");
        btn.textContent = "已送出";
        btn.classList.add("is-sent");
        var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
        setTimeout(function () { go("#dev/c/" + no); }, reduce ? 0 : 650);
      }).catch(function (e) { done(); flash("error", errText(e)); });
    };
  }

  function createDraftKey() { return "dev-create-draft:" + me.id; }
  var DRAFT_FIELDS = ["f-sales", "f-func", "f-dno", "f-init", "f-quote", "f-notes"];
  function saveCreateDraft() {
    var d = {}, any = false;
    DRAFT_FIELDS.forEach(function (id) { var el = $("#" + id, view); if (el && el.value) { d[id] = el.value; any = true; } });
    var names = (ui.draft && ui.draft.items || []).map(function (it) { return it.name || ""; });
    if (names.some(Boolean)) { d.items = names; any = true; }
    if (any) C.store.set(createDraftKey(), d); else C.store.remove(createDraftKey());
  }
  function restoreCreateDraft() {
    var d = C.store.get(createDraftKey()); if (!d) return false;
    var used = false;
    DRAFT_FIELDS.forEach(function (id) { var el = $("#" + id, view); if (el && d[id] && !el.value) { el.value = d[id]; used = true; } });
    if (d.items && d.items.some(Boolean) && ui.draft && ui.draft.items.length === 1 && !ui.draft.items[0].file) {
      ui.draft.items = d.items.map(function (n) { return { name: n, auto: !n, file: null, sha: null, canvas: null, box: Object.assign({}, C.store.get("dev-last-box") || SAMPLE_BOX), old: null }; });
      var el = $("#f-items", view); if (el) el.dispatchEvent(new CustomEvent("dev-repaint"));
      used = true;
    }
    return used;
  }

  function people() {
    if (!cache.people) cache.people = rpc("dev_people").catch(function (e) { cache.people = null; throw e; });
    return cache.people;
  }

  // =====================================================================
  // 開發案明細
  // =====================================================================
  function findId(no) {
    var hit = (cache.list || []).filter(function (c) { return c.case_no === no; })[0];
    if (hit) return Promise.resolve(hit.id);
    return loadList().then(function (rows) {
      var h = rows.filter(function (c) { return c.case_no === no; })[0];
      if (!h) throw new Error("找不到開發案 " + no + "，或你沒有權限查看。");
      return h.id;
    });
  }
  function needAck(d) { return d.case.status === "待業務確認" && d.case.sales_id === me.id && !d.case.acked; }
  function sigOf(d, role) { return P.currentSigs(d)[role]; }

  function renderCase(no, rev) {
    view.innerHTML = caseSkeleton();
    findId(no).then(function (id) { return rpc("dev_get", { p_case: id }); }).then(function (d) {
      ui.d = d;
      if (rev) return renderCreate(d);
      drawCase(d);
    }).catch(function (e) {
      view.innerHTML = backRow("#dev", "") + head("打不開這個開發案") + '<div class="message error">' + esc(errText(e)) + '</div>';
    });
  }

  function drawCase(d) {
    var c = d.case;
    var face = c.status === "待主管簽核" && c.face_to_face && c.sales_id === me.id;
    var locked = needAck(d), act = "";
    if (locked) act = ui.cancelOpen === c.id ? '<section class="card dev-act">' + cancelBox("x", false) + '</section>' : "";
    else if (face) act = supPanel(d, true);
    else if (c.status === "待業務確認" && c.sales_id === me.id) act = salesPanel(d);
    else if (c.status === "待主管簽核" && c.supervisor_id === me.id) act = supPanel(d, false);
    else if (c.status === "待董事長批示" && me.is_chairman) act = chairPanel(d);
    else act = statusPanel(d);
    var items = P.currentItems(d), rev = items[0] || {};
    view.innerHTML =
      backRow("#dev" + (ui.tab === "all" ? "/all" : ""), c.case_no) +
      '<div class="page-head"><h2 class="dev-title">' + esc(items.length > 1 ? rev.sample_name : c.sample_name) + '</h2>' +
      (items.length > 1 ? '<p class="dev-title-more">等共 ' + items.length + ' 個品項</p>' : "") +
      // 指紋（SHA-256）放在「簽核紀錄」；標題下方放大家看得懂的客戶與使用日期
      '<div class="dev-meta"><span class="badge status ' + (BADGE[c.status] || "") + '">' + esc(C.relabel(c.status)) + '</span>' +
      '<span class="dev-meta-info">' + metaPair("業務", c.sales_name) + (c.customer ? metaPair("客戶", c.customer) : "") + metaPair("版次", c.rev) + '</span></div></div>' +
      '<div class="card dev-progress-card">' + progressSteps(c, d.signatures.filter(function (s) { return !s.void && s.rev === c.rev; }).map(function (s) { return s.role; })) +
      urgencyHtml(c, (d.events.filter(function (e) { return e.action !== "同意機密聲明" && e.action !== "提醒"; }).pop() || {}).at) + '</div>' +
      flashBox() +
      '<div class="subtabs dev-view-tabs" role="tablist" aria-label="內容">' +
      [["drawing", "圖面"], ["form", "紀錄表"], ["log", "簽核紀錄"]].map(function (t) {
        return '<button type="button" role="tab" aria-selected="' + (ui.sub === t[0]) + '" data-sub="' + t[0] + '">' + t[1] + '</button>';
      }).join("") + '</div>' +
      '<div id="dev-view" class="dev-view"></div>' + act;
    showFlash();
    seenOne(c.case_no, c.status);
    addCopy(c.case_no);
    $$("[data-sub]", view).forEach(function (b) { b.onclick = function () { ui.sub = b.getAttribute("data-sub"); drawCase(d); }; });
    if (locked) {
      $("#dev-view", view).innerHTML = '<div class="dev-locked"><span class="dev-locked-icon" aria-hidden="true"></span>' +
        '<p>這是機密圖面，同意管制規範後才會顯示。</p><button type="button" class="secondary small" id="ack-again">閱讀管制通知</button></div>';
      $("#ack-again", view).onclick = function () { ui.cancelOpen = null; openAck(d); };
      bindPanels(d, false);
      if (ui.cancelOpen !== c.id) openAck(d);
      return;
    }
    renderPreview(d);
    bindPanels(d, face);
    gateViewed(d);
  }

  // 畫好的預覽依「案號＋版次＋簽名數＋分頁」快取：切分頁、重新整理後不用再算一次，畫面也不會跳
  function pageKey(d) {
    return d.case.id + ":" + d.case.rev + ":" + d.case.status + ":" + d.signatures.filter(function (x) { return !x.void; }).length + ":" + (ui.sub === "form" ? "form" : "drawing");
  }
  function renderPreview(d) {
    var v = $("#dev-view", view);
    if (ui.sub === "log") { v.innerHTML = logHtml(d); return; }
    var c = d.case;
    if (c.archived_at) { v.innerHTML = archivedNote(c); return; }
    ui.pages = ui.pages || {};
    var key = pageKey(d), hit = ui.pages[key];
    if (hit) { showPages(d, v, hit); return; }
    // 畫好前先放一張和圖面同比例的空白紙（紀錄表是直式），下面的按鈕不會被推下去
    v.innerHTML = '<div class="skel-paper dev-preview-skel" style="aspect-ratio:' + (ui.sub === "form" ? "210/297" : "297/210") + '">' +
      '<div class="message info loading">產生預覽中…</div></div>';
    assets(d).then(function (a) {
      if (!document.contains(v) || ui.d !== d) return;
      var multi = a.drawings.length > 1;
      var pages = ui.sub === "form" ? [{ cv: P.formCanvas(d, a.imgs), title: "紀錄表" }]
        : a.drawings.map(function (g) {
          return { cv: P.drawingCanvas(d, g.canvas, a.imgs, a.logo, g.item), name: g.item.sample_name,
            title: multi ? "品項 " + g.item.item_no + "：" + g.item.sample_name : "圖面（版次 " + c.rev + "）", caption: multi };
        });
      pages.forEach(function (pg) { pg.url = pg.cv.toDataURL("image/jpeg", 0.85); pg.ratio = pg.cv.height / pg.cv.width; pg.cv = null; });
      ui.pages = {}; ui.pages[key] = pages;   // 只留最近一份，省記憶體
      showPages(d, v, pages);
    }).catch(function (e) {
      if (!document.contains(v)) return;
      v.innerHTML = '<div class="message error"><span class="message-text">圖面讀取失敗：' + esc(errText(e)) + '</span>' +
        '<button type="button" class="message-link" id="dev-preview-retry">再試一次</button></div>';
      $("#dev-preview-retry", v).onclick = function () { renderPreview(d); };
    });
  }

  function showPages(d, v, pages) {
    var multi = pages.length > 1 || pages[0] && pages[0].caption;
    v.innerHTML = (multi ? '<nav class="dev-jump" aria-label="跳到品項">' + pages.map(function (pg, i) {
      return '<button type="button" class="dev-jump-btn" data-jump="' + i + '"><img src="' + pg.url + '" alt=""><span>品項 ' + (i + 1) + '</span></button>';
    }).join("") + '</nav>' : "") + pages.map(function (pg, i) {
      return (pg.caption ? '<p class="dev-preview-cap" data-cap="' + i + '" id="dev-pg-' + i + '"><span class="dev-item-no">品項 ' + (i + 1) + ' / ' + pages.length + '</span>' + esc(pg.name) + '</p>' : "") +
        // 提示放在圖下方的細條，不蓋住圖面右下角的標題欄
        '<button type="button" class="dev-preview" data-pg="' + i + '" aria-label="放大看' + esc(pg.title) + '"><img src="' + pg.url + '" alt="' + esc(pg.title) + '" style="aspect-ratio:1/' + pg.ratio.toFixed(4) + '">' +
        '<span class="dev-zoom-bar" aria-hidden="true"><span class="dev-zoom-tip">點圖放大，可雙指縮放</span><span class="dev-zoom-go">全螢幕檢視' +
        '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9"/></svg></span></span></button>';
    }).join("");
    $$(".dev-preview", v).forEach(function (b) { var pg = pages[+b.getAttribute("data-pg")]; b.onclick = function () { markViewed(d, +b.getAttribute("data-pg")); openViewer(pg.url, pg.title); }; });
    $$("[data-jump]", v).forEach(function (b) { b.onclick = function () { var t = $("#dev-pg-" + b.getAttribute("data-jump"), v); if (t) t.scrollIntoView({ behavior: "smooth", block: "start" }); }; });
    if (multi && ui.sub !== "form") watchViewed(d, v);
    fillThumbs(d, ui.sub === "form" ? null : pages);
  }
  // 簽名區上方的縮圖：簽名前不用捲回最上面也能再看一次圖
  function fillThumbs(d, pages) {
    var box = $("#act-thumbs", view); if (!box) return;
    if (!pages) { box.hidden = true; return; }
    box.hidden = false;
    $(".dev-thumbs-row", box).innerHTML = pages.map(function (pg, i) {
      return '<button type="button" class="dev-thumb" data-th="' + i + '" aria-label="放大看' + esc(pg.title) + '"><img src="' + pg.url + '" alt=""><span>' + (pages.length > 1 ? "品項 " + (i + 1) : "圖面") + '</span></button>';
    }).join("");
    $$("[data-th]", box).forEach(function (b) { var i = +b.getAttribute("data-th"), pg = pages[i]; b.onclick = function () { markViewed(d, i); openViewer(pg.url, pg.title); }; });
  }

  // ---------- 多個品項：記錄業務看過哪幾張圖（每張都看過才能勾「已確認」） ----------
  function viewKey(d) { return d.case.id + ":" + d.case.rev; }
  function viewSet(d) { ui.viewed = ui.viewed || {}; return (ui.viewed[viewKey(d)] = ui.viewed[viewKey(d)] || {}); }
  function markViewed(d, i) {
    var set = viewSet(d); if (set[i]) return;
    set[i] = true;
    var cap = $('.dev-preview-cap[data-cap="' + i + '"]', view);
    if (cap && !$(".dev-seen", cap)) cap.appendChild(C.el("span", "dev-seen", "已看"));
    gateViewed(d);
  }
  function watchViewed(d, v) {
    var set = viewSet(d);
    $$(".dev-preview", v).forEach(function (b) { var i = +b.getAttribute("data-pg"); if (set[i]) { set[i] = false; markViewed(d, i); } });
    if (!("IntersectionObserver" in window)) { $$(".dev-preview", v).forEach(function (b) { markViewed(d, +b.getAttribute("data-pg")); }); return; }
    // 圖面有一半以上出現在畫面上就算看過
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { markViewed(d, +e.target.getAttribute("data-pg")); io.unobserve(e.target); } });
    }, { threshold: 0.5 });
    $$(".dev-preview", v).forEach(function (b) { io.observe(b); });
  }
  function gateViewed(d) {
    var ok = $("#s-ok", view), note = $("#s-seen", view); if (!ok || !note) return;
    var total = P.currentItems(d).length; if (total < 2) return;
    var set = viewSet(d), n = Object.keys(set).filter(function (k) { return set[k]; }).length, left = total - n;
    ok.disabled = left > 0;
    if (left > 0) ok.checked = false;
    note.hidden = left <= 0;
    note.textContent = "還有 " + left + " 張圖面沒看。請在上方「圖面」往下滑，每一張都看過才能勾選。";
  }

  // 結案超過 30 天的開發案：PDF 與圖面已封存到 Google 雲端硬碟，Supabase 上的檔案已刪除（省空間）
  function archivedNote(c) {
    return '<div class="empty-state dev-archived"><p class="empty-title">圖面與 PDF 已封存到 Google 雲端硬碟</p>' +
      '<p class="empty-hint">' + esc(fmtDay(c.archived_at)) + ' 封存在「圖面申請備份／開發確認封存／' + esc(String(c.closed_at || "").slice(0, 4)) + '」，檔名以 ' + esc(c.case_no) +
      ' 開頭。需要時請向開發部索取；資料欄與簽核紀錄仍可在這裡查看。</p></div>';
  }

  function logHtml(d) {
    var ROLE = { design: "設計", sales: "業務", supervisor: "主管", chair: "最高主管", sales_cancel: "業務取消", dev_cancel: "開發取消" };
    var rows = d.events.slice().reverse().map(function (e) {
      var bad = /退回|否決|取消/.test(e.action);
      return '<li><span class="t-time">' + esc(fmtFull(e.at)) + '・版次 ' + e.rev + '</span>' +
        '<span class="t-what">' + esc(C.relabel(e.action)) + '・' + esc(e.actor_name) + '</span>' +
        (e.note ? '<span class="t-note' + (bad ? " reject" : "") + '">' + esc(C.relabel(e.note)) + '</span>' : "") + '</li>';
    }).join("");
    var byRev = {};
    d.revisions.forEach(function (r) { (byRev[r.rev] = byRev[r.rev] || []).push(r); });
    var revs = Object.keys(byRev).map(Number).sort(function (a, b) { return b - a; }).map(function (rv) {
      var rows = byRev[rv], r0 = rows[0], multi = rows.length > 1;
      return '<dt>版次 ' + rv + '</dt><dd>' + esc(fmtFull(r0.created_at)) + '・' + esc(r0.by_name) + '・' + esc(r0.note || "") +
        rows.map(function (r) {
          return '<br><span class="dev-hash mono">' + (multi ? esc("品項 " + (r.item_no || 1) + "：" + (r.sample_name || "")) + '<br>' : "") +
            esc(r.file_name) + '<br>SHA-256 ' + esc(r.sha256) + '</span>';
        }).join("") + '</dd>';
    }).join("");
    var voided = d.signatures.filter(function (s) { return s.void; });
    var vHtml = voided.length ? '<h3 class="dev-block-title">已作廢的簽名</h3><ul class="timeline">' + voided.map(function (s) {
      return '<li class="dev-void"><span class="t-time">' + esc(fmtFull(s.signed_at)) + '</span><span class="t-what">版次 ' + s.rev + '　' + ROLE[s.role] + '・' + esc(s.signer_name) + '</span><span class="t-note">改版後失效</span></li>';
    }).join("") + '</ul>' : "";
    return '<div class="card dev-log-card"><h3 class="dev-block-title">操作紀錄</h3><ul class="timeline dev-log">' + rows + '</ul>' +
      '<h3 class="dev-block-title">圖面版本</h3><dl class="detail">' + revs + '</dl>' + vHtml +
      '<p class="muted">紀錄只能新增，不能修改或刪除。</p></div>';
  }

  // ---------- 機密圖面管制通知（業務看圖、填表前，每個開發案同意一次） ----------
  var SHIELD = '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 2.8l7.2 2.7v5.6c0 4.6-3 8.6-7.2 10.1-4.2-1.5-7.2-5.5-7.2-10.1V5.5z"/><path d="M12 8v4.6M12 15.8v.2"/></svg>';
  function openAck(d) {
    if ($(".ack-backdrop")) return;
    var bd = document.createElement("div");
    bd.className = "sheet-backdrop ack-backdrop";
    bd.innerHTML = '<div class="sheet ack" role="dialog" aria-modal="true" aria-labelledby="ack-title">' +
      '<div class="ack-icon">' + SHIELD + '</div>' +
      '<h3 class="ack-title" id="ack-title">' + esc(ACK_TITLE) + '</h3>' +
      '<p class="ack-body">' + esc(ACK_BODY) + '</p>' +
      '<label class="ack-check"><input type="checkbox" id="ack-ok"><span>' + esc(ACK_CHECK) + '</span></label>' +
      '<button type="button" class="primary ack-go" id="ack-go" disabled>確認並繼續</button>' +
      // 取消是另一件事，不跟同意放在同一組選項裡
      '<div class="ack-alt"><button type="button" class="dev-text-btn dev-danger-text" id="ack-cancel">客戶不需要了？取消此開發</button>' +
      '<a class="ack-back" href="#dev">返回清單</a></div></div>';
    document.body.appendChild(bd); document.documentElement.classList.add("sheet-open");
    var cb = $("#ack-ok", bd), cc = $("#ack-cancel", bd), btn = $("#ack-go", bd);
    function close() { document.documentElement.classList.remove("sheet-open"); bd.remove(); }
    cb.onchange = function () { btn.disabled = !cb.checked; };
    $(".ack-back", bd).onclick = close;
    // 取消：不用看圖，直接到取消原因（要寫原因並簽名）
    cc.onclick = function () { close(); ui.cancelOpen = d.case.id; drawCase(d); var t = $("#x", view); if (t) { t.scrollIntoView({ block: "center" }); t.focus(); } };
    btn.onclick = function () {
      if (!cb.checked) return;
      btn.disabled = true;
      rpc("dev_ack", { p_case: d.case.id, p_statement: ACK_CHECK }).then(function () {
        close(); d.case.acked = true; reload(d.case.case_no);
      }).catch(function (e) { btn.disabled = false; close(); flash("error", errText(e)); });
    };
    setTimeout(function () { cb.focus(); }, 50);
  }
  function hideAck() { var a = $(".ack-backdrop"); if (a) { a.remove(); document.documentElement.classList.remove("sheet-open"); } }

  function cancelBox(id, hidden) {
    return reasonBox(id, "取消原因（必填，下一步要手寫簽名）", ["客戶不需要了", "客戶改用現有產品", "價格不符", "交期來不及"],
      "例如：客戶改用現有的 0.5m 款", "取消此開發並簽名", hidden);
  }

  // ---------- 業務：確認圖面、填資料欄、簽名 ----------
  function salesDraftKey(no) { return "dev-sales-draft:" + me.id + ":" + no; }
  var SALES_FIELDS = { "s-customer": "customer", "s-contact": "contact", "s-phone": "phone", "s-mobile": "mobile", "s-fax": "fax",
    "s-project": "project", "s-site": "site", "s-qty": "qty", "s-func": "func", "s-use": "use_date", "s-quote": "quote_date" };
  function salesPanel(d) {
    var c = Object.assign({}, d.case), draft = C.store.get(salesDraftKey(c.case_no));
    if (draft) { Object.keys(draft).forEach(function (k) { c[k] = draft[k]; }); ui.draftRestored = true; }
    // 選填的客戶資料收在「更多客戶資料」；已有內容就先打開
    var moreOpen = ["contact", "phone", "mobile", "fax", "project", "site", "qty", "quote_date"].some(function (k) { return c[k]; });
    return '<section class="card dev-act dev-form" id="dev-act">' +
      section("01", "資料欄",
        '<p class="hint-text dev-section-hint">先點上面的圖放大看尺寸。圖面或名稱不對，按下方「退回修改」請開發改圖。</p>' +
        itemsField(d) +
        '<div class="field" id="s-cust-wrap" hidden><label>帶入以前的客戶</label><div class="reason-chips" id="s-cust"></div></div>' +
        field("s-customer", "客戶名稱", input("s-customer", c.customer, "text", ' maxlength="100"'), { req: true }) +
        field("s-func", "產品功能描述", '<textarea id="s-func" rows="4" maxlength="1000">' + esc(c.func) + '</textarea>', { req: true, hint: "開發已先寫好，可以補充。" }) +
        field("s-use", "預計使用（出貨）時間", input("s-use", c.use_date, "date"), { req: true }) +
        '<details class="dev-more" id="s-more"' + (moreOpen ? " open" : "") + '><summary><span class="dev-more-title">更多客戶資料</span>' +
        '<span class="dev-more-sub">選填：連絡人、電話、工程、數量</span></summary><div class="dev-more-body">' +
        '<div class="dev-grid2">' + field("s-contact", "連絡人", input("s-contact", c.contact, "text", ' maxlength="50"')) + field("s-phone", "電話", input("s-phone", c.phone, "tel", ' maxlength="30"')) + '</div>' +
        '<div class="dev-grid2">' + field("s-mobile", "手機", input("s-mobile", c.mobile, "tel", ' maxlength="30"')) + field("s-fax", "傳真", input("s-fax", c.fax, "tel", ' maxlength="30"')) + '</div>' +
        field("s-project", "工程名稱", input("s-project", c.project, "text", ' maxlength="100"')) +
        '<div class="dev-grid2">' + field("s-site", "工程地點", input("s-site", c.site, "text", ' maxlength="100"')) + field("s-qty", "預計數量", input("s-qty", c.qty, "text", ' maxlength="50" placeholder="例如：200 支"')) + '</div>' +
        field("s-quote", "預計報價時間", input("s-quote", c.quote_date, "date")) +
        '<div class="field"><div class="choices"><label class="chip"><input type="checkbox" id="s-sample"' + (c.is_sample ? " checked" : "") + '><span>樣品</span></label></div></div>' +
        '</div></details>') +
      section("02", "確認並簽名", thumbsHtml() +
        '<div class="field"><label class="dev-confirm"><input type="checkbox" id="s-ok"><span>' + esc(confirmText(d, "的尺寸與規格，同意依此圖製作。")) + '</span></label>' +
        '<p class="hint-text dev-hint" id="s-seen" hidden></p>' +
        '<p class="field-error" data-for="s-ok"></p></div>' +
        '<div class="review-actions"><button type="button" class="danger" id="s-return">退回修改</button>' +
        '<button type="button" class="primary" id="s-sign">簽名確認</button></div>' +
        reasonBox("r", "需要修改的地方（必填，會通知開發）", ["尺寸需要調整", "孔位需要調整", "材質需要確認", "請再跟我討論"],
          "例如：插銷孔要往下移 10mm", "確認退回", true) +
        '<button type="button" class="dev-text-btn dev-danger-text" id="s-cancel">取消此開發</button>' + cancelBox("x", true)) +
      '</section>';
  }

  // 品項（樣品名稱由開發部決定；不對請按「需要修改」）
  function itemsField(d) {
    var items = P.currentItems(d);
    return '<div class="field"><label>樣品名稱' + (items.length > 1 ? "（" + items.length + " 個品項）" : "") + '</label>' +
      (items.length > 1 ? '<ol class="dev-item-list">' + items.map(function (it) { return '<li>' + esc(it.sample_name) + '</li>'; }).join("") + '</ol>'
        : '<p class="dev-item-single">' + esc((items[0] || {}).sample_name || d.case.sample_name) + '</p>') +
      '<p class="hint-text dev-hint">樣品名稱由開發部依圖面填寫；名稱或圖面不對請按下方「退回修改」。</p></div>';
  }
  function thumbsHtml() {
    return '<div class="dev-thumbs" id="act-thumbs" hidden><p class="hint-text dev-hint">簽名前再看一次（點圖放大）</p><div class="dev-thumbs-row"></div></div>';
  }
  function decideOpt(v, sub) {
    return '<label class="dev-decide-opt"><input type="radio" name="m-dec" value="' + v + '"><span><b>' + v + '</b><small>' + sub + '</small></span></label>';
  }
  // 確認文字：多個品項時寫明張數（不是「本圖面」）
  function confirmText(d, tail) {
    var n = P.currentItems(d).length, rev = d.case.rev;
    return "我已確認" + (n > 1 ? "本案 " + n + " 張圖面" : "本圖面") + "（版次 " + rev + "）" + tail;
  }
  function supPanel(d, face) {
    var c = d.case, ss = sigOf(d, "sales");
    var rows = [["品項", P.currentItems(d).map(function (it, i, a) { return (a.length > 1 ? (i + 1) + ". " : "") + it.sample_name; }).join("\n")], ["客戶", c.customer], ["工程", [c.project, c.site].filter(Boolean).join("・")], ["數量", c.qty + (c.is_sample ? "（樣品）" : "")],
      ["預計使用", String(c.use_date || "").replace(/-/g, "/")], ["產品功能", c.func], ["業務簽名", ss ? c.sales_name + "・" + fmtFull(ss.signed_at) : ""]]
      .filter(function (r) { return r[1]; });
    return '<section class="card dev-act dev-form" id="dev-act">' +
      (face ? '<div class="message info dev-face"><span class="message-text">當面簽：由 <b>' + esc(c.supervisor_name) + '</b> 在 ' + esc(c.sales_name) +
        ' 的手機上簽名，簽名記在 ' + esc(c.supervisor_name) + ' 名下。請把手機交給 ' + esc(c.supervisor_name) + '。</span></div>' : "") +
      section("01", "業務填寫的資料", '<dl class="detail">' + rows.map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join("") + '</dl>') +
      // 先選決定，第二步只出現這個決定需要的欄位
      section("02", "你的決定",
        '<fieldset class="field"><legend class="sr-only">你的決定</legend><div class="dev-decide" id="m-dec">' +
        decideOpt("同意開發", "照這" + (P.currentItems(d).length > 1 ? "些" : "張") + "圖開發。下一步簽名。") +
        decideOpt("退回修改", "圖面要改。開發改版後會再送業務確認，不用簽名。") +
        decideOpt("否決", "本案不開發，直接結案。要寫原因並簽名。") + '</div>' +
        '<p class="field-error" data-for="m-dec"></p></fieldset>' +
        '<div id="m-step2" hidden>' + thumbsHtml() +
        '<div id="m-reason-wrap" hidden>' + field("m-reason", "否決原因", '<textarea id="m-reason" rows="2" maxlength="500"></textarea>', { req: true, hint: "會通知開發與業務。" }) + '</div>' +
        '<div class="field" id="m-chair-wrap" hidden><div class="choices"><label class="chip"><input type="checkbox" id="m-chair"><span>需最高主管批示</span></label></div>' +
        '<p class="hint-text dev-hint">偶爾需要時才勾，勾了會再送最高主管簽。</p></div>' +
        '<div class="field"><label class="dev-confirm"><input type="checkbox" id="m-ok"><span>' + esc(confirmText(d, "與紀錄表內容。")) + '</span></label>' +
        '<p class="field-error" data-for="m-ok"></p></div>' +
        '<div class="review-actions"><button type="button" class="primary" id="m-sign">簽名同意</button></div></div>' +
        reasonBox("r", "需要修改的地方（必填，會通知開發與業務）", ["尺寸需要調整", "請先和業務確認需求", "材質需要確認"],
          "例如：長度改 0.3m 再送來", "確認退回", true) +
        (face ? '<button type="button" class="dev-text-btn" id="m-noface">主管不在旁邊，改傳 LINE</button>' : "")) +
      '</section>';
  }

  function chairPanel(d) {
    var sup = sigOf(d, "supervisor");
    return '<section class="card dev-act dev-form" id="dev-act">' +
      section("01", "最高主管批示",
        '<p class="hint-text dev-section-hint">' + esc(sup ? sup.signer_name : "主管") + ' 已同意開發，並請最高主管批示。</p>' +
        field("c-note", "批示", '<textarea id="c-note" rows="3" maxlength="500" placeholder="可不填"></textarea>') +
        '<div class="dev-act-buttons"><button type="button" class="primary" id="c-sign">簽名批示</button></div>') + '</section>';
  }

  // 開發可以提醒任何人；業務簽完後可以提醒主管或最高主管
  function canRemind(c) { return isDev() || (c.sales_id === me.id && (c.status === "待主管簽核" || c.status === "待董事長批示")); }
  function statusPanel(d) {
    var c = d.case, body = "";
    var reason = function (who, text) { return '<p class="external dev-reason">' + esc(who) + '：' + esc(text) + '</p>'; };
    var pdfBtns = function (shareLabel) {
      if (c.archived_at) return '<p class="hint-text">PDF 已封存到 Google 雲端硬碟（' + esc(fmtDay(c.archived_at)) + '），需要時請向開發部索取。</p>';
      return '<div class="review-actions"><button type="button" class="secondary" id="d-share">' + shareLabel + '</button>' +
        '<button type="button" class="primary" id="d-pdf">下載 PDF</button></div>' +
        '<p class="hint-text dev-hint">在 LINE 裡下載不了時，改按「' + shareLabel.replace(/（.*）/, "") + '」，或用手機瀏覽器開啟。</p>';
    };
    var s = P.currentSigs(d);
    if (c.status === "已結案") {
      return '<section class="card dev-act"><h3 class="dev-act-title">本案已結案</h3><p class="hint-text">有問題請洽開發部。</p></section>';
    }
    if (c.status === "開發取消") {
      body = '<h3 class="dev-act-title">開發取消此開發案</h3>' + (s.dev_cancel ? reason(s.dev_cancel.signer_name, s.dev_cancel.reason) : "") +
        '<p class="hint-text">業務與主管那邊只顯示「已結案」，看不到取消原因與這份 PDF。</p>' +
        (c.archived_at ? '<p class="hint-text">PDF 已封存到 Google 雲端硬碟。</p>' : '<div class="dev-act-buttons"><button type="button" class="primary" id="d-pdf">下載 PDF</button></div>');
    } else if (c.status === "業務取消") {
      body = '<h3 class="dev-act-title">業務取消此開發</h3>' + (s.sales_cancel ? reason(s.sales_cancel.signer_name, s.sales_cancel.reason) : "") +
        '<p class="hint-text">PDF 會蓋「業務取消此開發」章，留存備查。</p>' + pdfBtns("分享");
    } else if (c.status === "已簽認") {
      var nItems = P.currentItems(d).length;
      body = '<h3 class="dev-act-title">已簽認，可交工固製作</h3><p class="hint-text">PDF 共 ' + (nItems + 2) + ' 頁：紀錄表、' +
        (nItems > 1 ? nItems + " 張圖面" : "圖面") + '（含簽名）、簽核紀錄。</p>' + pdfBtns("分享（傳給工固）");
    } else if (c.status === "主管否決") {
      body = '<h3 class="dev-act-title">主管否決，本案不開發</h3>' + (s.supervisor ? reason(s.supervisor.signer_name, s.supervisor.reason) : "") + pdfBtns("分享");
    } else if (c.status === "退回修改") {
      var r = d.events.filter(function (e) { return e.action === "退回修改"; }).pop();
      body = '<h3 class="dev-act-title">退回修改</h3>' + (r ? reason(r.actor_name, r.note) : "") +
        (isDev() ? '<div class="dev-act-buttons"><button type="button" class="primary" id="d-rev">上傳修改後的圖面</button></div>'
          : '<p class="hint-text">等開發改圖後會再用 LINE 通知你。</p>') +
        (c.sales_id === me.id ? '<button type="button" class="dev-text-btn dev-danger-text" id="s-cancel">取消此開發</button>' + cancelBox("x", true) : "");
    } else {
      var waitWho = c.status === "待業務確認" ? c.sales_name : c.status === "待主管簽核" ? c.supervisor_name : "最高主管";
      body = '<h3 class="dev-act-title">等 ' + esc(waitWho) + (c.status === "待業務確認" ? " 確認" : c.status === "待主管簽核" ? " 簽核" : " 批示") + '</h3>' +
        '<p class="hint-text">對方會收到 LINE 通知。' + (canRemind(c) ? "太久沒處理可以再提醒一次（12 小時內一次）。" : "") + '</p>' +
        (canRemind(c) ? '<div class="dev-act-buttons"><button type="button" class="secondary" id="d-remind">提醒一次</button></div>' : "");
    }
    if (isDev() && OPEN.indexOf(c.status) >= 0) {
      body += '<div class="dev-devonly"><button type="button" class="dev-text-btn dev-danger-text" id="d-cancel">取消此開發</button>' +
        '<p class="hint-text">只有開發部看得到這個選項。取消後業務那邊只顯示「已結案」，不會收到通知。</p>' +
        reasonBox("dx", "取消原因（必填，下一步要手寫簽名）", ["業務口頭表示不做了", "客戶不需要了", "重複建案", "併入其他開發案"],
          "例如：業務電話告知客戶不做了", "取消此開發並簽名", true) + '</div>';
    }
    return '<section class="card dev-act">' + body + '</section>';
  }

  // ---------- 動作 ----------
  function reload(no) { ui.cancelOpen = null; cache.list = null; renderCase(no); }
  function after(no, text, closed, st) {
    C.triggerNotify();
    C.store.remove(salesDraftKey(no));
    if (st) seenOne(no, st);
    // 否決、取消、退回不是「成功」的好消息：用一般提示色
    ui.flash = { type: /否決|取消|退回/.test(st || "") ? "info" : "success", no: no, text: text };
    reload(no);
    if (closed) setTimeout(function () { ensurePdf(no, true); }, 0);
  }
  // 動作失敗：錯誤寫在按鈕下方（手機上按鈕在底部，頁首的訊息看不到）；有 retry 就附「重試」，不用重簽
  var ACT_WRAP = ".review-actions, .dev-pdf-btns";
  function actError(btn, text, retry) {
    var anchor = btn && btn.isConnected ? (btn.closest(ACT_WRAP) || btn) : null;
    if (!anchor) { flash("error", text); return; }
    clearActError(btn);
    var box = C.el("div", "message error dev-act-err");
    box.setAttribute("role", "alert");
    box.appendChild(C.el("span", "message-text", text));
    if (retry) {
      var r = C.el("button", "secondary dev-retry", "重試（不用重簽）"); r.type = "button";
      r.onclick = function () { box.remove(); retry(); };
      box.appendChild(r);
    }
    anchor.insertAdjacentElement("afterend", box);
    box.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function clearActError(btn) {
    var anchor = btn && (btn.closest(ACT_WRAP) || btn);
    var next = anchor && anchor.nextElementSibling;
    if (next && next.classList.contains("dev-act-err")) next.remove();
  }
  function fail(btnDone, btn) { return function (e) { if (btnDone) btnDone(); actError(btn, errText(e)); }; }
  // 簽名後送出：失敗時保留簽名，按「重試」直接再送
  function sendSigned(btn, label, run) {
    clearActError(btn);
    var done = busyBtn(btn, label);
    run().catch(function (e) { done(); actError(btn, errText(e), function () { sendSigned(btn, label, run); }); });
  }

  function bindPanels(d, face) {
    var c = d.case, no = c.case_no;
    bindReasonChips();
    // 業務取消（資料欄、退回修改中、機密聲明選取消後）
    var sc = $("#s-cancel", view); if (sc) sc.onclick = function () { toggleBox("x"); };
    var xg = $("#x-go", view);
    if (xg) xg.onclick = function () {
      var note = needReason("x"); if (!note) return;
      signPad("取消此開發：" + me.display_name, "簽名確認取消 " + no + "（" + c.sample_name + "）").then(function (sig) {
        if (!sig) return;
        sendSigned(xg, "取消中…", function () {
          return saveSig(c.id, "sales_cancel", c.rev, sig).then(function (s) {
            return rpc("dev_sales_cancel", { p_case: c.id, p_reason: note, p_sig_path: s.path, p_sig_sha256: s.sha, p_user_agent: ua() });
          }).then(function () { ui.sub = "log"; after(no, "已取消，已用 LINE 通知開發。", true, "業務取消"); });
        });
      });
    };
    // 開發取消（只有開發看得到）
    var dc = $("#d-cancel", view); if (dc) dc.onclick = function () { toggleBox("dx"); };
    var dxg = $("#dx-go", view);
    if (dxg) dxg.onclick = function () {
      var note = needReason("dx"); if (!note) return;
      signPad("開發取消：" + me.display_name, "簽名確認取消 " + no + "（" + c.sample_name + "）").then(function (sig) {
        if (!sig) return;
        sendSigned(dxg, "取消中…", function () {
          return saveSig(c.id, "dev_cancel", c.rev, sig).then(function (s) {
            return rpc("dev_dev_cancel", { p_case: c.id, p_reason: note, p_sig_path: s.path, p_sig_sha256: s.sha, p_user_agent: ua() });
          }).then(function () { ui.sub = "log"; after(no, "已取消。業務那邊顯示「已結案」，不會通知業務。", true, "開發取消"); });
        });
      });
    };
    // 退回修改（業務、主管）
    var rb = $("#s-return", view) || $("#m-return", view); if (rb) rb.onclick = function () { toggleBox("r"); };
    var rg = $("#r-go", view);
    if (rg) rg.onclick = async function () {
      var note = needReason("r"); if (!note) return;
      if (!(await C.confirm({ title: "退回 " + no + " 給開發修改？", body: "原因：" + note + "\n開發會收到 LINE 通知。", ok: "退回", danger: true }))) return;
      C.store.remove(salesDraftKey(no));
      var done = busyBtn(rg, "退回中…");
      rpc("dev_return", { p_case: c.id, p_reason: note }).then(function () { after(no, "已退回，已用 LINE 通知開發。", false, "退回修改"); }).catch(fail(done, rg));
    };
    // 業務：資料欄草稿（離開再回來不會不見；送出、退回、取消後刪除）
    if ($("#s-customer", view)) {
      if (ui.draftRestored) { ui.draftRestored = false; flash("info", "已帶入上次沒送出的資料。"); }
      var dt = null, saveDraft = function () {
        var dd = {}; Object.keys(SALES_FIELDS).forEach(function (id) { dd[SALES_FIELDS[id]] = $("#" + id, view).value; });
        dd.is_sample = $("#s-sample", view).checked;
        C.store.set(salesDraftKey(no), dd);
      };
      $("#dev-act", view).addEventListener("input", function () { clearTimeout(dt); dt = setTimeout(saveDraft, 400); });
    }
    // 業務
    function readForm() {
      var v = function (id) { return $("#" + id, view).value.trim(); };
      return { customer: v("s-customer"), contact: v("s-contact"), phone: v("s-phone"), mobile: v("s-mobile"), fax: v("s-fax"),
        project: v("s-project"), site: v("s-site"), qty: v("s-qty"), is_sample: $("#s-sample", view).checked,
        func: v("s-func"), use_date: v("s-use"), quote_date: v("s-quote") };
    }
    if ($("#s-cust", view)) rpc("dev_my_customers").then(function (list) {
      var box = $("#s-cust", view); if (!box || !list.length) return;
      list.forEach(function (o) {
        var b = C.el("button", "reason-chip dev-fill-chip", o.customer); b.type = "button";
        b.onclick = function () {
          [["s-customer", "customer"], ["s-contact", "contact"], ["s-phone", "phone"], ["s-mobile", "mobile"], ["s-fax", "fax"]].forEach(function (p) { $("#" + p[0], view).value = o[p[1]] || ""; });
          if (o.contact || o.phone || o.mobile || o.fax) $("#s-more", view).open = true;   // 帶入了選填欄位：打開給業務看
          $("#s-customer", view).dispatchEvent(new Event("input", { bubbles: true }));
        };
        box.appendChild(b);
      });
      $("#s-cust-wrap", view).hidden = false;
    }).catch(function () { /* 帶入客戶失敗不影響填表 */ });
    var sSign = $("#s-sign", view);
    if (sSign) sSign.onclick = function () {
      clearErrors();
      var f = readForm(), bad = [];
      if (!f.customer) bad.push(["s-customer", "請填寫客戶名稱。"]);
      if (!f.func) bad.push(["s-func", "請填寫產品功能描述。"]);
      if (!f.use_date) bad.push(["s-use", "請選擇預計使用（出貨）時間。"]);
      if (!$("#s-ok", view).checked) bad.push(["s-ok", "請勾選確認圖面。"]);
      if (bad.length) { showErrors(bad); return; }
      signPad("業務簽名：" + me.display_name, "會蓋在" + (P.currentItems(d).length > 1 ? "每張" : "") + "圖面的「業務」格與紀錄表「業務確認」").then(function (sig) {
        if (sig) askSupervisor(d, f, sig);
      });
    };
    // 主管
    var mSign = $("#m-sign", view);
    if (mSign) {
      $$('input[name="m-dec"]', view).forEach(function (r) {
        r.onchange = function () {
          var v = $('input[name="m-dec"]:checked', view).value, veto = v === "否決", back = v === "退回修改";
          clearErrors();
          $("#m-step2", view).hidden = back;
          $("#r-box", view).hidden = !back;
          $("#m-reason-wrap", view).hidden = !veto; $("#m-chair-wrap", view).hidden = v !== "同意開發";
          if (v !== "同意開發") $("#m-chair", view).checked = false;
          mSign.textContent = veto ? "簽名否決" : "簽名同意";
          mSign.className = veto ? "danger-solid" : "primary";
          if (back) { var t = $("#r", view); if (t) t.focus(); }
        };
      });
      var nf = $("#m-noface", view);
      if (nf) nf.onclick = function () {
        var done = busyBtn(nf, "傳送中…");
        rpc("dev_send_to_supervisor", { p_case: c.id }).then(function () { after(no, "已用 LINE 通知 " + c.supervisor_name + "。"); }).catch(fail(done, nf));
      };
      mSign.onclick = function () {
        clearErrors();
        var dec = ($('input[name="m-dec"]:checked', view) || {}).value, bad = [];
        if (!dec) bad.push(["m-dec", "請選擇同意開發、退回修改或否決。"]);
        if (dec === "否決" && !$("#m-reason", view).value.trim()) bad.push(["m-reason", "請填寫否決原因。"]);
        if (!$("#m-ok", view).checked) bad.push(["m-ok", "請勾選確認。"]);
        if (bad.length) { showErrors(bad); return; }
        signPad("主管簽名：" + c.supervisor_name, "會蓋在" + (P.currentItems(d).length > 1 ? "每張" : "") + "圖面的「主管」格與紀錄表「主管簽名」").then(function (sig) {
          if (!sig) return;
          sendSigned(mSign, "送出中…", function () { return saveSig(c.id, "supervisor", c.rev, sig).then(function (s) {
            return rpc("dev_supervisor_sign", { p_case: c.id, p_rev: c.rev, p_decision: dec, p_reason: dec === "否決" ? $("#m-reason", view).value.trim() : null,
              p_need_chair: dec === "同意開發" && $("#m-chair", view).checked, p_sig_path: s.path, p_sig_sha256: s.sha,
              p_statement: confirmText(d, "與紀錄表內容。"), p_user_agent: ua() });
          }).then(function (st) {
            ui.sub = "drawing";
            after(no, st === "已簽認" ? "已簽認，已用 LINE 通知開發。" : st === "主管否決" ? "已否決，已用 LINE 通知開發與業務。" : "已簽名，已用 LINE 通知最高主管批示。",
              st === "已簽認" || st === "主管否決", st);
          }); });
        });
      };
    }
    // 最高主管
    var cSign = $("#c-sign", view);
    if (cSign) cSign.onclick = function () {
      signPad("最高主管簽名：" + me.display_name, "會寫在紀錄表「最高主管批示」欄").then(function (sig) {
        if (!sig) return;
        sendSigned(cSign, "送出中…", function () {
          return saveSig(c.id, "chair", c.rev, sig).then(function (s) {
            return rpc("dev_chair_sign", { p_case: c.id, p_rev: c.rev, p_note: $("#c-note", view).value.trim(), p_sig_path: s.path, p_sig_sha256: s.sha, p_user_agent: ua() });
          }).then(function () { ui.sub = "form"; after(no, "已簽認，已用 LINE 通知開發。", true, "已簽認"); });
        });
      });
    };
    // 下載、分享、改版、提醒
    var dp = $("#d-pdf", view);
    if (dp) dp.onclick = function () {
      var done = busyBtn(dp, "準備中…");
      ensurePdf(no, false).then(function (r) { done(); saveFile(r.blob, pdfName(r.d)); }).catch(fail(done, dp));
    };
    var ds = $("#d-share", view);
    if (ds) ds.onclick = function () {
      var done = busyBtn(ds, "準備中…");
      ensurePdf(no, false).then(function (r) {
        done();
        var file = new File([r.blob], pdfName(r.d), { type: "application/pdf" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: no }).catch(function () {});
        else flash("info", "這個瀏覽器不能直接分享檔案，請先下載 PDF 再用 LINE 傳送。");
      }).catch(fail(done, ds));
    };
    var dr = $("#d-rev", view); if (dr) dr.onclick = function () { go("#dev/rev/" + no); };
    var dm = $("#d-remind", view);
    if (dm) dm.onclick = function () {
      var done = busyBtn(dm, "提醒中…");
      rpc("dev_remind", { p_case: c.id }).then(function (who) { C.triggerNotify(); done(); flash("success", "已用 LINE 再提醒 " + C.relabel(who || "最高主管") + " 一次。"); }).catch(fail(done, dm));
    };
  }

  // 業務簽名後選主管：當面簽或傳 LINE（簽名先上傳，選好主管才送出）
  function askSupervisor(d, form, sig) {
    var c = d.case;
    people().then(function (p) {
      if (!p.approvers.length) { flash("error", "系統還沒有設定開發簽核主管，請聯絡系統管理員。"); return; }
      var last = C.store.get("dev-last-sup");
      var bd = document.createElement("div");
      bd.className = "sheet-backdrop";
      bd.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="q-title"><h3 class="sheet-title" id="q-title">已簽名，接下來請主管簽</h3>' +
        '<p class="sheet-body">主管在旁邊就直接在你的手機上簽；不在的話用 LINE 傳給他。</p>' +
        '<label for="q-sup" class="dev-sheet-label">主管</label><select id="q-sup"><option value="">請選擇主管</option>' + p.approvers.map(function (a) {
          return '<option value="' + esc(a.id) + '">' + esc(a.name) + (a.id === last ? "（上次選的）" : "") + '</option>';
        }).join("") + '</select>' +
        '<p class="hint-text dev-hint">外銷案件請選總經理。</p>' +
        '<div class="sheet-actions dev-sheet-actions"><button type="button" class="secondary" data-face="0">傳 LINE 給主管</button>' +
        '<button type="button" class="primary" data-face="1">主管在旁邊，當面簽</button></div>' +
        '<p class="message error dev-sheet-err" role="alert" hidden></p>' +
        '<button type="button" class="dev-text-btn" data-x>先不要送出</button></div>';
      document.body.appendChild(bd); document.documentElement.classList.add("sheet-open");
      function close() { document.documentElement.classList.remove("sheet-open"); document.removeEventListener("keydown", onKey); bd.remove(); }
      // 簽名已經簽了：點外面不會關；要放棄先確認，避免誤觸白簽
      async function abandon() {
        if (bd.querySelector("button:disabled")) return;
        var yes = await C.confirm({ title: "放棄這次簽名？", body: "簽名還沒送出。放棄後填的內容會保留，但要重新簽名。", ok: "放棄簽名", cancel: "繼續選主管", danger: true });
        if (yes) close(); else document.documentElement.classList.add("sheet-open");
      }
      $("[data-x]", bd).onclick = abandon;
      // 點過背景後焦點會跑到 body，所以 Esc 掛在 document；確認面板開著時交給它處理
      function onKey(e) {
        if (e.key !== "Escape" || (e.target.closest && e.target.closest("#confirm-sheet"))) return;
        var cs = document.getElementById("confirm-sheet"); if (cs && !cs.hidden) return;
        e.preventDefault(); abandon();
      }
      document.addEventListener("keydown", onKey);
      setTimeout(function () { var q = $("#q-sup", bd); if (q) q.focus(); }, 50);
      $$("[data-face]", bd).forEach(function (b) {
        b.onclick = function () {
          var faceMode = b.getAttribute("data-face") === "1", sup = $("#q-sup", bd).value;
          var label = b.textContent, err = $(".dev-sheet-err", bd);
          err.hidden = true; $("#q-sup", bd).classList.remove("invalid");
          if (!sup) { err.textContent = "請先選擇主管。"; err.hidden = false; $("#q-sup", bd).classList.add("invalid"); $("#q-sup", bd).focus(); return; }
          $$("button", bd).forEach(function (x) { x.disabled = true; });
          b.textContent = "送出中…";
          C.store.set("dev-last-sup", sup);
          saveSig(c.id, "sales", c.rev, sig).then(function (s) {
            return rpc("dev_sales_sign", { p_case: c.id, p_rev: c.rev, p_form: form, p_supervisor_id: sup, p_face: faceMode,
              p_sig_path: s.path, p_sig_sha256: s.sha, p_statement: confirmText(d, "的尺寸與規格，同意依此圖製作。"), p_user_agent: ua() });
          }).then(function () {
            close();
            var name = (p.approvers.filter(function (a) { return a.id === sup; })[0] || {}).name || "主管";
            C.store.remove(salesDraftKey(c.case_no)); seenOne(c.case_no, "待主管簽核");
            if (faceMode) { ui.flash = { type: "info", text: "當面簽：請把手機交給 " + name + "。" }; reload(c.case_no); setTimeout(function () { var a = $("#dev-act", view); if (a) a.scrollIntoView({ behavior: "smooth" }); }, 600); }
            else after(c.case_no, "已簽名，已用 LINE 通知 " + name + "。", false, "待主管簽核");
          }).catch(function (e) {
            // 失敗：視窗不關、簽名保留，再按一次就重送
            $$("button", bd).forEach(function (x) { x.disabled = false; });
            b.textContent = label;
            err.textContent = errText(e) + " 簽名還在，請再按一次送出。";
            err.hidden = false;
          });
        };
      });
    }).catch(function (e) { flash("error", errText(e)); });
  }

  // ---------- 結案 PDF：有登記過就下載那一份；沒有就產生（結案時順便登記） ----------
  function pdfName(d) { return d.case.case_no + "_" + C.relabel(d.case.status) + "_版次" + d.case.rev + ".pdf"; }
  function saveFile(blob, name) {
    var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 30000);
  }
  function ensurePdf(no, quiet) {
    return findId(no).then(function (id) { return rpc("dev_get", { p_case: id }); }).then(function (d) {
      var f = (d.files || []).filter(function (x) { return x.kind === "signed_pdf" && x.rev === d.case.rev; })[0];
      if (f && f.file_path) return download(f.file_path).then(function (b) { return { blob: b, d: d }; });
      if (f && !f.file_path) throw new Error("這份 PDF 已封存到 Google 雲端硬碟，請向開發部索取。");
      return assets(d).then(function (a) {
        var blob = P.buildPdf([P.formCanvas(d, a.imgs)].concat(a.drawings.map(function (g) {
          return P.drawingCanvas(d, g.canvas, a.imgs, a.logo, g.item);
        }), [P.auditCanvas(d, a.imgs)]));
        if (CLOSED.indexOf(d.case.status) < 0 || d.case.status === "已結案") return { blob: blob, d: d };
        var path = "dev/" + d.case.id + "/signed-r" + d.case.rev + "-" + rand() + ".pdf";
        return blob.arrayBuffer().then(P.sha256).then(function (sha) {
          return upload(path, blob).then(function () {
            return rpc("dev_register_pdf", { p_case: d.case.id, p_path: path, p_sha256: sha, p_size: blob.size });
          });
        }).then(function () { return { blob: blob, d: d }; }, function (e) {
          if (!quiet) console.warn("結案 PDF 登記失敗", e);
          return { blob: blob, d: d };
        });
      });
    });
  }

  // =====================================================================
  // 對外
  // =====================================================================
  function canDev() {
    return !!(me && me.active && (me.is_dev || me.is_dev_approver || me.is_chairman || (cache.list && cache.list.length)));
  }
  // 路由：#dev、#dev/all、#dev/new、#dev/c/單號、#dev/rev/單號
  function show(sub) {
    if (!view) return;
    hideAck();
    var m;
    if (!/^(all)?$/.test(sub || "")) ui.keepUpdated = false;
    sub = sub || "";
    if (sub === "new") return renderCreate(null);
    if ((m = sub.match(/^c\/(DEV-\d{8}-\d{3,})$/))) { ui.cancelOpen = ui.cancelOpen && ui.d && ui.d.case.case_no === m[1] ? ui.cancelOpen : null; return renderCase(m[1]); }
    if ((m = sub.match(/^rev\/(DEV-\d{8}-\d{3,})$/))) return renderCase(m[1], true);
    return renderList(sub === "all" ? "all" : "todo");
  }

  window.DevPanel = {
    init: function (c) {
      ctx = c; me = c.profile; view = document.getElementById("view-dev");
      var tab = document.querySelector('#tabs a[data-tab="dev"]');
      // 有角色的人一定顯示；一般同仁有自己的開發案（被指定為業務）才顯示
      var decide = function () { if (tab) tab.hidden = !canDev(); };
      decide();
      return loadList().then(decide, function (e) { console.warn("新產品開發清單讀取失敗", e); });
    },
    canDev: canDev,
    show: show,
    refreshCount: function () { if (me && me.active) loadList().then(function () { var t = document.querySelector('#tabs a[data-tab="dev"]'); if (t) t.hidden = !canDev(); }).catch(function () {}); },
    // 回到 App 時：清單頁重新整理；正在填寫或簽名時不動
    refresh: function () {
      if (!view || view.hidden || document.querySelector(".sig-ov, .sheet-backdrop")) return;
      var editing = $$("input:not([type=checkbox]):not([type=radio]), textarea", view).some(function (f) { return f.value && f.id !== "f-dno"; });
      if (editing) return;
      if ($(".request-list, .empty-state", view)) renderList(ui.tab);
    },
  };

  // 改了欄位就清掉那一欄的錯誤提示（和申請表單一樣）
  document.addEventListener("input", onEdit, true);
  document.addEventListener("change", onEdit, true);
  function onEdit(e) {
    var el = e.target; if (!view || !view.contains(el)) return;
    var id = el.name === "m-dec" ? "m-dec" : el.id; if (!id) return;
    var holder = el.closest(".dev-confirm, .choices, .dev-file") || el;
    holder.classList.remove("invalid"); el.classList.remove("invalid");
    var err = $('.field-error[data-for="' + id + '"]', view); if (err) err.textContent = "";
  }
})();
