// 開發確認（原型）
// - 純前端示範：資料存在這支手機的瀏覽器（IndexedDB），不連 Supabase、不發 LINE。
// - 所有人名、部門、圖面都是虛構的示範資料。
// - 正式版：圖面存 Supabase 私有空間、簽名只能新增不能修改、已簽認 PDF 由後端產生。
"use strict";
(function () {
  // ---------- 示範人員（虛構） ----------
  var PEOPLE = [
    { id: "dev1", name: "王小明", role: "dev", title: "開發課" },
    { id: "s1", name: "林志豪", role: "sales", dept: "業一", sup: "m1" },
    { id: "s2", name: "黃怡君", role: "sales", dept: "業二", sup: "m2" },
    { id: "s3", name: "吳家豪", role: "sales", dept: "外銷", sup: "gm" },
    { id: "m1", name: "周建國", role: "sup", title: "業一經理" },
    { id: "m2", name: "許美玲", role: "sup", title: "業二經理" },
    { id: "gm", name: "鄭總", role: "sup", title: "總經理" },
    { id: "ch", name: "蔡董事長", role: "chair", title: "董事長" }
  ];
  var ROLE_NAME = { dev: "開發", sales: "業務", sup: "主管", chair: "董事長" };

  var S_SALES = "待業務確認", S_SUP = "待主管簽核", S_CHAIR = "待董事長批示",
      S_DONE = "已簽認", S_RETURN = "退回修改", S_VETO = "主管否決", S_CANCEL = "業務取消", S_DEVCANCEL = "開發取消";
  var BADGE = {};
  BADGE[S_SALES] = "s-review"; BADGE[S_SUP] = "s-review"; BADGE[S_CHAIR] = "s-review";
  BADGE[S_RETURN] = "s-issue"; BADGE[S_DONE] = "s-done"; BADGE[S_VETO] = "s-rejected"; BADGE[S_CANCEL] = "s-withdrawn"; BADGE[S_DEVCANCEL] = "s-withdrawn";

  var ACK_TITLE = "機密圖面管制通知";
  var ACK_BODY = "本圖面屬本公司機密管制文件，僅供內部開發確認及簽核使用，未經授權，嚴禁擅自複製、轉傳或對外揭露。";
  var ACK_CHECK = "本人已詳閱並同意遵守機密文件管制規範。";
  var HEAD_RATIO = 0.32;          // 章格上方「業務｜設計｜主管」字的高度比例
  var CELLS = ["sales", "design", "sup"]; // 章格由左到右
  var CELL_LABEL = { sales: "業務", design: "設計", sup: "主管" };
  var INK = "#14254a";
  var SANS = '"PingFang TC","Noto Sans TC","Microsoft JhengHei","WenQuanYi Zen Hei",sans-serif';
  var SERIF = '"PMingLiU","MingLiU","Songti TC","Noto Serif TC","WenQuanYi Zen Hei",serif';
  var PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js";

  var app = document.getElementById("app");
  var state = null;        // { me, cases, lastBox }
  var ui = { filter: "open", tab: "drawing", face: null, draft: null };

  // ---------- 小工具 ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function person(id) { for (var i = 0; i < PEOPLE.length; i++) if (PEOPLE[i].id === id) return PEOPLE[i]; return null; }
  function me() { return person(state.me); }
  function pName(id) {
    var p = person(id); if (!p) return "";
    if (p.role === "sales") return p.name + "（" + p.dept + "）";
    if (p.title && p.role !== "dev") return p.name + "（" + p.title + "）";
    return p.name;
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function fmt(t) { var d = new Date(t); return pad(d.getMonth() + 1) + "/" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function fmtFull(t) { var d = new Date(t); return d.getFullYear() + "/" + pad(d.getMonth() + 1) + "/" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function fmtDay(t) { if (!t) return ""; var d = new Date(t); return d.getFullYear() + "/" + pad(d.getMonth() + 1) + "/" + pad(d.getDate()); }
  function isoDay(t) { var d = t ? new Date(t) : new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function slashDay(s) { return s ? s.replace(/-/g, "/") : ""; }
  function ago(t) {
    var m = Math.floor((Date.now() - t) / 60000);
    if (m < 1) return "剛剛"; if (m < 60) return m + " 分鐘前";
    var h = Math.floor(m / 60); if (h < 24) return h + " 小時前";
    return Math.floor(h / 24) + " 天前";
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function findCase(id) { for (var i = 0; i < state.cases.length; i++) if (state.cases[i].id === id) return state.cases[i]; return null; }
  function uid() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }

  var toastTimer = null;
  function toast(msg) {
    var t = $("#toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 4200);
  }

  // ---------- 儲存（IndexedDB，一個 key 存全部） ----------
  var DB_NAME = "dev-confirm-proto", STORE = "kv";
  function idb() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore(STORE); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function dbGet(k) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var q = db.transaction(STORE).objectStore(STORE).get(k);
        q.onsuccess = function () { res(q.result); }; q.onerror = function () { rej(q.error); };
      });
    });
  }
  function dbSet(k, v) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(STORE, "readwrite"); tx.objectStore(STORE).put(v, k);
        tx.oncomplete = function () { res(); }; tx.onerror = function () { rej(tx.error); };
      });
    });
  }
  function save() { return dbSet("state", state).catch(function () { toast("手機儲存空間不足，請按「重設示範資料」"); }); }

  // ---------- 圖片 ----------
  var imgCache = {};
  function loadImg(src) {
    if (!src) return Promise.resolve(null);
    if (imgCache[src]) return imgCache[src];
    imgCache[src] = new Promise(function (res, rej) {
      var im = new Image(); im.onload = function () { res(im); }; im.onerror = rej; im.src = src;
    });
    return imgCache[src];
  }
  function mkCanvas(w, h) { var c = document.createElement("canvas"); c.width = w; c.height = h; return c; }
  function bytesFromDataUrl(u) {
    var b = atob(u.split(",")[1]); var a = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return a;
  }
  function sha256(buf) {
    if (!(window.crypto && crypto.subtle)) return Promise.resolve("（需要 https 才能計算）");
    return crypto.subtle.digest("SHA-256", buf).then(function (h) {
      return Array.prototype.map.call(new Uint8Array(h), function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join("");
    });
  }

  // 圖面（PDF 第一頁或圖片）→ JPEG（長邊最多 2400px）
  var MAXPX = 2400;
  function imageToJpeg(src) {
    return loadImg(src).then(function (im) {
      var w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
      var s = Math.min(1, MAXPX / Math.max(w, h));
      if (w < 1200) s = 1600 / w; // 太小的圖放大一點，簽名才清楚
      var c = mkCanvas(Math.round(w * s), Math.round(h * s)), x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(im, 0, 0, c.width, c.height);
      return { dataUrl: c.toDataURL("image/jpeg", 0.88), w: c.width, h: c.height };
    });
  }
  function pdfToJpeg(buf) {
    if (!window.pdfjsLib) return Promise.reject(new Error("PDF 元件還沒載入，請確認網路後再試"));
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    return pdfjsLib.getDocument({ data: buf.slice(0) }).promise.then(function (pdf) {
      return pdf.getPage(1);
    }).then(function (page) {
      var v = page.getViewport({ scale: 1 });
      var s = MAXPX / Math.max(v.width, v.height);
      var vp = page.getViewport({ scale: s });
      var c = mkCanvas(Math.round(vp.width), Math.round(vp.height)), x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
      return page.render({ canvasContext: x, viewport: vp }).promise.then(function () {
        return { dataUrl: c.toDataURL("image/jpeg", 0.88), w: c.width, h: c.height };
      });
    });
  }
  function readDrawingFile(file) {
    return file.arrayBuffer().then(function (buf) {
      var isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      var p = isPdf ? pdfToJpeg(buf) : imageToJpeg(URL.createObjectURL(file));
      return Promise.all([p, sha256(buf)]).then(function (r) {
        var d = r[0]; d.hash = r[1]; d.fileName = file.name; return d;
      });
    });
  }
  function sampleDrawing() {
    return fetch("sample-drawing.svg").then(function (r) { return r.arrayBuffer(); }).then(function (buf) {
      var url = URL.createObjectURL(new Blob([buf], { type: "image/svg+xml" }));
      return Promise.all([imageToJpeg(url), sha256(buf)]).then(function (r) {
        var d = r[0]; d.hash = r[1]; d.fileName = "示範圖面（輕）輔助桿.pdf"; return d;
      });
    });
  }
  var SAMPLE_BOX = { x: 130 / 1600, y: 640 / 1000, w: 300 / 1600, h: 180 / 1000, grid: false };

  // 示範用的假手寫簽名（只用在預先建立的示範案件）
  function fakeSig(seed) {
    var c = mkCanvas(560, 200), x = c.getContext("2d");
    var r = seed * 9301 + 49297;
    function rnd() { r = (r * 9301 + 49297) % 233280; return r / 233280; }
    x.strokeStyle = INK; x.lineCap = "round"; x.lineJoin = "round";
    var px = 30, py = 120;
    for (var k = 0; k < 3; k++) {
      x.beginPath(); x.moveTo(px, py);
      for (var i = 0; i < 6; i++) {
        var nx = px + 18 + rnd() * 30, ny = 60 + rnd() * 90;
        x.lineWidth = 3 + rnd() * 3;
        x.quadraticCurveTo(px + rnd() * 40 - 10, ny - 40 + rnd() * 80, nx, ny);
        px = nx; py = ny;
      }
      x.stroke(); px += 30;
    }
    x.lineWidth = 3; x.beginPath(); x.moveTo(20, 160); x.quadraticCurveTo(280, 130 + rnd() * 30, px + 20, 150); x.stroke();
    return c.toDataURL("image/png");
  }

  // ---------- 案件 ----------
  function nextNo() {
    var d = new Date(), day = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
    var n = state.cases.filter(function (c) { return c.no.indexOf("DEV-" + day) === 0; }).length + 1;
    return "DEV-" + day + "-" + (n < 10 ? "00" : n < 100 ? "0" : "") + n;
  }
  function addEvent(c, action, note, by) {
    c.events.push({ at: Date.now(), by: by || state.me, action: action, note: note || "", rev: c.rev });
    c.updatedAt = Date.now();
  }
  // 開發取消只讓開發部知道：其他人看到的狀態是「已結案」
  function isDev() { return me().role === "dev"; }
  function shownStatus(c) { return c.status === S_DEVCANCEL && !isDev() ? "已結案" : c.status; }
  function supOf(c) { return c.supId || (person(c.salesId) || {}).sup; }
  function needChair(c) { return c.sign.sup && c.sign.sup.needChair; }

  function newCase(o) {
    var c = {
      id: uid(), no: nextNo(), createdAt: Date.now(), updatedAt: Date.now(), status: S_SALES,
      salesId: o.salesId, supId: null, rev: 1,
      drawing: o.drawing, box: o.box,
      revisions: [{ rev: 1, at: Date.now(), by: state.me, hash: o.drawing.hash, fileName: o.drawing.fileName, note: "初版" }],
      form: {
        customer: "", contact: "", phone: "", mobile: "", fax: "", project: "", site: "", qty: "", sample: true,
        sampleName: o.sampleName, func: o.func || "", quoteDate: "", useDate: ""
      },
      dev: { initDrawing: o.initDrawing || "", drawingNo: o.drawingNo || "", quoteDone: o.quoteDone || "", notes: o.notes || "" },
      sign: { design: null, sales: null, sup: null, chair: null },
      voided: [], events: [], closedAt: null
    };
    return c;
  }

  // ---------- 示範資料 ----------
  function seed() {
    state = { me: "dev1", cases: [], lastBox: SAMPLE_BOX };
    return sampleDrawing().then(function (d) {
      var t0 = Date.now() - 3 * 86400000;
      // 案件 1：已簽認（業二）
      var a = newCase({ salesId: "s2", drawing: d, box: SAMPLE_BOX, sampleName: "(輕)輔助桿 φ48.6×2.5×0.25m（插銷孔）",
        func: "輕型輔助桿，長 0.25m，下端加插銷孔，與 48.6 圓盤搭配使用。", drawingNo: "DEMO-48-025", initDrawing: "版次 1 初估圖", quoteDone: isoDay(t0) });
      a.no = "DEV-DEMO-001"; a.createdAt = t0;
      a.form.customer = "大明營造（示範）"; a.form.contact = "陳先生"; a.form.phone = "02-0000-0000";
      a.form.project = "示範工程 A 棟"; a.form.site = "台中市"; a.form.qty = "200 支"; a.form.useDate = isoDay(t0 + 20 * 86400000);
      a.sign.design = { img: fakeSig(3), by: "dev1", at: t0, method: "本人手機" };
      a.sign.sales = { img: fakeSig(7), by: "s2", at: t0 + 3600000, method: "本人手機", statement: "我已確認本圖面（版次 1）的尺寸與規格，同意依此圖製作。" };
      a.sign.sup = { img: fakeSig(11), by: "m2", at: t0 + 5400000, method: "當面簽（在業務 黃怡君 的手機）", decision: "同意開發", needChair: false, statement: "我已確認本圖面（版次 1）與紀錄表內容。" };
      a.supId = "m2"; a.status = S_DONE; a.closedAt = t0 + 5400000;
      a.events = [
        { at: t0, by: "dev1", action: "建案", note: "設計簽名，送業務確認", rev: 1 },
        { at: t0 + 3600000, by: "s2", action: "業務簽名", note: "填寫資料欄並簽名", rev: 1 },
        { at: t0 + 5400000, by: "m2", action: "主管簽名", note: "同意開發（當面簽）", rev: 1 },
        { at: t0 + 5400000, by: "m2", action: "結案", note: "已簽認，可交工固製作", rev: 1 }
      ];
      state.cases.push(a);
      // 案件 2：待業務確認（業一）
      var b = newCase({ salesId: "s1", drawing: d, box: SAMPLE_BOX, sampleName: "(輕)輔助桿 φ48.6×2.5×0.35m",
        func: "同 0.25m 款，長度改 0.35m。", drawingNo: "DEMO-48-035", initDrawing: "版次 1 初估圖" });
      b.createdAt = Date.now() - 26 * 3600000;
      b.sign.design = { img: fakeSig(5), by: "dev1", at: b.createdAt, method: "本人手機" };
      b.events = [{ at: b.createdAt, by: "dev1", action: "建案", note: "設計簽名，送業務確認", rev: 1 }];
      state.cases.push(b);
      return save();
    });
  }

  // =====================================================================
  // 合成：圖面＋章格簽名、紀錄表、簽核紀錄
  // =====================================================================
  function drawFit(x, im, bx, by, bw, bh) {
    if (!im) return;
    var s = Math.min(bw / im.width, bh / im.height);
    var w = im.width * s, h = im.height * s;
    x.drawImage(im, bx + (bw - w) / 2, by + (bh - h) / 2, w, h);
  }
  function closedStamp(c) {
    if (c.status === S_CANCEL) return { title: "業務取消此開發", at: c.sign.cancel.at };
    if (c.status === S_VETO) return { title: "主管否決", at: c.sign.sup.at };
    if (c.status === S_DEVCANCEL) return { title: "開發取消", at: c.sign.devCancel.at };
    return null;
  }
  function drawStamp(x, st, cx, cy, size) {
    if (!st) return;
    x.save(); x.translate(cx, cy); x.rotate(-0.12);
    x.font = "700 " + size + "px " + SANS;
    var w = x.measureText(st.title).width + size * 1.2, h = size * 2.3;
    x.strokeStyle = "rgba(190, 30, 30, 0.85)"; x.fillStyle = "rgba(190, 30, 30, 0.85)"; x.lineWidth = Math.max(3, size / 9);
    x.strokeRect(-w / 2, -h / 2, w, h);
    x.textAlign = "center"; x.textBaseline = "middle";
    x.fillText(st.title, 0, -size * 0.25);
    x.font = Math.round(size * 0.45) + "px " + SANS; x.fillText(fmtDay(st.at), 0, size * 0.72);
    x.restore();
  }
  // 浮水印：斜向重複的公司 LOGO 與「機密・查看人・時間」，截圖或轉傳都看得出是誰的
  function watermarkText(action) {
    var u = me(), d = new Date();
    return ["機密圖面　" + u.name, action + "　" + d.getFullYear() + "/" + pad(d.getMonth() + 1) + "/" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes())];
  }
  function drawWatermark(x, W, H, logo, label) {
    var step = W / 3.6, ls = W / 11;
    x.save();
    x.translate(W / 2, H / 2); x.rotate(-Math.PI / 7);
    var span = Math.hypot(W, H) / 2 + step;
    x.font = "600 " + Math.round(W / 70) + "px " + SANS; x.textAlign = "center"; x.textBaseline = "top";
    var row = 0;
    for (var yy = -span; yy <= span; yy += step * 0.62, row++) {
      for (var xx = -span + (row % 2) * step / 2; xx <= span; xx += step) {
        if (logo) {
          x.globalAlpha = 0.07;
          x.drawImage(logo, xx - ls / 2, yy - ls / 2, ls, ls * logo.height / logo.width);
        }
        x.globalAlpha = 0.16; x.fillStyle = "#1a1f66";
        var fs = W / 70;
        x.fillText(label[0], xx, yy + ls * 0.6);
        x.fillText(label[1], xx, yy + ls * 0.6 + fs * 1.3);
      }
    }
    x.restore();
  }
  function drawingCanvas(c, wm) {
    var ps = [loadImg(c.drawing.dataUrl)].concat(CELLS.map(function (k) { return loadImg(c.sign[k] && c.sign[k].img); }));
    ps.push(loadImg("logo.png").catch(function () { return null; }));
    return Promise.all(ps).then(function (r) {
      var im = r[0], cv = mkCanvas(c.drawing.w, c.drawing.h), x = cv.getContext("2d");
      x.drawImage(im, 0, 0, cv.width, cv.height);
      drawWatermark(x, cv.width, cv.height, r[r.length - 1], wm || watermarkText("查看"));
      var bx = c.box.x * cv.width, by = c.box.y * cv.height, bw = c.box.w * cv.width, bh = c.box.h * cv.height;
      var cw = bw / 3, head = bh * HEAD_RATIO;
      if (c.box.grid) {
        x.strokeStyle = "#1f3fa8"; x.lineWidth = Math.max(2, bw / 120);
        x.strokeRect(bx, by, bw, bh);
        x.beginPath(); x.moveTo(bx, by + head); x.lineTo(bx + bw, by + head);
        x.moveTo(bx + cw, by); x.lineTo(bx + cw, by + bh); x.moveTo(bx + 2 * cw, by); x.lineTo(bx + 2 * cw, by + bh); x.stroke();
        x.fillStyle = "#1f3fa8"; x.font = "700 " + Math.round(head * 0.55) + "px " + SANS; x.textAlign = "center"; x.textBaseline = "middle";
        CELLS.forEach(function (k, i) { x.fillText(CELL_LABEL[k], bx + cw * i + cw / 2, by + head / 2); });
      }
      CELLS.forEach(function (k, i) {
        var s = c.sign[k], sig = r[i + 1]; if (!s || !sig) return;
        var cx = bx + cw * i, cy = by + head, ch = bh - head;
        drawFit(x, sig, cx + cw * 0.06, cy + ch * 0.04, cw * 0.88, ch * 0.74);
        x.fillStyle = INK; x.font = Math.max(10, Math.round(ch * 0.13)) + "px " + SANS; x.textAlign = "center"; x.textBaseline = "alphabetic";
        var d = new Date(s.at); x.fillText(d.getFullYear() + "/" + pad(d.getMonth() + 1) + "/" + pad(d.getDate()), cx + cw / 2, cy + ch * 0.95);
      });
      drawStamp(x, closedStamp(c), cv.width / 2, cv.height * 0.12, Math.round(cv.width / 26));
      return cv;
    });
  }

  function text(x, s, px, py, o) {
    o = o || {};
    x.font = (o.weight || 400) + " " + (o.size || 22) + "px " + (o.font || SERIF);
    x.fillStyle = o.color || "#111"; x.textAlign = o.align || "left"; x.textBaseline = o.base || "middle";
    if (o.max) {
      var t = String(s); while (t.length > 1 && x.measureText(t).width > o.max) t = t.slice(0, -1);
      if (t !== String(s)) t = t.slice(0, -1) + "…";
      s = t;
    }
    x.fillText(s, px, py);
  }
  function val(x, s, px, py, o) { o = o || {}; o.font = SANS; o.color = INK; o.size = o.size || 21; text(x, s, px, py, o); }
  function wrapText(x, s, px, py, w, lh, maxLines, o) {
    o = o || {}; x.font = (o.size || 21) + "px " + SANS; x.fillStyle = INK; x.textAlign = "left"; x.textBaseline = "top";
    var lines = [], paras = String(s || "").split("\n");
    paras.forEach(function (p) {
      var cur = "";
      for (var i = 0; i < p.length; i++) {
        if (x.measureText(cur + p[i]).width > w) { lines.push(cur); cur = p[i]; } else cur += p[i];
      }
      lines.push(cur);
    });
    lines.slice(0, maxLines).forEach(function (l, i) { x.fillText(l, px, py + i * lh); });
  }
  function hline(x, a, b, y, lw) { x.lineWidth = lw || 1.5; x.beginPath(); x.moveTo(a, y); x.lineTo(b, y); x.stroke(); }
  function vline(x, px, a, b, lw) { x.lineWidth = lw || 1.5; x.beginPath(); x.moveTo(px, a); x.lineTo(px, b); x.stroke(); }
  function checkbox(x, px, py, on, label) {
    x.lineWidth = 1.5; x.strokeStyle = "#111"; x.strokeRect(px, py - 11, 22, 22);
    if (on) {
      x.strokeStyle = INK; x.lineWidth = 3.5; x.beginPath(); x.moveTo(px + 4, py); x.lineTo(px + 9, py + 7); x.lineTo(px + 20, py - 9); x.stroke();
      x.strokeStyle = "#111";
    }
    text(x, label, px + 30, py, { size: 22 });
  }
  function progressLines(c) {
    var lines = c.events.filter(function (e) { return e.action !== "同意機密聲明"; }).map(function (e) {
      return fmt(e.at).slice(0, 5) + "　" + (person(e.by) || {}).name + "　" + e.action + (e.note ? "：" + e.note : "") + "（版次 " + e.rev + "）";
    });
    if (c.dev.notes) lines.unshift("開發備註：" + c.dev.notes.replace(/\n/g, " "));
    return lines;
  }

  function formCanvas(c) {
    var s = c.sign;
    return Promise.all([s.sup, s.chair, s.design, s.sales].map(function (v) { return loadImg(v && v.img); })).then(function (im) {
      var W = 1240, H = 1754, cv = mkCanvas(W, H), x = cv.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, W, H); x.strokeStyle = "#111";
      var L = 60, R = 1180, f = c.form, d = new Date(c.createdAt);
      text(x, "產品修改、樣品開發紀錄表", W / 2, 84, { size: 34, align: "center" });
      text(x, "申請人:", L, 142, { size: 24 }); hline(x, L + 90, L + 330, 158, 1.2);
      val(x, (person(c.salesId) || {}).name || "", L + 100, 142, { size: 23 });
      text(x, d.getFullYear() + "  年  " + pad(d.getMonth() + 1) + "  月  " + pad(d.getDate()) + "  日", 610, 142, { size: 22 });
      text(x, "NO", 900, 142, { size: 22 }); hline(x, 940, R, 158, 1.2); val(x, c.no, 948, 142, { size: 20 });

      var T0 = 172;
      // 資料欄
      function header(y1, y2, label, size) { hline(x, L, R, y2); text(x, label, W / 2, (y1 + y2) / 2, { size: size || 21, align: "center" }); }
      header(T0, 212, "資料欄(申請人填寫)");
      // 客戶名稱列
      hline(x, 520, R, 256); hline(x, L, R, 300);
      [210, 520, 640, 930, 1020].forEach(function (px) { vline(x, px, 212, 300); });
      text(x, "客戶名稱", 135, 256, { size: 23, align: "center" });
      val(x, f.customer, 222, 256, { max: 290 });
      text(x, "連絡人", 580, 234, { size: 20, align: "center" }); text(x, "手機", 580, 278, { size: 20, align: "center" });
      val(x, f.contact, 650, 234, { max: 270, size: 19 }); val(x, f.mobile, 650, 278, { max: 270, size: 19 });
      text(x, "電話", 975, 234, { size: 20, align: "center" }); text(x, "傳真", 975, 278, { size: 20, align: "center" });
      val(x, f.phone, 1028, 234, { max: 148, size: 17 }); val(x, f.fax, 1028, 278, { max: 148, size: 17 });
      // 工程名稱
      hline(x, L, R, 370); vline(x, 210, 300, 370);
      text(x, "工程名稱", 135, 335, { size: 23, align: "center" }); val(x, f.project, 222, 335, { max: 950 });
      // 工程地點／預計數量
      hline(x, L, R, 440); [210, 640, 800].forEach(function (px) { vline(x, px, 370, 440); });
      text(x, "工程地點", 135, 405, { size: 23, align: "center" }); val(x, f.site, 222, 405, { max: 410 });
      text(x, "預計數量", 720, 405, { size: 23, align: "center" }); val(x, f.qty, 812, 405, { max: 220 });
      checkbox(x, 1050, 405, !!f.sample, "樣品");
      // 產品功能描述
      hline(x, 210, R, 490); hline(x, L, R, 750); vline(x, 210, 440, 750); vline(x, 330, 440, 490);
      text(x, "產品功能", 135, 570, { size: 23, align: "center" }); text(x, "描述", 135, 620, { size: 23, align: "center" });
      text(x, "樣品名稱:", 270, 465, { size: 20, align: "center" }); val(x, f.sampleName, 342, 465, { max: 830 });
      wrapText(x, f.func, 224, 504, 940, 32, 7);
      // 預計報價／使用時間
      hline(x, L, R, 820); [210, 640, 800].forEach(function (px) { vline(x, px, 750, 820); });
      text(x, "預計報價", 135, 772, { size: 20, align: "center" }); text(x, "時間", 135, 800, { size: 20, align: "center" });
      val(x, slashDay(f.quoteDate), 222, 785);
      text(x, "預計使用", 720, 772, { size: 20, align: "center" }); text(x, "(出貨)時間", 720, 800, { size: 20, align: "center" });
      val(x, slashDay(f.useDate), 812, 785);
      // 評估欄
      header(820, 860, "評估欄(主管填寫)");
      var sup = s.sup;
      vline(x, 150, 860, 1010); vline(x, 300, 860, 1010); hline(x, 300, R, 930);
      [460, 800, 920].forEach(function (px) { vline(x, px, 860, 930); });
      text(x, "開發", 105, 915, { size: 22, align: "center" }); text(x, "與否", 105, 950, { size: 22, align: "center" });
      checkbox(x, 165, 900, sup && sup.decision === "同意開發", "同意開發");
      checkbox(x, 165, 970, sup && sup.decision === "否決", "否決");
      text(x, "主管簽名", 380, 895, { size: 23, align: "center" });
      if (sup) {
        drawFit(x, im[0], 470, 864, 320, 62);
        text(x, "日期", 860, 895, { size: 22, align: "center" });
        val(x, fmtDay(sup.at), 930, 895, { size: 20 });
      } else text(x, "日期", 860, 895, { size: 22, align: "center" });
      text(x, "否決原因:", 312, 950, { size: 20 });
      if (sup && sup.decision === "否決") wrapText(x, sup.reason, 420, 940, 750, 28, 2);
      if (sup) {
        var who = person(sup.by);
        text(x, who.title + "　" + who.name + (sup.needChair ? "　｜需董事長批示" : ""), R - 10, 990, { size: 16, align: "right", font: SANS, color: "#666" });
      }
      // 董事長批示
      hline(x, L, R, 1010, 3.5); hline(x, L, R, 1112, 3.5); vline(x, 300, 1010, 1112);
      text(x, "董事長批示", 180, 1061, { size: 27, align: "center", weight: 700 });
      if (s.chair) {
        wrapText(x, s.chair.note || "", 316, 1024, 560, 28, 3);
        drawFit(x, im[1], 900, 1016, 260, 70); val(x, fmtDay(s.chair.at), 1030, 1096, { size: 15, align: "center" });
      }
      // 開發欄
      header(1112, 1182, "開發欄(開發課填寫)", 26);
      vline(x, 110, 1182, 1642);
      "開發課進度紀錄".split("").forEach(function (ch, i) { text(x, ch, 85, 1240 + i * 52, { size: 23, align: "center" }); });
      hline(x, 110, R, 1228); vline(x, 680, 1182, 1228); vline(x, 760, 1182, 1228);
      text(x, "初估(原始)圖面:", 122, 1205, { size: 20 }); val(x, c.dev.initDrawing, 290, 1205, { max: 380, size: 19 });
      text(x, "圖號", 720, 1205, { size: 20, align: "center" }); val(x, c.dev.drawingNo, 772, 1205, { max: 400, size: 19 });
      hline(x, 110, R, 1274);
      text(x, "報價完成時間:", 122, 1251, { size: 20 }); val(x, slashDay(c.dev.quoteDone), 270, 1251, { size: 19 });
      var pl = progressLines(c);
      x.setLineDash([3, 4]);
      for (var i = 0; i < 7; i++) hline(x, 110, R, 1274 + 45 * (i + 1), 1);
      x.setLineDash([]);
      pl.slice(-7).forEach(function (l, i) { val(x, l, 122, 1274 + 45 * i + 23, { size: 17, max: 1050 }); });
      hline(x, 110, R, 1592);
      [680, 760, 1000, 1080].forEach(function (px) { vline(x, px, 1592, 1642); });
      text(x, "結案確認圖面時間:", 122, 1617, { size: 20 });
      var lastRev = c.revisions[c.revisions.length - 1];
      if (c.status === S_DONE) val(x, fmtDay(lastRev.at), 310, 1617, { size: 19 });
      text(x, "圖號", 720, 1617, { size: 20, align: "center" }); val(x, c.dev.drawingNo, 772, 1617, { max: 220, size: 19 });
      text(x, "版次", 1040, 1617, { size: 20, align: "center" }); val(x, String(c.rev), 1120, 1617, { size: 20, align: "center" });
      // 外框
      x.lineWidth = 3.5; x.strokeRect(L, T0, R - L, 1642 - T0);
      // 表尾
      var cy = 1700;
      text(x, "結案時間:", L, cy, { size: 22 });
      if (c.closedAt) { var cd = new Date(c.closedAt); val(x, cd.getFullYear() + "　年　" + pad(cd.getMonth() + 1) + "　月　" + pad(cd.getDate()) + "　日", 170, cy, { size: 21 }); }
      else text(x, "　　年　　月　　日", 170, cy, { size: 21 });
      text(x, "開發課:", 560, cy, { size: 22 }); drawFit(x, im[2], 640, cy - 36, 200, 70);
      text(x, "業務確認:", 880, cy, { size: 22 }); drawFit(x, im[3], 985, cy - 36, 195, 70);
      drawStamp(x, closedStamp(c), 236, 72, 30);
      if (c.status === S_CANCEL) val(x, "取消原因：" + c.sign.cancel.reason, L, 1738, { size: 18, max: 1100 });
      if (c.status === S_DEVCANCEL) val(x, "開發取消原因：" + c.sign.devCancel.reason, L, 1738, { size: 18, max: 1100 });
      return cv;
    });
  }

  function auditCanvas(c) {
    var keys = ["design", "sales", "sup", "chair", "cancel", "devCancel"].filter(function (k) { return c.sign[k]; });
    return Promise.all(keys.map(function (k) { return loadImg(c.sign[k].img); })).then(function (ims) {
      var W = 1240, H = 1754, cv = mkCanvas(W, H), x = cv.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, W, H); x.strokeStyle = "#999";
      var L = 70, y = 90;
      text(x, "簽核紀錄", L, y, { size: 36, weight: 700, font: SANS });
      text(x, "原型示範：正式版由系統後端產生，內容只能新增、不能修改。", L, y + 44, { size: 18, font: SANS, color: "#666" });
      y += 100;
      var meta = [["單號", c.no], ["樣品名稱", c.form.sampleName], ["業務", pName(c.salesId)], ["狀態", c.status], ["結案確認版次", "版次 " + c.rev], ["結案時間", c.closedAt ? fmtFull(c.closedAt) : "—"]];
      meta.forEach(function (m) { text(x, m[0], L, y, { size: 21, font: SANS, color: "#555" }); text(x, m[1], L + 170, y, { size: 21, font: SANS, max: 920 }); y += 36; });
      y += 18; text(x, "圖面版本與指紋（SHA-256）", L, y, { size: 24, weight: 700, font: SANS }); y += 40;
      c.revisions.forEach(function (r) {
        text(x, "版次 " + r.rev + "　" + fmtFull(r.at) + "　" + (person(r.by) || {}).name + "　" + (r.note || ""), L, y, { size: 19, font: SANS, max: 1100 }); y += 28;
        text(x, r.fileName + "　" + r.hash, L + 20, y, { size: 15, font: "ui-monospace,Menlo,monospace", color: "#444", max: 1080 }); y += 36;
      });
      y += 12; text(x, "簽名（版次 " + c.rev + "）", L, y, { size: 24, weight: 700, font: SANS }); y += 30;
      var labels = { design: "設計／開發課", sales: "業務", sup: "業務主管", chair: "董事長", cancel: "業務（取消此開發）", devCancel: "開發課（取消此開發）" };
      keys.forEach(function (k, i) {
        var s = c.sign[k];
        x.strokeRect(L, y, 1100, 118);
        drawFit(x, ims[i], L + 10, y + 10, 230, 98);
        text(x, labels[k] + "　" + pName(s.by), L + 260, y + 26, { size: 21, font: SANS, weight: 600 });
        text(x, fmtFull(s.at) + "　" + (s.method || ""), L + 260, y + 58, { size: 18, font: SANS, color: "#444", max: 820 });
        var extra = s.statement || "";
        if (k === "sup") extra = (s.decision || "") + (s.needChair ? "・需董事長批示" : "") + "　" + extra;
        if (k === "chair") extra = "批示：" + (s.note || "（無）");
        if (k === "cancel" || k === "devCancel") extra = "取消原因：" + s.reason;
        text(x, extra, L + 260, y + 90, { size: 17, font: SANS, color: "#444", max: 820 });
        y += 132;
      });
      if (c.voided.length) {
        y += 6; text(x, "已作廢的簽名（改版後失效）", L, y, { size: 22, weight: 700, font: SANS }); y += 34;
        c.voided.forEach(function (v) {
          text(x, "版次 " + v.rev + "　" + labels[v.key] + "　" + pName(v.by) + "　" + fmtFull(v.at), L, y, { size: 18, font: SANS, color: "#666", max: 1100 }); y += 30;
        });
      }
      y += 12; text(x, "操作紀錄", L, y, { size: 24, weight: 700, font: SANS }); y += 36;
      c.events.forEach(function (e) {
        if (y > H - 60) return;
        text(x, fmtFull(e.at) + "　" + pName(e.by) + "　" + e.action + (e.note ? "：" + e.note : "") + "（版次 " + e.rev + "）", L, y, { size: 18, font: SANS, max: 1100 });
        y += 30;
      });
      return cv;
    });
  }

  // ---------- 最小 PDF 產生器（每頁一張 JPEG） ----------
  function buildPdf(pages) {
    var enc = new TextEncoder(), parts = [], offsets = [], len = 0;
    function push(b) { if (typeof b === "string") b = enc.encode(b); parts.push(b); len += b.length; }
    push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    var n = 2 + pages.length * 3;
    function obj(i, body) { offsets[i] = len; push(i + " 0 obj\n"); body(); push("\nendobj\n"); }
    obj(1, function () { push("<< /Type /Catalog /Pages 2 0 R >>"); });
    var kids = pages.map(function (p, i) { return (3 + i * 3) + " 0 R"; }).join(" ");
    obj(2, function () { push("<< /Type /Pages /Kids [" + kids + "] /Count " + pages.length + " >>"); });
    pages.forEach(function (p, i) {
      var pid = 3 + i * 3, cid = pid + 1, iid = pid + 2;
      var cs = "q " + p.wPt.toFixed(2) + " 0 0 " + p.hPt.toFixed(2) + " 0 0 cm /Im0 Do Q";
      obj(pid, function () { push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + p.wPt.toFixed(2) + " " + p.hPt.toFixed(2) + "] /Resources << /XObject << /Im0 " + iid + " 0 R >> >> /Contents " + cid + " 0 R >>"); });
      obj(cid, function () { push("<< /Length " + cs.length + " >>\nstream\n" + cs + "\nendstream"); });
      obj(iid, function () {
        push("<< /Type /XObject /Subtype /Image /Width " + p.w + " /Height " + p.h + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + p.jpeg.length + " >>\nstream\n");
        push(p.jpeg); push("\nendstream");
      });
    });
    var xref = len;
    var t = "xref\n0 " + (n + 1) + "\n0000000000 65535 f \n";
    for (var i = 1; i <= n; i++) t += ("0000000000" + offsets[i]).slice(-10) + " 00000 n \n";
    t += "trailer\n<< /Size " + (n + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
    push(t);
    var out = new Uint8Array(len), o = 0;
    parts.forEach(function (b) { out.set(b, o); o += b.length; });
    return out;
  }
  function pageFrom(cv, landscapeOk) {
    var jpeg = bytesFromDataUrl(cv.toDataURL("image/jpeg", 0.9));
    var A4w = 595.28, A4h = 841.89, land = landscapeOk && cv.width > cv.height;
    var pw = land ? A4h : A4w, ph = land ? A4w : A4h;
    var s = Math.min(pw / cv.width, ph / cv.height);
    return { jpeg: jpeg, w: cv.width, h: cv.height, wPt: cv.width * s, hPt: cv.height * s };
  }
  function signedPdf(c) {
    return Promise.all([formCanvas(c), drawingCanvas(c, watermarkText("下載")), auditCanvas(c)]).then(function (cvs) {
      var bytes = buildPdf([pageFrom(cvs[0]), pageFrom(cvs[1], true), pageFrom(cvs[2])]);
      return new Blob([bytes], { type: "application/pdf" });
    });
  }
  function pdfName(c) { return c.no + "_" + (c.status === S_DONE ? "已簽認" : c.status) + "_版次" + c.rev + ".pdf"; }

  // =====================================================================
  // 手寫簽名板
  // =====================================================================
  function signPad(title, sub) {
    return new Promise(function (resolve) {
      var ov = document.createElement("div");
      ov.className = "sig-ov"; ov.setAttribute("role", "dialog"); ov.setAttribute("aria-modal", "true");
      ov.innerHTML =
        '<div class="sig-head"><div class="sig-head-text"><div class="sig-title">' + esc(title) + '</div>' +
        '<div class="sig-sub">' + esc(sub || "") + '</div></div>' +
        '<button type="button" class="secondary small" data-x>取消</button></div>' +
        '<div class="sig-area"><canvas aria-label="簽名區"></canvas><div class="sig-base"></div><div class="sig-ph">請在這裡手寫簽名</div></div>' +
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

      function close(val) {
        window.removeEventListener("resize", onResize);
        document.documentElement.classList.remove("sheet-open");
        ov.remove(); resolve(val);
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
    ov.className = "vw-ov"; ov.setAttribute("role", "dialog"); ov.setAttribute("aria-modal", "true");
    ov.innerHTML = '<div class="vw-head"><div class="vw-title">' + esc(title) + '</div>' +
      '<button type="button" class="secondary small" data-x>關閉</button></div>' +
      '<div class="vw-stage"><img alt="' + esc(title) + '" draggable="false"></div>' +
      '<div class="vw-tools"><button type="button" class="secondary small" data-z="-">－</button>' +
      '<button type="button" class="secondary small" data-z="fit">整張</button>' +
      '<button type="button" class="secondary small" data-z="+">＋</button></div>';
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
    function close() { document.documentElement.classList.remove("sheet-open"); window.removeEventListener("keydown", key); ov.remove(); }
    function key(e) { if (e.key === "Escape") close(); }
    window.addEventListener("keydown", key);
    $("[data-x]", ov).onclick = close;
  }

  // ---------- 頁內面板（沿用正式版的 sheet 樣式） ----------
  function sheet(title, bodyHtml, actions) {
    var bd = document.createElement("div");
    bd.className = "sheet-backdrop";
    bd.innerHTML = '<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-title">' + esc(title) + '</div>' +
      '<div class="p-sheet-body">' + bodyHtml + '</div><div class="sheet-actions p-sheet-actions"></div></div>';
    var box = $(".p-sheet-actions", bd);
    function close() { document.documentElement.classList.remove("sheet-open"); bd.remove(); }
    actions.forEach(function (a) {
      var b = document.createElement("button"); b.type = "button"; b.className = a.cls || "secondary"; b.textContent = a.label;
      b.onclick = function () { if (a.onClick) { if (a.onClick(bd) === false) return; } close(); };
      box.appendChild(b);
    });
    if (actions.length === 1) box.style.gridTemplateColumns = "1fr";
    bd.addEventListener("click", function (e) { if (e.target === bd) close(); });
    document.body.appendChild(bd); document.documentElement.classList.add("sheet-open");
    return bd;
  }

  // =====================================================================
  // 畫面
  // =====================================================================
  function go(h) { if (location.hash === h) render(); else location.hash = h; }

  function render() {
    var h = location.hash.replace(/^#/, "");
    var m;
    window.scrollTo(0, 0);
    if (h === "new") return renderCreate(null);
    if ((m = h.match(/^c\/([^/]+)\/rev$/))) return renderCreate(findCase(m[1]));
    if ((m = h.match(/^c\/([^/]+)$/))) return renderDetail(findCase(m[1]));
    return renderList();
  }

  // ---------- 清單 ----------
  function card(c) {
    var wait = c.status === S_SALES ? "等 " + (person(c.salesId) || {}).name + " 確認"
      : c.status === S_SUP ? "等 " + pName(supOf(c)) + " 簽核"
      : c.status === S_CHAIR ? "等董事長批示"
      : c.status === S_RETURN ? "等開發改圖" : "";
    return '<a class="p-card" href="#c/' + c.id + '">' +
      '<div class="p-card-top"><span class="mono p-no">' + esc(c.no) + '</span>' +
      '<span class="badge status ' + BADGE[c.status] + '">' + esc(shownStatus(c)) + '</span></div>' +
      '<div class="p-card-title">' + esc(c.form.sampleName) + '</div>' +
      '<div class="p-card-meta">業務 ' + esc(pName(c.salesId)) + '・版次 ' + c.rev + '・' + esc(ago(c.updatedAt)) + '更新' +
      (wait ? '<br><span class="p-wait">' + esc(wait) + '</span>' : "") + '</div></a>';
  }
  function section(title, list, empty) {
    return '<section class="p-sec"><h3 class="p-sec-title">' + esc(title) + '<span class="p-count">' + list.length + '</span></h3>' +
      (list.length ? '<div class="p-cards">' + list.map(card).join("") + '</div>'
        : '<div class="p-empty">' + esc(empty) + '</div>') + '</section>';
  }
  function byNew(a, b) { return b.updatedAt - a.updatedAt; }

  function renderList() {
    fillWho();
    var u = me(), html = "";
    var all = state.cases.slice().sort(byNew);
    var open = function (c) { return c.status !== S_DONE && c.status !== S_VETO && c.status !== S_CANCEL && c.status !== S_DEVCANCEL; };
    if (u.role === "dev") {
      var f = ui.filter;
      var list = all.filter(function (c) { return f === "all" ? true : f === "open" ? open(c) : !open(c); });
      var ret = all.filter(function (c) { return c.status === S_RETURN; });
      html = '<div class="page-head"><div class="eyebrow">開發部</div><h2>開發案</h2>' +
        '<p class="lead">圖面審核 OK 後建案，系統會通知業務簽名；業務與主管都簽完就產生已簽認 PDF。</p></div>' +
        '<button type="button" class="primary p-wide" id="btn-new">＋ 建立開發案</button>' +
        (ret.length ? section("業務退回，要改圖", ret, "") : "") +
        '<div class="p-seg" role="tablist">' +
        [["open", "進行中"], ["closed", "已結案"], ["all", "全部"]].map(function (t) {
          return '<button type="button" role="tab" aria-selected="' + (f === t[0]) + '" data-f="' + t[0] + '">' + t[1] + '</button>';
        }).join("") + '</div>' +
        (list.length ? '<div class="p-cards">' + list.map(card).join("") + '</div>' : '<div class="p-empty">沒有開發案</div>');
    } else if (u.role === "sales") {
      var mine = all.filter(function (c) { return c.salesId === u.id; });
      html = '<div class="page-head"><div class="eyebrow">業務・' + esc(u.dept) + '</div><h2>' + esc(u.name) + ' 的開發案</h2>' +
        '<p class="lead">開發送來的圖面，看過尺寸、填好資料就簽名；再請你的主管簽。</p></div>' +
        section("待我確認", mine.filter(function (c) { return c.status === S_SALES; }), "目前沒有要你確認的圖面") +
        section("其他進度", mine.filter(function (c) { return c.status !== S_SALES; }), "還沒有其他開發案");
    } else if (u.role === "sup") {
      var mineS = all.filter(function (c) { return supOf(c) === u.id && c.sign.sales; });
      html = '<div class="page-head"><div class="eyebrow">' + esc(u.title) + '</div><h2>待我簽核</h2>' +
        '<p class="lead">業務簽好的開發案。確認要不要開發，手寫簽名後送出。</p></div>' +
        section("待我簽核", mineS.filter(function (c) { return c.status === S_SUP && c.supId === u.id; }), "目前沒有待簽核的開發案") +
        section("我簽過的", mineS.filter(function (c) { return c.sign.sup && c.sign.sup.by === u.id; }), "還沒有簽過");
    } else {
      html = '<div class="page-head"><div class="eyebrow">董事長</div><h2>待批示</h2>' +
        '<p class="lead">主管勾選「需董事長批示」的開發案才會送到這裡。</p></div>' +
        section("待批示", all.filter(function (c) { return c.status === S_CHAIR; }), "目前沒有待批示的開發案") +
        section("已批示", all.filter(function (c) { return c.sign.chair; }), "還沒有批示過");
    }
    app.innerHTML = html;
    var bn = $("#btn-new"); if (bn) bn.onclick = function () { go("#new"); };
    $$("[data-f]").forEach(function (b) { b.onclick = function () { ui.filter = b.getAttribute("data-f"); renderList(); }; });
  }

  // ---------- 建案／改版（開發） ----------
  function renderCreate(base) {
    if (me().role !== "dev") { go(""); return; }
    var isRev = !!base;
    if (isRev && base.status !== S_RETURN) { go("#c/" + base.id); return; }
    var d = ui.draft = { drawing: null, box: Object.assign({}, isRev ? base.box : (state.lastBox || SAMPLE_BOX)) };
    var lastReturn = isRev ? base.events.filter(function (e) { return e.action === "退回修改"; }).pop() : null;
    var salesOpts = PEOPLE.filter(function (p) { return p.role === "sales"; }).map(function (p) {
      return '<option value="' + p.id + '">' + esc(p.name + "（" + p.dept + "）") + '</option>';
    }).join("");
    app.innerHTML =
      '<a class="p-back" href="' + (isRev ? "#c/" + base.id : "#") + '">← 返回</a>' +
      '<div class="page-head"><div class="eyebrow">' + (isRev ? esc(base.no) + "・改版" : "開發部") + '</div>' +
      '<h2>' + (isRev ? "上傳修改後的圖面" : "建立開發案") + '</h2>' +
      (isRev ? '<p class="lead">改成版次 ' + (base.rev + 1) + '。舊版的簽名會作廢，業務與主管要重新簽名；業務填過的資料會保留。</p>'
        : '<p class="lead">圖面內部審核 OK 後再建案。</p>') + '</div>' +
      (lastReturn ? '<div class="p-callout warn"><b>' + esc(pName(lastReturn.by)) + ' 退回：</b>' + esc(lastReturn.note) + '</div>' : "") +
      '<section class="card p-panel"><h3 class="p-h">① 圖面</h3>' +
      '<div class="p-upload"><label class="secondary p-file">選擇 PDF 或圖片<input type="file" id="f-file" accept="application/pdf,image/*"></label>' +
      (isRev ? "" : '<button type="button" class="secondary" id="f-sample">使用示範圖面</button>') + '</div>' +
      '<p class="p-help" id="f-filemsg">一個開發案一張圖。PDF 只取第 1 頁。</p>' +
      '<div id="f-place" hidden><h3 class="p-h p-h2">② 簽名位置</h3>' +
      '<p class="p-help">把藍框拖到圖上「業務｜設計｜主管」章的位置，拖右下角調整大小。簽名會蓋進這三格。</p>' +
      '<div class="p-place"><img id="f-img" alt="圖面預覽"><div class="p-box" id="f-box">' +
      '<div class="p-box-head"><span>業務</span><span>設計</span><span>主管</span></div><div class="p-box-cells"><span></span><span></span><span></span></div>' +
      '<div class="p-box-handle" aria-hidden="true"></div></div></div>' +
      '<label class="p-check"><input type="checkbox" id="f-grid"> 圖面上沒有章，幫我畫出簽名框</label></div>' +
      '</section>' +
      '<section class="card p-panel"><h3 class="p-h">' + (isRev ? "③ 修改說明" : "③ 案件資料") + '</h3>' +
      (isRev
        ? field("修改說明", '<textarea id="f-revnote" rows="3" placeholder="例如：插銷孔位置下移 10mm"></textarea>', true) +
          field("圖號", '<input type="text" id="f-dno" value="' + esc(base.dev.drawingNo) + '">')
        : field("業務", '<select id="f-sales"><option value="">請選擇</option>' + salesOpts + '</select>', true, "誰提出這個開發") +
          field("樣品名稱", '<input type="text" id="f-name" placeholder="例如：(輕)輔助桿 φ48.6×2.5×0.25m">', true) +
          field("產品功能描述", '<textarea id="f-func" rows="3" placeholder="業務口頭說的需求，先幫他寫下來；業務簽名時可以補充"></textarea>') +
          '<div class="p-grid2">' + field("圖號", '<input type="text" id="f-dno">') +
          field("初估（原始）圖面", '<input type="text" id="f-init" placeholder="例如：版次 1 初估圖">') + '</div>' +
          field("報價完成時間", '<input type="date" id="f-quote">') +
          field("開發備註", '<textarea id="f-notes" rows="2" placeholder="會寫進紀錄表的「開發課進度紀錄」"></textarea>')) +
      '</section>' +
      '<div class="p-sticky"><button type="button" class="primary p-wide" id="f-go">設計簽名並送給業務</button></div>';

    var img = $("#f-img"), boxEl = $("#f-box"), place = $("#f-place");
    $("#f-grid").checked = !!d.box.grid;
    $("#f-grid").onchange = function () { d.box.grid = this.checked; };
    function showBox() {
      boxEl.style.left = d.box.x * 100 + "%"; boxEl.style.top = d.box.y * 100 + "%";
      boxEl.style.width = d.box.w * 100 + "%"; boxEl.style.height = d.box.h * 100 + "%";
    }
    function setDrawing(dr) {
      d.drawing = dr; img.src = dr.dataUrl; place.hidden = false; showBox();
      var pf = $(".p-file"); pf.classList.remove("invalid");
      var pe = pf.parentNode.nextElementSibling; if (pe && pe.classList.contains("p-err")) pe.remove();
      $("#f-filemsg").textContent = "已載入：" + dr.fileName + "　圖面指紋 " + String(dr.hash).slice(0, 12) + "…";
      var nm = $("#f-name"); if (nm && !nm.value) { nm.value = dr.fileName.replace(/\.[^.]+$/, "").replace(/^示範圖面/, ""); nm.dispatchEvent(new Event("input", { bubbles: true })); }
    }
    $("#f-file").onchange = function () {
      var f = this.files[0]; if (!f) return;
      $("#f-filemsg").textContent = "讀取中…";
      readDrawingFile(f).then(setDrawing).catch(function (e) { $("#f-filemsg").textContent = "讀不到這個檔案：" + e.message; });
    };
    var sb = $("#f-sample");
    if (sb) sb.onclick = function () {
      $("#f-filemsg").textContent = "讀取中…";
      sampleDrawing().then(function (dr) { d.box = Object.assign({}, SAMPLE_BOX); $("#f-grid").checked = false; setDrawing(dr); });
    };
    // 拖曳與縮放簽名框
    var dragging = null;
    boxEl.addEventListener("pointerdown", function (e) {
      e.preventDefault(); boxEl.setPointerCapture(e.pointerId);
      var r = img.getBoundingClientRect();
      dragging = { mode: e.target.classList.contains("p-box-handle") ? "size" : "move", sx: e.clientX, sy: e.clientY, b: Object.assign({}, d.box), W: r.width, H: r.height };
    });
    boxEl.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      var dx = (e.clientX - dragging.sx) / dragging.W, dy = (e.clientY - dragging.sy) / dragging.H, b = dragging.b;
      if (dragging.mode === "move") { d.box.x = clamp(b.x + dx, 0, 1 - b.w); d.box.y = clamp(b.y + dy, 0, 1 - b.h); }
      else { d.box.w = clamp(b.w + dx, 0.06, 1 - b.x); d.box.h = clamp(b.h + dy, 0.04, 1 - b.y); }
      showBox();
    });
    function endDrag() { dragging = null; }
    boxEl.addEventListener("pointerup", endDrag); boxEl.addEventListener("pointercancel", endDrag);

    $("#f-go").onclick = function () {
      clearErrors();
      var bad = [];
      if (!d.drawing) bad.push(["f-file", "請先選擇圖面"]);
      if (isRev) { if (!$("#f-revnote").value.trim()) bad.push(["f-revnote", "請寫修改說明"]); }
      else {
        if (!$("#f-sales").value) bad.push(["f-sales", "請選擇業務"]);
        if (!$("#f-name").value.trim()) bad.push(["f-name", "請填樣品名稱"]);
      }
      if (bad.length) { showErrors(bad); return; }
      signPad("設計簽名：" + me().name, "簽名會蓋在圖面「設計」格與紀錄表「開發課」欄").then(function (sig) {
        if (!sig) return;
        var now = Date.now(), c;
        state.lastBox = Object.assign({}, d.box);
        if (isRev) {
          c = base;
          ["design", "sales", "sup", "chair"].forEach(function (k) {
            if (c.sign[k]) c.voided.push({ key: k, rev: c.rev, by: c.sign[k].by, at: c.sign[k].at });
            c.sign[k] = null;
          });
          var note = $("#f-revnote").value.trim();
          c.rev += 1; c.drawing = d.drawing; c.box = Object.assign({}, d.box); c.supId = null;
          c.dev.drawingNo = $("#f-dno").value.trim();
          c.revisions.push({ rev: c.rev, at: now, by: state.me, hash: d.drawing.hash, fileName: d.drawing.fileName, note: note });
          c.sign.design = { img: sig, by: state.me, at: now, method: "本人手機" };
          c.status = S_SALES;
          addEvent(c, "改版", note + "；舊版簽名作廢，送業務重新確認");
        } else {
          c = newCase({
            salesId: $("#f-sales").value, drawing: d.drawing, box: Object.assign({}, d.box),
            sampleName: $("#f-name").value.trim(), func: $("#f-func").value.trim(), drawingNo: $("#f-dno").value.trim(),
            initDrawing: $("#f-init").value.trim(), quoteDone: $("#f-quote").value, notes: $("#f-notes").value.trim()
          });
          c.sign.design = { img: sig, by: state.me, at: now, method: "本人手機" };
          state.cases.push(c);
          addEvent(c, "建案", "設計簽名，送業務確認");
        }
        save().then(function () {
          toast("已用 LINE 通知業務 " + (person(c.salesId) || {}).name + "（示範）");
          go("#c/" + c.id);
        });
      });
    };
  }
  function field(label, control, required, hint) {
    return '<div class="p-field"><label class="p-label">' + esc(label) + (required ? '<span class="p-req">必填</span>' : "") + '</label>' +
      control + (hint ? '<p class="p-help">' + esc(hint) + '</p>' : "") + '</div>';
  }
  function clearErrors() { $$(".invalid").forEach(function (e) { e.classList.remove("invalid"); }); $$(".p-err").forEach(function (e) { e.remove(); }); }
  function showErrors(bad) {
    bad.forEach(function (b) {
      var el = document.getElementById(b[0]); if (!el) return;
      var target = el.type === "file" ? el.parentNode : el;
      target.classList.add("invalid");
      var p = document.createElement("p"); p.className = "p-err"; p.textContent = b[1];
      (el.type === "file" ? el.parentNode.parentNode : el).insertAdjacentElement("afterend", p);
    });
    var first = document.getElementById(bad[0][0]);
    if (first) (first.type === "file" ? first.parentNode : first).scrollIntoView({ block: "center", behavior: "smooth" });
  }

  // ---------- 案件明細 ----------
  function stepper(c) {
    var steps = [
      { k: "design", label: "設計", who: c.sign.design ? c.sign.design.by : "dev1" },
      { k: "sales", label: "業務", who: c.salesId },
      { k: "sup", label: "主管", who: supOf(c) }
    ];
    if (needChair(c) || c.status === S_CHAIR) steps.push({ k: "chair", label: "董事長", who: "ch" });
    var curKey = c.status === S_SALES ? "sales" : c.status === S_SUP ? "sup" : c.status === S_CHAIR ? "chair" : null;
    return '<ol class="p-steps">' + steps.map(function (s) {
      var sg = c.sign[s.k], cls = sg ? "done" : s.k === curKey ? "now" : "";
      if (s.k === "sup" && c.status === S_VETO) cls = "veto";
      if (s.k === "sales" && c.status === S_CANCEL) { cls = "veto"; sg = c.sign.cancel; }
      var whoName = s.k === "sup" ? (c.supId ? person(c.supId).name : "業務找主管") : (person(s.who) || {}).name;
      return '<li class="' + cls + '"><span class="p-dot"></span><span class="p-step-label">' + s.label + '</span>' +
        '<span class="p-step-who">' + esc(whoName) + '</span>' +
        '<span class="p-step-time">' + (sg ? esc(fmt(sg.at)) : s.k === curKey ? "等待中" : "") + '</span></li>';
    }).join("") + '<li class="' + (c.status === S_DONE ? "done" : "") + '"><span class="p-dot"></span><span class="p-step-label">完成</span>' +
      '<span class="p-step-who">' + (c.status === S_DONE ? "可交工固" : c.status === S_CANCEL ? "已取消" : c.status === S_VETO ? "不開發" : c.status === S_DEVCANCEL ? (isDev() ? "開發取消" : "已結案") : "") + '</span><span class="p-step-time">' + (c.closedAt && c.status === S_DONE ? esc(fmt(c.closedAt)) : "") + '</span></li></ol>';
  }

  function renderDetail(c) {
    if (!c) { go(""); return; }
    fillWho();
    var u = me();
    var face = ui.face && ui.face.caseId === c.id && c.status === S_SUP ? ui.face : null;
    var hash = c.revisions[c.revisions.length - 1].hash;
    var actionHtml = "", locked = needAck(c);
    if (locked) actionHtml = "";
    else if (face) actionHtml = supPanel(c, person(face.supId), true);
    else if (u.role === "sales" && c.salesId === u.id && c.status === S_SALES && c.sign.sales) actionHtml = '<section class="card p-panel p-action">' +
      '<h3 class="p-h">你已簽名，還差主管</h3><p class="p-help">請主管當面在你的手機上簽，或用 LINE 傳給主管。</p>' +
      '<div class="p-actions p-actions-1"><button type="button" class="primary" id="s-next">請主管簽名</button></div></section>';
    else if (u.role === "sales" && c.salesId === u.id && c.status === S_SALES) actionHtml = salesPanel(c);
    else if (u.role === "sup" && c.status === S_SUP && c.supId === u.id) actionHtml = supPanel(c, u, false);
    else if (u.role === "chair" && c.status === S_CHAIR) actionHtml = chairPanel(c);
    else actionHtml = statusPanel(c);

    app.innerHTML =
      '<a class="p-back" href="#">← 返回清單</a>' +
      '<div class="page-head"><div class="eyebrow mono">' + esc(c.no) + '</div><h2 class="p-title">' + esc(c.form.sampleName) + '</h2>' +
      '<div class="p-meta"><span class="badge status ' + BADGE[c.status] + '">' + esc(shownStatus(c)) + '</span>' +
      '<span>業務 ' + esc(pName(c.salesId)) + '</span><span>版次 ' + c.rev + '</span>' +
      '<span class="mono" title="圖面指紋 SHA-256">指紋 ' + esc(String(hash).slice(0, 8)) + '</span></div></div>' +
      stepper(c) +
      '<div class="p-seg" role="tablist">' +
      [["drawing", "圖面"], ["form", "紀錄表"], ["log", "簽核紀錄"]].map(function (t) {
        return '<button type="button" role="tab" aria-selected="' + (ui.tab === t[0]) + '" data-tab="' + t[0] + '">' + t[1] + '</button>';
      }).join("") + '</div>' +
      '<div id="view" class="p-view"><div class="p-loading">產生預覽中…</div></div>' +
      actionHtml;

    $$("[data-tab]").forEach(function (b) { b.onclick = function () { ui.tab = b.getAttribute("data-tab"); renderDetail(c); }; });
    if (locked) {
      $("#view").innerHTML = '<div class="p-locked"><span class="p-locked-icon" aria-hidden="true"></span>' +
        '<p>這是機密圖面，同意管制規範後才會顯示。</p><button type="button" class="secondary small" id="ack-again">閱讀管制通知</button></div>';
      $("#ack-again").onclick = function () { openAck(c); };
      openAck(c);
      return;
    }
    renderView(c);
    bindPanels(c, face);
  }

  // ---------- 機密圖面管制通知（業務看圖、填表前要先同意，每個開發案一次） ----------
  function needAck(c) {
    var u = me();
    return u.role === "sales" && c.salesId === u.id && c.status === S_SALES &&
      !(c.acks || []).some(function (a) { return a.by === u.id; });
  }
  var SHIELD = '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 2.8l7.2 2.7v5.6c0 4.6-3 8.6-7.2 10.1-4.2-1.5-7.2-5.5-7.2-10.1V5.5z"/><path d="M12 8v4.6M12 15.8v.2"/></svg>';
  function openAck(c) {
    if ($(".ack-backdrop")) return;
    var bd = document.createElement("div");
    bd.className = "sheet-backdrop ack-backdrop";
    bd.innerHTML = '<div class="sheet ack" role="dialog" aria-modal="true" aria-labelledby="ack-title">' +
      '<div class="ack-icon">' + SHIELD + '</div>' +
      '<h3 class="ack-title" id="ack-title">' + esc(ACK_TITLE) + '</h3>' +
      '<p class="ack-body">' + esc(ACK_BODY) + '</p>' +
      '<div class="ack-choices" role="radiogroup" aria-label="請選擇">' +
      '<label class="ack-check"><input type="radio" name="ack-choice" value="agree" id="ack-ok"><span>' + esc(ACK_CHECK) + '</span></label>' +
      '<label class="ack-check ack-cancel"><input type="radio" name="ack-choice" value="cancel" id="ack-cancel"><span>取消此開發<small>客戶不需要了，不用看圖，直接取消（要寫原因並簽名）</small></span></label>' +
      '</div>' +
      '<button type="button" class="primary ack-go" id="ack-go" disabled>確認並繼續</button>' +
      '<a class="ack-back" href="#">返回清單</a></div>';
    document.body.appendChild(bd); document.documentElement.classList.add("sheet-open");
    var cb = $("#ack-ok", bd), cc = $("#ack-cancel", bd), btn = $("#ack-go", bd);
    function close() { document.documentElement.classList.remove("sheet-open"); bd.remove(); }
    function sync() {
      btn.disabled = !cb.checked && !cc.checked;
      btn.textContent = cc.checked ? "取消此開發" : "確認並繼續";
      btn.className = (cc.checked ? "danger-solid" : "primary") + " ack-go";
    }
    cb.onchange = sync; cc.onchange = sync;
    $(".ack-back", bd).onclick = close;
    btn.onclick = function () {
      if (cc.checked) { close(); askCancel(c); return; }
      if (!cb.checked) return;
      c.acks = (c.acks || []).concat({ by: state.me, at: Date.now(), rev: c.rev, text: ACK_CHECK });
      addEvent(c, "同意機密聲明", ACK_CHECK);
      save().then(function () { close(); renderDetail(c); });
    };
    setTimeout(function () { cb.focus(); }, 50);
  }

  function renderView(c) {
    var v = $("#view");
    if (ui.tab === "log") { v.innerHTML = logHtml(c); return; }
    var p = ui.tab === "form" ? formCanvas(c) : drawingCanvas(c);
    p.then(function (cv) {
      if (!document.body.contains(v)) return;
      var url = cv.toDataURL("image/jpeg", 0.85);
      var title = ui.tab === "form" ? "紀錄表" : "圖面（版次 " + c.rev + "）";
      v.innerHTML = '<button type="button" class="p-preview" aria-label="放大看' + esc(title) + '"><img src="' + url + '" alt="' + esc(title) + '"><span class="p-zoom-hint">點圖放大</span></button>';
      $(".p-preview", v).onclick = function () { openViewer(url, title); };
    });
  }

  function logHtml(c) {
    var rows = c.events.filter(function (e) { return isDev() || e.action !== "開發取消"; }).slice().reverse().map(function (e) {
      return '<li><div class="p-log-top"><b>' + esc(e.action) + '</b><span class="mono">' + esc(fmtFull(e.at)) + '</span></div>' +
        '<div class="p-log-who">' + esc(pName(e.by)) + '・版次 ' + e.rev + '</div>' +
        (e.note ? '<div class="p-log-note">' + esc(e.note) + '</div>' : "") + '</li>';
    }).join("");
    var revs = c.revisions.slice().reverse().map(function (r) {
      return '<li><div class="p-log-top"><b>版次 ' + r.rev + '</b><span class="mono">' + esc(fmtFull(r.at)) + '</span></div>' +
        '<div class="p-log-who">' + esc(r.fileName) + '・' + esc(r.note || "") + '</div>' +
        '<div class="p-log-hash mono">SHA-256 ' + esc(r.hash) + '</div></li>';
    }).join("");
    var voided = c.voided.length ? '<h3 class="p-h p-h2">已作廢的簽名</h3><ul class="p-log">' + c.voided.map(function (v) {
      return '<li class="p-void"><div class="p-log-top"><b>版次 ' + v.rev + '　' + CELL_LABEL[v.key] + (v.key === "chair" ? "董事長" : "") + '</b><span class="mono">' + esc(fmtFull(v.at)) + '</span></div><div class="p-log-who">' + esc(pName(v.by)) + '（改版後失效）</div></li>';
    }).join("") + '</ul>' : "";
    return '<div class="card p-panel"><h3 class="p-h">操作紀錄</h3><ul class="p-log">' + rows + '</ul>' +
      '<h3 class="p-h p-h2">圖面版本</h3><ul class="p-log">' + revs + '</ul>' + voided +
      '<p class="p-help">紀錄只能新增，不能修改或刪除（正式版由資料庫保證）。</p></div>';
  }

  // 業務：填資料欄＋簽名
  function salesPanel(c) {
    var f = c.form;
    var prev = {}, chips = [];
    state.cases.forEach(function (o) {
      if (o.id !== c.id && o.salesId === c.salesId && o.form.customer && !prev[o.form.customer]) { prev[o.form.customer] = o.form; chips.push(o.form.customer); }
    });
    function inp(id, label, value, type, req, extra) {
      return field(label, '<input type="' + (type || "text") + '" id="' + id + '" value="' + esc(value) + '"' + (extra || "") + '>', req);
    }
    return '<section class="card p-panel p-action" id="act">' +
      '<h3 class="p-h">請確認圖面並填寫資料</h3>' +
      '<p class="p-help">先點上面的圖放大看尺寸。有問題按「需要修改」退回給開發。</p>' +
      (chips.length ? '<div class="p-field"><div class="p-label">帶入以前的客戶</div><div class="p-chips">' +
        chips.map(function (n) { return '<button type="button" class="p-chip" data-cust="' + esc(n) + '">' + esc(n) + '</button>'; }).join("") + '</div></div>' : "") +
      inp("s-customer", "客戶名稱", f.customer, "text", true) +
      '<div class="p-grid2">' + inp("s-contact", "連絡人", f.contact) + inp("s-phone", "電話", f.phone, "tel") + '</div>' +
      '<div class="p-grid2">' + inp("s-mobile", "手機", f.mobile, "tel") + inp("s-fax", "傳真", f.fax, "tel") + '</div>' +
      inp("s-project", "工程名稱", f.project) +
      '<div class="p-grid2">' + inp("s-site", "工程地點", f.site) + inp("s-qty", "預計數量", f.qty, "text", false, ' placeholder="例如：200 支"') + '</div>' +
      '<label class="p-check"><input type="checkbox" id="s-sample"' + (f.sample ? " checked" : "") + '> 樣品</label>' +
      inp("s-name", "樣品名稱", f.sampleName, "text", true) +
      field("產品功能描述", '<textarea id="s-func" rows="4">' + esc(f.func) + '</textarea>', true, "開發已先寫好，可以補充") +
      inp("s-use", "預計使用（出貨）時間", f.useDate, "date", true) +
      inp("s-quote", "預計報價時間", f.quoteDate, "date") +
      '<label class="p-check p-statement"><input type="checkbox" id="s-ok"> 我已確認本圖面（版次 ' + c.rev + '）的尺寸與規格，同意依此圖製作。</label>' +
      '<div class="p-actions"><button type="button" class="secondary" id="s-return">需要修改</button>' +
      '<button type="button" class="primary" id="s-sign">簽名確認</button></div>' +
      '<button type="button" class="p-link p-cancel-dev" id="s-cancel">取消此開發</button></section>';
  }

  function supPanel(c, sup, face) {
    var f = c.form;
    var sum = [["客戶", f.customer], ["工程", [f.project, f.site].filter(Boolean).join("・")], ["數量", f.qty + (f.sample ? "（樣品）" : "")], ["預計使用", slashDay(f.useDate)], ["功能", f.func]]
      .filter(function (r) { return r[1]; });
    return '<section class="card p-panel p-action" id="act">' +
      (face ? '<div class="p-callout info">當面簽：請把手機交給 <b>' + esc(pName(sup.id)) + '</b></div>' : "") +
      '<h3 class="p-h">評估欄</h3>' +
      '<p class="p-help">業務 ' + esc(pName(c.salesId)) + ' 已在 ' + esc(fmt(c.sign.sales.at)) + ' 簽名確認圖面。</p>' +
      '<dl class="p-sum">' + sum.map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join("") + '</dl>' +
      '<div class="p-field"><div class="p-label">開發與否<span class="p-req">必填</span></div><div class="p-radios" id="m-dec">' +
      '<label class="p-radio"><input type="radio" name="m-dec" value="同意開發"> 同意開發</label>' +
      '<label class="p-radio"><input type="radio" name="m-dec" value="否決"> 否決</label></div></div>' +
      '<div id="m-reason-wrap" hidden>' + field("否決原因", '<textarea id="m-reason" rows="2"></textarea>', true) + '</div>' +
      '<label class="p-check" id="m-chair-wrap"><input type="checkbox" id="m-chair"> 需董事長批示（偶爾需要時才勾）</label>' +
      '<label class="p-check p-statement"><input type="checkbox" id="m-ok"> 我已確認本圖面（版次 ' + c.rev + '）與紀錄表內容。</label>' +
      '<div class="p-actions"><button type="button" class="secondary" id="m-return">退回修改</button>' +
      '<button type="button" class="primary" id="m-sign">簽名送出</button></div>' +
      (face ? '<button type="button" class="p-link p-cancel-face" id="m-noface">主管不在旁邊，改傳 LINE</button>' : "") +
      '</section>';
  }

  function chairPanel(c) {
    return '<section class="card p-panel p-action" id="act"><h3 class="p-h">董事長批示</h3>' +
      '<p class="p-help">' + esc(pName(c.sign.sup.by)) + ' 已同意開發，並請董事長批示。</p>' +
      field("批示", '<textarea id="c-note" rows="3" placeholder="可不填"></textarea>') +
      '<div class="p-actions p-actions-1"><button type="button" class="primary" id="c-sign">簽名批示</button></div></section>';
  }

  function statusPanel(c) {
    var u = me(), body = "";
    if (c.status === S_DEVCANCEL && !isDev()) {
      return '<section class="card p-panel p-action"><h3 class="p-h">本案已結案</h3><p class="p-help">有問題請洽開發部。</p></section>';
    }
    if (c.status === S_DEVCANCEL) {
      body = '<h3 class="p-h">開發取消此開發案</h3>' +
        '<div class="p-callout warn"><b>' + esc(pName(c.sign.devCancel.by)) + '：</b>' + esc(c.sign.devCancel.reason) + '</div>' +
        '<p class="p-help">' + esc(fmtFull(c.sign.devCancel.at)) + ' 手寫簽名取消。業務與主管那邊只顯示「已結案」，看不到取消原因與這份 PDF。</p>' +
        '<div class="p-actions p-actions-1"><button type="button" class="primary" id="d-pdf">下載 PDF</button></div>';
    } else if (c.status === S_CANCEL) {
      body = '<h3 class="p-h">業務取消此開發</h3>' +
        '<div class="p-callout warn"><b>' + esc(pName(c.sign.cancel.by)) + '：</b>' + esc(c.sign.cancel.reason) + '</div>' +
        '<p class="p-help">' + esc(fmtFull(c.sign.cancel.at)) + ' 手寫簽名取消。PDF 會蓋「業務取消此開發」章，留存備查。</p>' +
        '<div class="p-actions"><button type="button" class="secondary" id="d-share">分享</button>' +
        '<button type="button" class="primary" id="d-pdf">下載 PDF</button></div>';
    } else if (c.status === S_DONE || c.status === S_VETO) {
      body = '<h3 class="p-h">' + (c.status === S_DONE ? "已簽認，可交工固製作" : "主管否決，本案不開發") + '</h3>' +
        (c.status === S_VETO ? '<p class="p-help">否決原因：' + esc(c.sign.sup.reason) + '</p>' : '<p class="p-help">已簽認 PDF 共 3 頁：紀錄表、圖面（含簽名）、簽核紀錄。</p>') +
        '<div class="p-actions"><button type="button" class="secondary" id="d-share">' + (c.status === S_DONE ? "分享（傳給工固）" : "分享") + '</button>' +
        '<button type="button" class="primary" id="d-pdf">下載 PDF</button></div>';
    } else if (c.status === S_RETURN) {
      var r = c.events.filter(function (e) { return e.action === "退回修改"; }).pop();
      body = '<h3 class="p-h">退回修改</h3><div class="p-callout warn"><b>' + esc(pName(r.by)) + '：</b>' + esc(r.note) + '</div>' +
        (u.role === "dev" ? '<div class="p-actions p-actions-1"><button type="button" class="primary" id="d-rev">上傳修改後的圖面</button></div>'
          : '<p class="p-help">等開發改圖後會再通知你。</p>') +
        (u.role === "sales" && c.salesId === u.id ? '<button type="button" class="p-link p-cancel-dev" id="s-cancel">取消此開發</button>' : "");
    } else {
      var waitWho = c.status === S_SALES ? pName(c.salesId) : c.status === S_SUP ? pName(c.supId) : "董事長";
      body = '<h3 class="p-h">等 ' + esc(waitWho) + (c.status === S_SALES ? " 確認" : c.status === S_SUP ? " 簽核" : " 批示") + '</h3>' +
        '<p class="p-help">' + esc(ago(c.updatedAt) === "剛剛" ? "剛送出" : "已等 " + ago(c.updatedAt).replace("前", "")) + '。超過 2 天會自動再用 LINE 提醒（正式版）。</p>' +
        (u.role === "dev" ? '<div class="p-actions p-actions-1"><button type="button" class="secondary" id="d-remind">現在提醒一次</button></div>' : "") +
        '<p class="p-help p-demo">示範：可在右上角切換成「' + esc(waitWho) + '」看對方的畫面。</p>';
    }
    var stillOpen = [S_SALES, S_SUP, S_CHAIR, S_RETURN].indexOf(c.status) >= 0;
    if (isDev() && stillOpen) {
      body += '<div class="p-devonly"><button type="button" class="p-link p-cancel-dev" id="d-cancel">取消此開發案</button>' +
        '<p class="p-help">只有開發部看得到這個選項。取消後業務那邊只顯示「已結案」，不會收到通知。</p></div>';
    }
    return '<section class="card p-panel p-action">' + body + '</section>';
  }

  function bindPanels(c, face) {
    var dc = $("#d-cancel"); if (dc) dc.onclick = function () { askDevCancel(c); };
    var sc = $("#s-cancel"); if (sc) sc.onclick = function () { askCancel(c); };
    // 業務
    var sSign = $("#s-sign");
    if (sSign) {
      $$("[data-cust]").forEach(function (b) {
        b.onclick = function () {
          var n = b.getAttribute("data-cust"), src = null;
          state.cases.forEach(function (o) { if (o.form.customer === n && o.salesId === c.salesId) src = o.form; });
          if (!src) return;
          [["s-customer", "customer"], ["s-contact", "contact"], ["s-phone", "phone"], ["s-mobile", "mobile"], ["s-fax", "fax"]].forEach(function (p) { $("#" + p[0]).value = src[p[1]] || ""; });
          toast("已帶入「" + n + "」的連絡資料");
        };
      });
      var readForm = function () {
        var f = c.form;
        f.customer = $("#s-customer").value.trim(); f.contact = $("#s-contact").value.trim(); f.phone = $("#s-phone").value.trim();
        f.mobile = $("#s-mobile").value.trim(); f.fax = $("#s-fax").value.trim(); f.project = $("#s-project").value.trim();
        f.site = $("#s-site").value.trim(); f.qty = $("#s-qty").value.trim(); f.sample = $("#s-sample").checked;
        f.sampleName = $("#s-name").value.trim(); f.func = $("#s-func").value.trim(); f.quoteDate = $("#s-quote").value; f.useDate = $("#s-use").value;
      };
      $("#s-return").onclick = function () { readForm(); askReturn(c, "業務"); };
      sSign.onclick = function () {
        clearErrors(); readForm();
        var f = c.form, bad = [];
        if (!f.customer) bad.push(["s-customer", "請填客戶名稱"]);
        if (!f.sampleName) bad.push(["s-name", "請填樣品名稱"]);
        if (!f.func) bad.push(["s-func", "請填產品功能描述"]);
        if (!f.useDate) bad.push(["s-use", "請選預計使用（出貨）時間"]);
        if (!$("#s-ok").checked) bad.push(["s-ok", "請勾選確認"]);
        if (bad.length) { showErrors(bad); return; }
        signPad("業務簽名：" + me().name, "會蓋在圖面「業務」格與紀錄表「業務確認」").then(function (sig) {
          if (!sig) return;
          c.sign.sales = { img: sig, by: state.me, at: Date.now(), method: "本人手機", statement: "我已確認本圖面（版次 " + c.rev + "）的尺寸與規格，同意依此圖製作。" };
          addEvent(c, "業務簽名", "填寫資料欄並簽名");
          save().then(function () { askSupervisor(c); });
        });
      };
    }
    var sNext = $("#s-next"); if (sNext) sNext.onclick = function () { askSupervisor(c); };
    // 主管
    var mSign = $("#m-sign");
    if (mSign) {
      var supId = face ? face.supId : state.me;
      $$('input[name="m-dec"]').forEach(function (r) {
        r.onchange = function () {
          var veto = r.value === "否決" && r.checked;
          $("#m-reason-wrap").hidden = !veto; $("#m-chair-wrap").hidden = veto;
        };
      });
      $("#m-return").onclick = function () { askReturn(c, "主管", supId); };
      var nf = $("#m-noface");
      if (nf) nf.onclick = function () {
        ui.face = null; save().then(function () { toast("已用 LINE 通知 " + pName(c.supId) + "（示範）"); renderDetail(c); });
      };
      mSign.onclick = function () {
        clearErrors();
        var dec = ($('input[name="m-dec"]:checked') || {}).value, bad = [];
        if (!dec) bad.push(["m-dec", "請選同意開發或否決"]);
        if (dec === "否決" && !$("#m-reason").value.trim()) bad.push(["m-reason", "請寫否決原因"]);
        if (!$("#m-ok").checked) bad.push(["m-ok", "請勾選確認"]);
        if (bad.length) { showErrors(bad); return; }
        var sp = person(supId);
        signPad("主管簽名：" + sp.name, "會蓋在圖面「主管」格與紀錄表「主管簽名」").then(function (sig) {
          if (!sig) return;
          var now = Date.now(), chair = dec === "同意開發" && $("#m-chair").checked;
          c.sign.sup = {
            img: sig, by: supId, at: now, decision: dec, reason: dec === "否決" ? $("#m-reason").value.trim() : "", needChair: chair,
            method: face ? "當面簽（在業務 " + (person(c.salesId) || {}).name + " 的手機）" : "本人手機",
            statement: "我已確認本圖面（版次 " + c.rev + "）與紀錄表內容。"
          };
          ui.face = null;
          addEvent(c, dec === "否決" ? "主管否決" : "主管簽名", (dec === "否決" ? "否決：" + c.sign.sup.reason : "同意開發") + (face ? "（當面簽）" : "") + (chair ? "，需董事長批示" : ""), supId);
          if (dec === "否決") { c.status = S_VETO; c.closedAt = now; toast("已用 LINE 通知開發與業務：主管否決（示範）"); }
          else if (chair) { c.status = S_CHAIR; toast("已用 LINE 通知董事長批示（示範）"); }
          else { c.status = S_DONE; c.closedAt = now; addEvent(c, "結案", "已簽認，可交工固製作", supId); toast("已簽認！已用 LINE 通知開發 王小明（示範）"); }
          save().then(function () { ui.tab = "drawing"; renderDetail(c); });
        });
      };
    }
    // 董事長
    var cSign = $("#c-sign");
    if (cSign) cSign.onclick = function () {
      signPad("董事長簽名", "會寫在紀錄表「董事長批示」欄").then(function (sig) {
        if (!sig) return;
        var now = Date.now();
        c.sign.chair = { img: sig, by: state.me, at: now, note: $("#c-note").value.trim(), method: "本人手機" };
        c.status = S_DONE; c.closedAt = now;
        addEvent(c, "董事長批示", c.sign.chair.note || "已批示");
        addEvent(c, "結案", "已簽認，可交工固製作");
        save().then(function () { toast("已簽認！已用 LINE 通知開發（示範）"); ui.tab = "form"; renderDetail(c); });
      });
    };
    // 其他
    var dp = $("#d-pdf");
    if (dp) dp.onclick = function () {
      dp.disabled = true; dp.textContent = "產生中…";
      signedPdf(c).then(function (blob) {
        var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = pdfName(c);
        document.body.appendChild(a); a.click(); a.remove();
        dp.disabled = false; dp.textContent = "下載 PDF";
      });
    };
    var ds = $("#d-share");
    if (ds) ds.onclick = function () {
      signedPdf(c).then(function (blob) {
        var file = new File([blob], pdfName(c), { type: "application/pdf" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: c.no }).catch(function () {});
        } else {
          toast("這個瀏覽器不能直接分享檔案，請先下載 PDF 再用 LINE 傳送");
        }
      });
    };
    var dr = $("#d-rev"); if (dr) dr.onclick = function () { go("#c/" + c.id + "/rev"); };
    var dm = $("#d-remind");
    if (dm) dm.onclick = function () {
      addEvent(c, "提醒", "開發手動提醒"); save();
      var who = c.status === S_SALES ? person(c.salesId).name : c.status === S_SUP ? person(c.supId).name : "董事長";
      toast("已用 LINE 再提醒 " + who + " 一次（示範）");
    };
  }

  function askCancel(c) {
    var quick = ["客戶不需要了", "客戶改用現有產品", "價格不符", "交期來不及"];
    var bd = sheet("取消此開發？",
      '<p class="sheet-body">取消後本案結案，不會再送主管，開發也會收到通知。請寫原因，下一步要手寫簽名。</p>' +
      '<div class="p-chips p-chips-sheet">' + quick.map(function (q) { return '<button type="button" class="p-chip" data-q="' + esc(q) + '">' + esc(q) + '</button>'; }).join("") + '</div>' +
      '<textarea id="x-note" rows="3" placeholder="取消原因（必填）"></textarea>',
      [{ label: "返回" }, {
        label: "下一步：簽名", cls: "danger-solid", onClick: function (root) {
          var t = $("#x-note", root), note = t.value.trim();
          if (!note) { t.classList.add("invalid"); t.focus(); return false; }
          setTimeout(function () {
            signPad("取消此開發：" + me().name, "簽名確認取消 " + c.no + "（" + c.form.sampleName + "）").then(function (sig) {
              if (!sig) return;
              var now = Date.now();
              c.sign.cancel = { img: sig, by: state.me, at: now, reason: note, method: "本人手機", statement: "本人確認取消此開發。" };
              c.status = S_CANCEL; c.closedAt = now; ui.face = null;
              addEvent(c, "業務取消", note);
              save().then(function () { toast("已取消此開發，已用 LINE 通知開發 王小明（示範）"); ui.tab = "log"; renderDetail(c); });
            });
          }, 0);
        }
      }]);
    $$("[data-q]", bd).forEach(function (b) {
      b.onclick = function () { var t = $("#x-note", bd); t.value = (t.value ? t.value + "；" : "") + b.getAttribute("data-q"); t.classList.remove("invalid"); t.focus(); };
    });
  }

  function askDevCancel(c) {
    var quick = ["業務口頭表示不做了", "客戶不需要了", "重複建案", "併入其他開發案"];
    var bd = sheet("取消此開發案？",
      '<p class="sheet-body">只有開發部看得到。取消後本案結案，業務與主管那邊只顯示「已結案」，不會收到通知。請寫原因，下一步要手寫簽名。</p>' +
      '<div class="p-chips p-chips-sheet">' + quick.map(function (q) { return '<button type="button" class="p-chip" data-q="' + esc(q) + '">' + esc(q) + '</button>'; }).join("") + '</div>' +
      '<textarea id="dx-note" rows="3" placeholder="取消原因（必填）"></textarea>',
      [{ label: "返回" }, {
        label: "下一步：簽名", cls: "danger-solid", onClick: function (root) {
          var t = $("#dx-note", root), note = t.value.trim();
          if (!note) { t.classList.add("invalid"); t.focus(); return false; }
          setTimeout(function () {
            signPad("開發取消：" + me().name, "簽名確認取消 " + c.no + "（" + c.form.sampleName + "）").then(function (sig) {
              if (!sig) return;
              var now = Date.now();
              c.sign.devCancel = { img: sig, by: state.me, at: now, reason: note, method: "本人手機", statement: "開發課確認取消此開發。" };
              c.status = S_DEVCANCEL; c.closedAt = now; ui.face = null;
              addEvent(c, "開發取消", note);
              save().then(function () { toast("已取消。業務那邊顯示「已結案」，不會通知業務"); ui.tab = "log"; renderDetail(c); });
            });
          }, 0);
        }
      }]);
    $$("[data-q]", bd).forEach(function (b) {
      b.onclick = function () { var t = $("#dx-note", bd); t.value = (t.value ? t.value + "；" : "") + b.getAttribute("data-q"); t.classList.remove("invalid"); t.focus(); };
    });
  }

  function askReturn(c, roleLabel, by) {
    var quick = ["尺寸需要調整", "孔位需要調整", "材質需要確認", "請再跟我討論"];
    var bd = sheet("退回給開發修改",
      '<p class="sheet-body">寫下要改什麼，開發改好會再送來給你簽。</p>' +
      '<div class="p-chips p-chips-sheet">' + quick.map(function (q) { return '<button type="button" class="p-chip" data-q="' + esc(q) + '">' + esc(q) + '</button>'; }).join("") + '</div>' +
      '<textarea id="r-note" rows="3" placeholder="例如：插銷孔要往下移 10mm"></textarea>',
      [{ label: "取消" }, {
        label: "退回", cls: "primary", onClick: function (root) {
          var t = $("#r-note", root), note = t.value.trim();
          if (!note) { t.classList.add("invalid"); t.focus(); return false; }
          var who = by || state.me;
          c.status = S_RETURN; ui.face = null;
          addEvent(c, "退回修改", note, who);
          save().then(function () { toast("已用 LINE 通知開發 王小明（示範）"); renderDetail(c); });
        }
      }]);
    $$("[data-q]", bd).forEach(function (b) {
      b.onclick = function () { var t = $("#r-note", bd); t.value = (t.value ? t.value + "；" : "") + b.getAttribute("data-q"); t.focus(); };
    });
  }

  function askSupervisor(c) {
    var sp = person(c.salesId);
    var opts = PEOPLE.filter(function (p) { return p.role === "sup"; }).map(function (p) {
      return '<option value="' + p.id + '"' + (p.id === sp.sup ? " selected" : "") + '>' + esc(p.name + "（" + p.title + "）") + '</option>';
    }).join("");
    var pick = function (root) { return $("#q-sup", root).value; };
    sheet("已簽名！接下來請主管簽",
      '<p class="sheet-body">主管在旁邊就直接在你的手機上簽；不在的話用 LINE 傳給他。</p>' +
      '<label class="p-label" for="q-sup">主管</label><select id="q-sup">' + opts + '</select>',
      [{
        label: "傳 LINE 給主管", onClick: function (root) {
          c.supId = pick(root); c.status = S_SUP; addEvent(c, "送主管簽核", "以 LINE 通知 " + pName(c.supId));
          save().then(function () { toast("已用 LINE 通知 " + pName(c.supId) + "（示範）"); renderDetail(c); });
        }
      }, {
        label: "主管在旁邊，當面簽", cls: "primary", onClick: function (root) {
          c.supId = pick(root); c.status = S_SUP; addEvent(c, "送主管簽核", "當面簽：" + pName(c.supId));
          ui.face = { caseId: c.id, supId: c.supId };
          save().then(function () { renderDetail(c); var a = $("#act"); if (a) a.scrollIntoView({ behavior: "smooth" }); });
        }
      }]);
  }

  // ---------- 身分切換 ----------
  function fillWho() {
    var sel = $("#who");
    sel.innerHTML = PEOPLE.map(function (p) {
      var label = ROLE_NAME[p.role] + "｜" + p.name + (p.dept ? "（" + p.dept + "）" : p.title && p.role !== "dev" && p.role !== "chair" ? "（" + p.title + "）" : "");
      var n = countTodo(p);
      return '<option value="' + p.id + '"' + (p.id === state.me ? " selected" : "") + '>' + esc(label + (n ? "・待辦 " + n : "")) + '</option>';
    }).join("");
    sel.onchange = function () { state.me = sel.value; ui.face = null; save(); if (location.hash) go(""); else render(); };
  }
  function countTodo(p) {
    return state.cases.filter(function (c) {
      if (p.role === "dev") return c.status === S_RETURN;
      if (p.role === "sales") return c.status === S_SALES && c.salesId === p.id;
      if (p.role === "sup") return c.status === S_SUP && c.supId === p.id;
      return c.status === S_CHAIR;
    }).length;
  }

  // 改了欄位就清掉那一欄的錯誤提示
  function clearOne(e) {
    var el = e.target, holder = el.closest(".p-radios, .p-file, .p-check") || el;
    if (!holder.classList.contains("invalid") && !el.classList.contains("invalid")) return;
    holder.classList.remove("invalid"); el.classList.remove("invalid");
    var after = holder.classList.contains("p-file") ? holder.parentNode : holder;
    var next = after.nextElementSibling;
    if (next && next.classList.contains("p-err")) next.remove();
    else if (el.nextElementSibling && el.nextElementSibling.classList.contains("p-err")) el.nextElementSibling.remove();
  }
  app.addEventListener("input", clearOne);
  app.addEventListener("change", clearOne);

  // ---------- 啟動 ----------
  $("#reset").onclick = function () {
    sheet("重設示範資料？", '<p class="sheet-body">這支手機上的示範開發案會全部清掉，恢復成一開始的兩筆。</p>', [
      { label: "取消" },
      { label: "重設", cls: "danger-solid", onClick: function () { seed().then(function () { go(""); toast("已重設"); }); } }
    ]);
  };
  window.addEventListener("hashchange", render);
  dbGet("state").then(function (s) {
    if (s && s.cases) { state = s; return; }
    return seed();
  }).catch(function () { return seed(); }).then(render);
})();
