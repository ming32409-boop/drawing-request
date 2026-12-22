// 新產品開發（原型）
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
    { id: "ch", name: "蔡宏達", role: "chair", title: "最高主管" }
  ];
  var ROLE_NAME = { dev: "開發", sales: "業務", sup: "主管", chair: "最高主管" };

  var S_SALES = "待業務確認", S_SUP = "待主管簽核", S_CHAIR = "待最高主管批示",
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
  var ui = { filter: "open", tab: "drawing", face: null, draft: null, from: null, flash: null, cancelOpen: null };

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
  // 浮水印：斜向重複的公司 LOGO 與「機密圖面」
  var WATERMARK_TEXT = "機密圖面";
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
        x.fillText(label, xx, yy + ls * 0.6);
      }
    }
    x.restore();
  }
  function drawingCanvas(c) {
    var ps = [loadImg(c.drawing.dataUrl)].concat(CELLS.map(function (k) { return loadImg(c.sign[k] && c.sign[k].img); }));
    ps.push(loadImg("logo.png").catch(function () { return null; }));
    return Promise.all(ps).then(function (r) {
      var im = r[0], cv = mkCanvas(c.drawing.w, c.drawing.h), x = cv.getContext("2d");
      x.drawImage(im, 0, 0, cv.width, cv.height);
      drawWatermark(x, cv.width, cv.height, r[r.length - 1], WATERMARK_TEXT);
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
        text(x, who.title + "　" + who.name + (sup.needChair ? "　｜需最高主管批示" : ""), R - 10, 990, { size: 16, align: "right", font: SANS, color: "#666" });
      }
      // 最高主管批示
      hline(x, L, R, 1010, 3.5); hline(x, L, R, 1112, 3.5); vline(x, 300, 1010, 1112);
      text(x, "最高主管批示", 180, 1061, { size: 27, align: "center", weight: 700 });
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
      var labels = { design: "設計／開發課", sales: "業務", sup: "業務主管", chair: "最高主管", cancel: "業務（取消此開發）", devCancel: "開發課（取消此開發）" };
      keys.forEach(function (k, i) {
        var s = c.sign[k];
        x.strokeRect(L, y, 1100, 118);
        drawFit(x, ims[i], L + 10, y + 10, 230, 98);
        text(x, labels[k] + "　" + pName(s.by), L + 260, y + 26, { size: 21, font: SANS, weight: 600 });
        text(x, fmtFull(s.at) + "　" + (s.method || ""), L + 260, y + 58, { size: 18, font: SANS, color: "#444", max: 820 });
        var extra = s.statement || "";
        if (k === "sup") extra = (s.decision || "") + (s.needChair ? "・需最高主管批示" : "") + "　" + extra;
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
    return Promise.all([formCanvas(c), drawingCanvas(c), auditCanvas(c)]).then(function (cvs) {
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
  // 畫面：沿用「圖面資料申請」的元件（分頁、申請單卡片、進度圓點、表單區段、
  // 駁回原因、訊息、空狀態），讓兩個功能看起來、用起來是同一個 App。
  // =====================================================================
  function go(h) { if (location.hash === h) render(); else location.hash = h; }

  // ---------- 分頁（依角色） ----------
  function tabsFor(u) {
    if (u.role === "dev") return [["list", "開發案"], ["new", "建立開發案"]];
    if (u.role === "sales") return [["todo", "待我確認"], ["list", "我的開發案"]];
    if (u.role === "sup") return [["todo", "待我簽核"], ["list", "已簽核"]];
    return [["todo", "待批示"], ["list", "已批示"]];
  }
  function homeTab(u) { return u.role === "dev" ? "list" : "todo"; }
  function renderTabs(active) {
    var u = me(), nav = $("#tabs"), n = countTodo(u);
    nav.innerHTML = tabsFor(u).map(function (t) {
      var cnt = (t[0] === "todo" || (u.role === "dev" && t[0] === "list")) && n ? ' <span class="count">' + n + '</span>' : "";
      return '<a href="#' + t[0] + '" data-tab="' + t[0] + '"' + (t[0] === active ? ' class="active" aria-current="page"' : "") + '>' + t[1] + cnt + '</a>';
    }).join("");
    nav.hidden = false;
    $("#who-name").textContent = u.name + (u.role === "sales" ? "（" + u.dept + "）" : u.title && u.role !== "dev" ? "（" + u.title + "）" : "");
  }

  // ---------- 訊息（動作完成後顯示在頁面上方，和申請頁一樣） ----------
  function toast(text, type) { ui.flash = { type: type || "success", text: text }; showFlash(); }
  function showFlash() {
    var el = $("#flash"); if (!el || !ui.flash) return;
    el.className = "message " + ui.flash.type; el.textContent = ui.flash.text; el.hidden = false;
    ui.flash = null;
  }
  function flashBox() { return '<div id="flash" class="message" role="status" aria-live="polite" hidden></div>'; }

  function render() {
    var h = location.hash.replace(/^#/, ""), m, u = me();
    window.scrollTo(0, 0);
    if (h === "new" && u.role === "dev") { ui.from = "new"; return renderCreate(null); }
    if ((m = h.match(/^c\/([^/]+)\/rev$/))) return renderCreate(findCase(m[1]));
    if ((m = h.match(/^c\/([^/]+)$/))) return renderDetail(findCase(m[1]));
    var tab = h === "todo" || h === "list" ? h : homeTab(u);
    if (u.role === "dev" && tab === "todo") tab = "list";
    ui.from = tab;
    return renderList(tab);
  }

  // ---------- 卡片：和「我的申請」「待我簽核」同一種 ----------
  function progressSteps(c) {
    var dev = isDev();
    var steps = [["設計", c.sign.design ? "done" : "current"]];
    var sales = c.status === S_CANCEL ? "rejected" : c.sign.sales ? "done" : (c.status === S_SALES || c.status === S_RETURN) ? "current" : "todo";
    steps.push([c.status === S_CANCEL ? "業務取消" : c.status === S_RETURN ? "退回修改" : "業務", sales]);
    var sup = c.status === S_VETO ? "rejected" : c.sign.sup ? "done" : c.status === S_SUP ? "current" : "todo";
    steps.push([c.status === S_VETO ? "主管否決" : "主管", sup]);
    if (needChair(c) || c.status === S_CHAIR) steps.push(["最高主管", c.sign.chair ? "done" : c.status === S_CHAIR ? "current" : "todo"]);
    var last = c.status === S_DONE ? ["完成", "done"] : c.status === S_DEVCANCEL ? (dev ? ["開發取消", "rejected"] : ["已結案", "done"]) : ["完成", "todo"];
    steps.push(last);
    if (c.status === S_DEVCANCEL) steps.forEach(function (s) { if (s[1] === "current") s[1] = "todo"; });
    var words = { done: "已完成", current: "進行中", todo: "尚未開始", rejected: "未通過" };
    return '<ol class="progress" style="grid-template-columns:repeat(' + steps.length + ',1fr)" aria-label="進度：' +
      esc(steps.map(function (s) { return s[0] + words[s[1]]; }).join("，")) + '">' +
      steps.map(function (s) { return '<li class="' + s[1] + '">' + esc(s[0]) + '</li>'; }).join("") + '</ol>';
  }
  function waitSince(c) {
    var e = c.events.filter(function (x) { return x.action !== "同意機密聲明" && x.action !== "提醒"; }).pop();
    return e ? e.at : c.createdAt;
  }
  function urgencyHtml(c) {
    if ([S_SALES, S_SUP, S_CHAIR, S_RETURN].indexOf(c.status) < 0) return "";
    var hours = (Date.now() - waitSince(c)) / 3600000;
    var wait = hours < 1 ? "等待不到 1 小時" : hours < 24 ? "已等 " + Math.floor(hours) + " 小時" : "已等 " + Math.floor(hours / 24) + " 天";
    var h = '<span class="u-chip u-wait' + (hours >= 48 ? " u-late" : "") + '">' + wait + '</span>';
    if (c.form.useDate) {
      var days = Math.round((Date.parse(c.form.useDate + "T00:00:00") - Date.parse(isoDay() + "T00:00:00")) / 86400000);
      var md = c.form.useDate.slice(5).replace("-", "/");
      h += days < 0 ? '<span class="u-chip u-need u-over">預計使用已過 ' + (-days) + ' 天</span>'
        : days <= 7 ? '<span class="u-chip u-need u-soon">預計使用剩 ' + days + ' 天（' + md + '）</span>'
        : '<span class="u-chip u-need">預計使用 ' + md + '</span>';
    }
    return '<div class="urgency">' + h + '</div>';
  }
  function card(c) {
    return '<li class="request-item"><a class="item-head p-item-link" href="#c/' + c.id + '">' +
      '<div class="item-top"><span class="doc-no">' + esc(c.no) + '</span>' +
      '<span class="badge status ' + BADGE[c.status] + '">' + esc(shownStatus(c)) + '</span></div>' +
      '<p class="item-summary">' + esc(c.form.sampleName) + '</p>' +
      '<div class="item-meta-row"><p class="item-meta">業務 ' + esc(pName(c.salesId)) + '・版次 ' + c.rev + '・' + esc(fmtDay(c.createdAt)) + '</p>' +
      '<span class="chev p-go" aria-hidden="true"></span></div>' +
      urgencyHtml(c) + progressSteps(c) + '</a></li>';
  }
  function list(cases, emptyTitle, emptyHint) {
    if (!cases.length) return '<div class="empty-state"><p class="empty-title">' + esc(emptyTitle) + '</p>' + (emptyHint ? '<p class="empty-hint">' + esc(emptyHint) + '</p>' : "") + '</div>';
    return '<ul class="request-list">' + cases.map(card).join("") + '</ul>';
  }
  function head(eyebrow, title, lead) {
    return '<div class="page-head"><span class="eyebrow">' + esc(eyebrow) + '</span><h2>' + esc(title) + '</h2>' + (lead ? '<p class="lead">' + esc(lead) + '</p>' : "") + '</div>';
  }
  function byNew(a, b) { return b.updatedAt - a.updatedAt; }
  function byWait(a, b) { return waitSince(a) - waitSince(b); }
  function isOpen(c) { return [S_SALES, S_SUP, S_CHAIR, S_RETURN].indexOf(c.status) >= 0; }

  function renderList(tab) {
    renderTabs(tab);
    var u = me(), all = state.cases.slice(), html = "";
    if (u.role === "dev") {
      var f = ui.filter;
      var shown = all.filter(function (c) {
        return f === "all" ? true : f === "return" ? c.status === S_RETURN : f === "open" ? isOpen(c) : !isOpen(c);
      }).sort(function (a, b) {   // 退回修改的排最前面，其餘依等待時間
        var ra = a.status === S_RETURN ? 0 : 1, rb = b.status === S_RETURN ? 0 : 1;
        return ra !== rb ? ra - rb : (f === "closed" || f === "all" ? byNew(a, b) : byWait(a, b));
      });
      html = head("進度追蹤", "開發案") + flashBox() +
        '<div class="filter-row"><div class="status-filter" role="group" aria-label="狀態">' +
        [["open", "進行中"], ["return", "退回修改"], ["closed", "已結案"], ["all", "全部"]].map(function (t) {
          return '<button type="button" data-f="' + t[0] + '" aria-pressed="' + (f === t[0]) + '">' + t[1] + '</button>';
        }).join("") + '</div></div>' +
        list(shown, f === "return" ? "沒有被退回的開發案" : f === "open" ? "沒有進行中的開發案" : "沒有開發案", f === "open" ? "圖面內部審核 OK 後，到「建立開發案」送給業務確認。" : "");
    } else if (u.role === "sales") {
      var mine = all.filter(function (c) { return c.salesId === u.id; });
      html = tab === "todo"
        ? head("業務確認", "待我確認", "開發送來的圖面：看過尺寸、填好資料欄後手寫簽名，再請你的主管簽。") + flashBox() +
          list(mine.filter(function (c) { return c.status === S_SALES; }).sort(byWait), "目前沒有要你確認的圖面", "開發送圖面來時，會用 LINE 通知你。")
        : head("進度追蹤", "我的開發案") + flashBox() + list(mine.filter(function (c) { return c.status !== S_SALES; }).sort(byNew), "還沒有其他開發案", "");
    } else if (u.role === "sup") {
      html = tab === "todo"
        ? head("主管簽核", "待我簽核", "業務已簽名確認的開發案。決定要不要開發，手寫簽名後送出。") + flashBox() +
          list(all.filter(function (c) { return c.status === S_SUP && c.supId === u.id; }).sort(byWait), "目前沒有待簽核的開發案", "業務簽好名、傳給你時，會用 LINE 通知你。")
        : head("簽核紀錄", "已簽核") + flashBox() + list(all.filter(function (c) { return c.sign.sup && c.sign.sup.by === u.id; }).sort(byNew), "還沒有簽核過的開發案", "");
    } else {
      html = tab === "todo"
        ? head("最高主管批示", "待批示", "主管勾選「需最高主管批示」的開發案。") + flashBox() +
          list(all.filter(function (c) { return c.status === S_CHAIR; }).sort(byWait), "目前沒有待批示的開發案", "")
        : head("簽核紀錄", "已批示") + flashBox() + list(all.filter(function (c) { return c.sign.chair; }).sort(byNew), "還沒有批示過的開發案", "");
    }
    app.innerHTML = html;
    showFlash();
    $$("[data-f]").forEach(function (b) { b.onclick = function () { ui.filter = b.getAttribute("data-f"); renderList(tab); }; });
  }

  // ---------- 表單小工具（和申請表單同樣的欄位、必填星號、錯誤訊息） ----------
  function field(id, label, control, o) {
    o = o || {};
    return '<div class="field">' + (label ? '<label for="' + id + '">' + esc(label) + (o.req ? ' <span class="req" aria-hidden="true">*</span>' : "") + '</label>' : "") +
      (o.hint ? '<p class="hint-text p-hint">' + esc(o.hint) + '</p>' : "") + control +
      '<p class="field-error" data-for="' + id + '"></p></div>';
  }
  function input(id, value, type, extra) { return '<input id="' + id + '" type="' + (type || "text") + '" value="' + esc(value || "") + '"' + (extra || "") + '>'; }
  function section(no, title, body, sub) {
    return '<div class="form-section"><h3 class="section-title"><span class="step-no">' + no + '</span>' + esc(title) +
      (sub ? '<span class="sub">' + esc(sub) + '</span>' : "") + '</h3>' + body + '</div>';
  }
  function clearErrors() {
    $$(".invalid").forEach(function (e) { e.classList.remove("invalid"); });
    $$(".field-error").forEach(function (e) { e.textContent = ""; });
  }
  function showErrors(bad) {
    bad.forEach(function (b) {
      var el = document.getElementById(b[0]), err = $('.field-error[data-for="' + b[0] + '"]');
      if (err) err.textContent = b[1];
      if (el) (el.type === "file" ? el.parentNode : el.type === "checkbox" || el.type === "radio" ? el.closest(".p-confirm, .choices") || el : el).classList.add("invalid");
    });
    var first = document.getElementById(bad[0][0]);
    if (first) (first.type === "file" || first.type === "checkbox" ? first.parentNode : first).scrollIntoView({ block: "center", behavior: "smooth" });
  }
  // 原因輸入框（駁回、退回、取消共用）：常用原因一點就帶入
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
  function bindReasonChips(root) {
    $$(".reason-chip[data-q]", root).forEach(function (b) {
      b.onclick = function () {
        var t = document.getElementById(b.getAttribute("data-for")), q = b.getAttribute("data-q"), cur = t.value.trim();
        if (cur.indexOf(q) === -1) t.value = cur ? cur + "；" + q : q;
        t.classList.remove("invalid"); var e = $('.field-error[data-for="' + t.id + '"]'); if (e) e.textContent = "";
        t.focus();
      };
    });
  }
  function needReason(id) {
    var t = document.getElementById(id), v = t.value.trim();
    if (!v) { t.classList.add("invalid"); $('.field-error[data-for="' + id + '"]').textContent = "請填寫原因。"; t.focus(); return null; }
    return v;
  }

  // ---------- 建案／改版（開發） ----------
  function renderCreate(base) {
    if (me().role !== "dev") { go("#" + homeTab(me())); return; }
    var isRev = !!base;
    if (isRev && base.status !== S_RETURN) { go("#c/" + base.id); return; }
    renderTabs(isRev ? "list" : "new");
    var d = ui.draft = { drawing: null, box: Object.assign({}, isRev ? base.box : (state.lastBox || SAMPLE_BOX)) };
    var lastReturn = isRev ? base.events.filter(function (e) { return e.action === "退回修改"; }).pop() : null;
    var salesOpts = PEOPLE.filter(function (p) { return p.role === "sales"; }).map(function (p) {
      return '<option value="' + p.id + '">' + esc(p.name + "（" + p.dept + "）") + '</option>';
    }).join("");
    var drawingSec = section("01", isRev ? "修改後的圖面" : "圖面",
      '<div class="field"><div class="p-upload"><label class="secondary p-file">選擇 PDF 或圖片<input type="file" id="f-file" accept="application/pdf,image/*"></label>' +
      (isRev ? "" : '<button type="button" class="secondary" id="f-sample">使用示範圖面</button>') + '</div>' +
      '<p class="hint-text p-hint" id="f-filemsg">一個開發案一張圖，PDF 只取第 1 頁。</p><p class="field-error" data-for="f-file"></p></div>');
    var placeSec = '<div id="f-place" hidden>' + section("02", "簽名位置",
      '<div class="field"><p class="hint-text p-hint">把藍框拖到圖上「業務｜設計｜主管」章的位置，拖右下角的圓點調整大小。三個人的簽名會蓋進這三格。</p>' +
      '<div class="p-place"><img id="f-img" alt="圖面預覽"><div class="p-box" id="f-box">' +
      '<div class="p-box-head"><span>業務</span><span>設計</span><span>主管</span></div><div class="p-box-cells"><span></span><span></span><span></span></div>' +
      '<div class="p-box-handle" aria-hidden="true"></div></div></div></div>' +
      '<div class="field"><div class="choices"><label class="chip"><input type="checkbox" id="f-grid"><span>圖面上沒有章，幫我畫出簽名框</span></label></div></div>') + '</div>';
    var dataSec = isRev
      ? section("03", "修改說明", field("f-revnote", "修改了什麼", '<textarea id="f-revnote" rows="3" maxlength="500" placeholder="例如：插銷孔位置下移 10mm"></textarea>', { req: true, hint: "會寫進簽核紀錄，業務重新確認時看得到。" }) +
          field("f-dno", "圖號", input("f-dno", base.dev.drawingNo)))
      : section("03", "案件資料",
          field("f-sales", "業務", '<select id="f-sales"><option value="">請選擇</option>' + salesOpts + '</select>', { req: true, hint: "誰提出這個開發。系統會用 LINE 通知他確認。" }) +
          field("f-name", "樣品名稱", input("f-name", "", "text", ' maxlength="100" placeholder="例如：(輕)輔助桿 φ48.6×2.5×0.25m"'), { req: true }) +
          field("f-func", "產品功能描述", '<textarea id="f-func" rows="3" maxlength="1000" placeholder="業務口頭說的需求，先幫他寫下來"></textarea>', { hint: "業務簽名時可以補充。" })) +
        section("04", "開發欄",
          field("f-dno", "圖號", input("f-dno", "")) +
          field("f-init", "初估（原始）圖面", input("f-init", "", "text", ' placeholder="例如：版次 1 初估圖"')) +
          field("f-quote", "報價完成時間", input("f-quote", "", "date")) +
          field("f-notes", "開發備註", '<textarea id="f-notes" rows="2" maxlength="500" placeholder="會寫進紀錄表的「開發課進度紀錄」"></textarea>'), "選填");

    app.innerHTML = (isRev ? '<a class="p-back" href="#c/' + base.id + '">返回</a>' : "") +
      head(isRev ? base.no + "・改版" : "開發建案", isRev ? "上傳修改後的圖面" : "建立開發案",
        isRev ? "改成版次 " + (base.rev + 1) + "。舊版的簽名會作廢，業務與主管要重新簽名；業務填過的資料會保留。"
          : "圖面內部審核 OK 後建案。系統會用 LINE 通知業務確認並簽名，進度可在「開發案」查看。") +
      (lastReturn ? '<div class="external p-return-note">' + esc(pName(lastReturn.by)) + ' 退回：' + esc(lastReturn.note) + '</div>' : "") +
      '<form class="card p-form" novalidate>' + drawingSec + placeSec + dataSec +
      '<div class="form-actions"><button type="button" class="primary" id="f-go">設計簽名並送給業務</button></div></form>';

    var img = $("#f-img"), boxEl = $("#f-box"), place = $("#f-place");
    $("#f-grid").checked = !!d.box.grid;
    $("#f-grid").onchange = function () { d.box.grid = this.checked; };
    function showBox() {
      boxEl.style.left = d.box.x * 100 + "%"; boxEl.style.top = d.box.y * 100 + "%";
      boxEl.style.width = d.box.w * 100 + "%"; boxEl.style.height = d.box.h * 100 + "%";
    }
    function setDrawing(dr) {
      d.drawing = dr; img.src = dr.dataUrl; place.hidden = false; showBox();
      $(".p-file").classList.remove("invalid"); $('.field-error[data-for="f-file"]').textContent = "";
      $("#f-filemsg").textContent = "已載入：" + dr.fileName + "　圖面指紋 " + String(dr.hash).slice(0, 12) + "…";
      var nm = $("#f-name");
      if (nm && !nm.value) { nm.value = dr.fileName.replace(/\.[^.]+$/, "").replace(/^示範圖面/, ""); nm.dispatchEvent(new Event("input", { bubbles: true })); }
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
      if (!d.drawing) bad.push(["f-file", "請先選擇圖面。"]);
      if (isRev) { if (!$("#f-revnote").value.trim()) bad.push(["f-revnote", "請填寫修改說明。"]); }
      else {
        if (!$("#f-sales").value) bad.push(["f-sales", "請選擇業務。"]);
        if (!$("#f-name").value.trim()) bad.push(["f-name", "請填寫樣品名稱。"]);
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
          ui.flash = { type: "success", text: c.no + " 已送出，已用 LINE 通知業務 " + (person(c.salesId) || {}).name + "（示範）。" };
          ui.tab = "drawing"; ui.from = "list";
          go("#c/" + c.id);
        });
      });
    };
  }

  // ---------- 案件明細 ----------
  function renderDetail(c) {
    if (!c) { go("#" + homeTab(me())); return; }
    renderTabs(ui.from || homeTab(me()));
    var u = me();
    var face = ui.face && ui.face.caseId === c.id && c.status === S_SUP ? ui.face : null;
    var hash = c.revisions[c.revisions.length - 1].hash;
    var locked = needAck(c), act = "";
    if (locked) act = ui.cancelOpen === c.id ? '<section class="card p-act">' + cancelBox("x", false) + '</section>' : "";
    else if (face) act = supPanel(c, person(face.supId), true);
    else if (u.role === "sales" && c.salesId === u.id && c.status === S_SALES && c.sign.sales) act = '<section class="card p-act">' +
      '<h3 class="p-act-title">你已簽名，還差主管</h3><p class="hint-text">請主管當面在你的手機上簽，或用 LINE 傳給主管。</p>' +
      '<div class="p-act-buttons"><button type="button" class="primary" id="s-next">請主管簽名</button></div></section>';
    else if (u.role === "sales" && c.salesId === u.id && c.status === S_SALES) act = salesPanel(c);
    else if (u.role === "sup" && c.status === S_SUP && c.supId === u.id) act = supPanel(c, u, false);
    else if (u.role === "chair" && c.status === S_CHAIR) act = chairPanel(c);
    else act = statusPanel(c);

    app.innerHTML =
      '<a class="p-back" href="#' + (ui.from || homeTab(u)) + '">返回</a>' +
      '<div class="page-head"><span class="eyebrow mono">' + esc(c.no) + '</span><h2 class="p-title">' + esc(c.form.sampleName) + '</h2>' +
      '<div class="p-meta"><span class="badge status ' + BADGE[c.status] + '">' + esc(shownStatus(c)) + '</span>' +
      '<span>業務 ' + esc(pName(c.salesId)) + '</span><span>版次 ' + c.rev + '</span>' +
      '<span class="mono" title="圖面指紋 SHA-256">指紋 ' + esc(String(hash).slice(0, 8)) + '</span></div></div>' +
      '<div class="card p-progress-card">' + progressSteps(c) + urgencyHtml(c) + '</div>' +
      flashBox() +
      '<div class="subtabs p-subtabs" role="tablist" aria-label="內容">' +
      [["drawing", "圖面"], ["form", "紀錄表"], ["log", "簽核紀錄"]].map(function (t) {
        return '<button type="button" role="tab" aria-selected="' + (ui.tab === t[0]) + '" data-tab="' + t[0] + '">' + t[1] + '</button>';
      }).join("") + '</div>' +
      '<div id="view" class="p-view"><div class="message info loading">產生預覽中…</div></div>' + act;

    showFlash();
    $$("[data-tab]").forEach(function (b) { b.onclick = function () { ui.tab = b.getAttribute("data-tab"); renderDetail(c); }; });
    if (locked) {
      $("#view").innerHTML = '<div class="p-locked"><span class="p-locked-icon" aria-hidden="true"></span>' +
        '<p>這是機密圖面，同意管制規範後才會顯示。</p><button type="button" class="secondary small" id="ack-again">閱讀管制通知</button></div>';
      $("#ack-again").onclick = function () { ui.cancelOpen = null; openAck(c); };
      bindPanels(c, null);
      if (ui.cancelOpen !== c.id) openAck(c);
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
      '<a class="ack-back" href="#' + (ui.from || "todo") + '">返回清單</a></div>';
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
      if (cc.checked) { close(); ui.cancelOpen = c.id; renderDetail(c); var t = $("#x"); if (t) { t.scrollIntoView({ block: "center" }); t.focus(); } return; }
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

  // 簽核紀錄：和申請單的時間軸同一種
  function logHtml(c) {
    var ev = c.events.filter(function (e) { return isDev() || e.action !== "開發取消"; }).slice().reverse();
    var rows = ev.map(function (e) {
      var bad = /退回|否決|取消/.test(e.action);
      return '<li><span class="t-time">' + esc(fmtFull(e.at)) + '・版次 ' + e.rev + '</span>' +
        '<span class="t-what">' + esc(e.action) + '・' + esc(pName(e.by)) + '</span>' +
        (e.note ? '<span class="t-note' + (bad ? " reject" : "") + '">' + esc(e.note) + '</span>' : "") + '</li>';
    }).join("");
    var revs = c.revisions.slice().reverse().map(function (r) {
      return '<dt>版次 ' + r.rev + '</dt><dd>' + esc(fmtFull(r.at)) + '・' + esc(r.note || "") + '<br><span class="p-hash mono">' + esc(r.fileName) + '<br>SHA-256 ' + esc(r.hash) + '</span></dd>';
    }).join("");
    var voided = c.voided.length ? '<h3 class="p-block-title">已作廢的簽名</h3><ul class="timeline">' + c.voided.map(function (v) {
      return '<li class="p-void"><span class="t-time">' + esc(fmtFull(v.at)) + '</span><span class="t-what">版次 ' + v.rev + '　' + (v.key === "chair" ? "最高主管" : CELL_LABEL[v.key]) + '・' + esc(pName(v.by)) + '</span><span class="t-note">改版後失效</span></li>';
    }).join("") + '</ul>' : "";
    return '<div class="card p-log-card"><h3 class="p-block-title">操作紀錄</h3><ul class="timeline p-log">' + rows + '</ul>' +
      '<h3 class="p-block-title">圖面版本</h3><dl class="detail">' + revs + '</dl>' + voided +
      '<p class="muted">紀錄只能新增，不能修改或刪除（正式版由資料庫保證）。</p></div>';
  }

  function cancelBox(id, hidden) {
    return reasonBox(id, "取消原因（必填，下一步要手寫簽名）", ["客戶不需要了", "客戶改用現有產品", "價格不符", "交期來不及"],
      "例如：客戶改用現有的 0.5m 款", "取消此開發並簽名", hidden);
  }

  // 業務：確認圖面、填資料欄、簽名
  function salesPanel(c) {
    var f = c.form, prev = {}, chips = [];
    state.cases.forEach(function (o) {
      if (o.id !== c.id && o.salesId === c.salesId && o.form.customer && !prev[o.form.customer]) { prev[o.form.customer] = 1; chips.push(o.form.customer); }
    });
    return '<section class="card p-act p-form" id="act">' +
      section("01", "資料欄",
        '<p class="hint-text p-section-hint">先點上面的圖放大看尺寸。有問題按下方「需要修改」退回給開發。</p>' +
        (chips.length ? '<div class="field"><label>帶入以前的客戶</label><div class="reason-chips">' +
          chips.map(function (n) { return '<button type="button" class="reason-chip p-fill-chip" data-cust="' + esc(n) + '">' + esc(n) + '</button>'; }).join("") + '</div></div>' : "") +
        field("s-customer", "客戶名稱", input("s-customer", f.customer, "text", ' maxlength="100"'), { req: true }) +
        '<div class="p-grid2">' + field("s-contact", "連絡人", input("s-contact", f.contact)) + field("s-phone", "電話", input("s-phone", f.phone, "tel")) + '</div>' +
        '<div class="p-grid2">' + field("s-mobile", "手機", input("s-mobile", f.mobile, "tel")) + field("s-fax", "傳真", input("s-fax", f.fax, "tel")) + '</div>' +
        field("s-project", "工程名稱", input("s-project", f.project)) +
        '<div class="p-grid2">' + field("s-site", "工程地點", input("s-site", f.site)) + field("s-qty", "預計數量", input("s-qty", f.qty, "text", ' placeholder="例如：200 支"')) + '</div>' +
        '<div class="field"><div class="choices"><label class="chip"><input type="checkbox" id="s-sample"' + (f.sample ? " checked" : "") + '><span>樣品</span></label></div></div>' +
        field("s-name", "樣品名稱", input("s-name", f.sampleName, "text", ' maxlength="100"'), { req: true }) +
        field("s-func", "產品功能描述", '<textarea id="s-func" rows="4" maxlength="1000">' + esc(f.func) + '</textarea>', { req: true, hint: "開發已先寫好，可以補充。" }) +
        field("s-use", "預計使用（出貨）時間", input("s-use", f.useDate, "date"), { req: true }) +
        field("s-quote", "預計報價時間", input("s-quote", f.quoteDate, "date"))) +
      section("02", "確認並簽名",
        '<div class="field"><label class="p-confirm"><input type="checkbox" id="s-ok"><span>我已確認本圖面（版次 ' + c.rev + '）的尺寸與規格，同意依此圖製作。</span></label>' +
        '<p class="field-error" data-for="s-ok"></p></div>' +
        '<div class="review-actions"><button type="button" class="danger" id="s-return">需要修改</button>' +
        '<button type="button" class="primary" id="s-sign">簽名確認</button></div>' +
        reasonBox("r", "需要修改的地方（必填，會通知開發）", ["尺寸需要調整", "孔位需要調整", "材質需要確認", "請再跟我討論"],
          "例如：插銷孔要往下移 10mm", "確認退回", true) +
        '<button type="button" class="p-text-btn p-danger-text" id="s-cancel">取消此開發</button>' + cancelBox("x", true)) +
      '</section>';
  }

  function supPanel(c, sup, face) {
    var f = c.form;
    var rows = [["客戶", f.customer], ["工程", [f.project, f.site].filter(Boolean).join("・")], ["數量", f.qty + (f.sample ? "（樣品）" : "")],
      ["預計使用", slashDay(f.useDate)], ["產品功能", f.func], ["業務簽名", pName(c.salesId) + "・" + fmtFull(c.sign.sales.at)]]
      .filter(function (r) { return r[1]; });
    return '<section class="card p-act p-form" id="act">' +
      (face ? '<div class="message info p-face"><span class="message-text">當面簽：請把手機交給 <b>' + esc(pName(sup.id)) + '</b></span></div>' : "") +
      section("01", "業務填寫的資料", '<dl class="detail">' + rows.map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>'; }).join("") + '</dl>') +
      section("02", "評估欄",
        '<fieldset class="field"><legend>開發與否 <span class="req" aria-hidden="true">*</span></legend><div class="choices" id="m-dec">' +
        '<label class="chip p-radio"><input type="radio" name="m-dec" value="同意開發"><span>同意開發</span></label>' +
        '<label class="chip p-radio"><input type="radio" name="m-dec" value="否決"><span>否決</span></label></div>' +
        '<p class="field-error" data-for="m-dec"></p></fieldset>' +
        '<div id="m-reason-wrap" hidden>' + field("m-reason", "否決原因", '<textarea id="m-reason" rows="2" maxlength="500"></textarea>', { req: true, hint: "會通知開發與業務。" }) + '</div>' +
        '<div class="field" id="m-chair-wrap"><div class="choices"><label class="chip"><input type="checkbox" id="m-chair"><span>需最高主管批示</span></label></div>' +
        '<p class="hint-text p-hint">偶爾需要時才勾，勾了會再送最高主管簽。</p></div>') +
      section("03", "確認並簽名",
        '<div class="field"><label class="p-confirm"><input type="checkbox" id="m-ok"><span>我已確認本圖面（版次 ' + c.rev + '）與紀錄表內容。</span></label>' +
        '<p class="field-error" data-for="m-ok"></p></div>' +
        '<div class="review-actions"><button type="button" class="danger" id="m-return">退回修改</button>' +
        '<button type="button" class="primary" id="m-sign">簽名送出</button></div>' +
        reasonBox("r", "需要修改的地方（必填，會通知開發與業務）", ["尺寸需要調整", "請先和業務確認需求", "材質需要確認"],
          "例如：長度改 0.3m 再送來", "確認退回", true) +
        (face ? '<button type="button" class="p-text-btn" id="m-noface">主管不在旁邊，改傳 LINE</button>' : "")) +
      '</section>';
  }

  function chairPanel(c) {
    return '<section class="card p-act p-form" id="act">' +
      section("01", "最高主管批示",
        '<p class="hint-text p-section-hint">' + esc(pName(c.sign.sup.by)) + ' 已同意開發，並請最高主管批示。</p>' +
        field("c-note", "批示", '<textarea id="c-note" rows="3" maxlength="500" placeholder="可不填"></textarea>') +
        '<div class="p-act-buttons"><button type="button" class="primary" id="c-sign">簽名批示</button></div>') + '</section>';
  }

  function statusPanel(c) {
    var u = me(), body = "";
    if (c.status === S_DEVCANCEL && !isDev()) {
      return '<section class="card p-act"><h3 class="p-act-title">本案已結案</h3><p class="hint-text">有問題請洽開發部。</p></section>';
    }
    var reason = function (who, text) { return '<p class="external p-reason">' + esc(pName(who)) + '：' + esc(text) + '</p>'; };
    var pdfBtns = function (shareLabel) {
      return '<div class="review-actions"><button type="button" class="secondary" id="d-share">' + shareLabel + '</button>' +
        '<button type="button" class="primary" id="d-pdf">下載 PDF</button></div>';
    };
    if (c.status === S_DEVCANCEL) {
      body = '<h3 class="p-act-title">開發取消此開發案</h3>' + reason(c.sign.devCancel.by, c.sign.devCancel.reason) +
        '<p class="hint-text">' + esc(fmtFull(c.sign.devCancel.at)) + ' 手寫簽名取消。業務與主管那邊只顯示「已結案」，看不到取消原因與這份 PDF。</p>' +
        '<div class="p-act-buttons"><button type="button" class="primary" id="d-pdf">下載 PDF</button></div>';
    } else if (c.status === S_CANCEL) {
      body = '<h3 class="p-act-title">業務取消此開發</h3>' + reason(c.sign.cancel.by, c.sign.cancel.reason) +
        '<p class="hint-text">' + esc(fmtFull(c.sign.cancel.at)) + ' 手寫簽名取消。PDF 會蓋「業務取消此開發」章，留存備查。</p>' + pdfBtns("分享");
    } else if (c.status === S_DONE) {
      body = '<h3 class="p-act-title">已簽認，可交工固製作</h3><p class="hint-text">已簽認 PDF 共 3 頁：紀錄表、圖面（含簽名）、簽核紀錄。</p>' + pdfBtns("分享（傳給工固）");
    } else if (c.status === S_VETO) {
      body = '<h3 class="p-act-title">主管否決，本案不開發</h3>' + reason(c.sign.sup.by, c.sign.sup.reason) + pdfBtns("分享");
    } else if (c.status === S_RETURN) {
      var r = c.events.filter(function (e) { return e.action === "退回修改"; }).pop();
      body = '<h3 class="p-act-title">退回修改</h3>' + reason(r.by, r.note) +
        (u.role === "dev" ? '<div class="p-act-buttons"><button type="button" class="primary" id="d-rev">上傳修改後的圖面</button></div>'
          : '<p class="hint-text">等開發改圖後會再用 LINE 通知你。</p>') +
        (u.role === "sales" && c.salesId === u.id ? '<button type="button" class="p-text-btn p-danger-text" id="s-cancel">取消此開發</button>' + cancelBox("x", true) : "");
    } else {
      var waitWho = c.status === S_SALES ? pName(c.salesId) : c.status === S_SUP ? pName(c.supId) : "最高主管";
      body = '<h3 class="p-act-title">等 ' + esc(waitWho) + (c.status === S_SALES ? " 確認" : c.status === S_SUP ? " 簽核" : " 批示") + '</h3>' +
        '<p class="hint-text">超過 2 天會自動再用 LINE 提醒（正式版）。</p>' +
        (u.role === "dev" ? '<div class="p-act-buttons"><button type="button" class="secondary" id="d-remind">現在提醒一次</button></div>' : "") +
        '<p class="hint-text p-demo">示範：可在最上方切換成「' + esc(waitWho) + '」看對方的畫面。</p>';
    }
    if (isDev() && isOpen(c)) {
      body += '<div class="p-devonly"><button type="button" class="p-text-btn p-danger-text" id="d-cancel">取消此開發案</button>' +
        '<p class="hint-text">只有開發部看得到這個選項。取消後業務那邊只顯示「已結案」，不會收到通知。</p>' +
        reasonBox("dx", "取消原因（必填，下一步要手寫簽名）", ["業務口頭表示不做了", "客戶不需要了", "重複建案", "併入其他開發案"],
          "例如：業務 4/1 電話告知客戶不做了", "取消此開發案並簽名", true) + '</div>';
    }
    return '<section class="card p-act">' + body + '</section>';
  }

  function toggleBox(id, btnId) {
    var b = $("#" + id + "-box"); if (!b) return;
    b.hidden = !b.hidden;
    if (!b.hidden) { var t = $("#" + id); t.focus(); t.scrollIntoView({ block: "center", behavior: "smooth" }); }
  }

  function bindPanels(c, face) {
    bindReasonChips(app);
    var back = function () { go("#" + (ui.from || homeTab(me()))); };
    // 業務取消（資料欄、退回修改中、機密聲明選取消後）
    var sc = $("#s-cancel"); if (sc) sc.onclick = function () { toggleBox("x"); };
    var xg = $("#x-go");
    if (xg) xg.onclick = function () {
      var note = needReason("x"); if (!note) return;
      signPad("取消此開發：" + me().name, "簽名確認取消 " + c.no + "（" + c.form.sampleName + "）").then(function (sig) {
        if (!sig) return;
        var now = Date.now();
        c.sign.cancel = { img: sig, by: state.me, at: now, reason: note, method: "本人手機", statement: "本人確認取消此開發。" };
        c.status = S_CANCEL; c.closedAt = now; ui.face = null; ui.cancelOpen = null;
        addEvent(c, "業務取消", note);
        save().then(function () { ui.flash = { type: "success", text: c.no + " 已取消，已用 LINE 通知開發 王小明（示範）。" }; ui.tab = "log"; renderDetail(c); });
      });
    };
    // 開發取消（只有開發看得到）
    var dc = $("#d-cancel"); if (dc) dc.onclick = function () { toggleBox("dx"); };
    var dxg = $("#dx-go");
    if (dxg) dxg.onclick = function () {
      var note = needReason("dx"); if (!note) return;
      signPad("開發取消：" + me().name, "簽名確認取消 " + c.no + "（" + c.form.sampleName + "）").then(function (sig) {
        if (!sig) return;
        var now = Date.now();
        c.sign.devCancel = { img: sig, by: state.me, at: now, reason: note, method: "本人手機", statement: "開發課確認取消此開發。" };
        c.status = S_DEVCANCEL; c.closedAt = now; ui.face = null;
        addEvent(c, "開發取消", note);
        save().then(function () { ui.flash = { type: "success", text: c.no + " 已取消。業務那邊顯示「已結案」，不會通知業務。" }; ui.tab = "log"; renderDetail(c); });
      });
    };
    // 退回修改（業務、主管）
    var returnBy = face ? face.supId : state.me;
    var rb = $("#s-return") || $("#m-return"); if (rb) rb.onclick = function () { if ($("#s-customer")) readForm(); toggleBox("r"); };
    var rg = $("#r-go");
    if (rg) rg.onclick = function () {
      var note = needReason("r"); if (!note) return;
      if ($("#s-customer")) readForm();
      c.status = S_RETURN; ui.face = null;
      addEvent(c, "退回修改", note, returnBy);
      save().then(function () { ui.flash = { type: "success", text: c.no + " 已退回，已用 LINE 通知開發 王小明（示範）。" }; renderDetail(c); });
    };
    // 業務
    function readForm() {
      var f = c.form;
      f.customer = $("#s-customer").value.trim(); f.contact = $("#s-contact").value.trim(); f.phone = $("#s-phone").value.trim();
      f.mobile = $("#s-mobile").value.trim(); f.fax = $("#s-fax").value.trim(); f.project = $("#s-project").value.trim();
      f.site = $("#s-site").value.trim(); f.qty = $("#s-qty").value.trim(); f.sample = $("#s-sample").checked;
      f.sampleName = $("#s-name").value.trim(); f.func = $("#s-func").value.trim(); f.quoteDate = $("#s-quote").value; f.useDate = $("#s-use").value;
    }
    $$("[data-cust]").forEach(function (b) {
      b.onclick = function () {
        var n = b.getAttribute("data-cust"), src = null;
        state.cases.forEach(function (o) { if (o.form.customer === n && o.salesId === c.salesId) src = o.form; });
        if (!src) return;
        [["s-customer", "customer"], ["s-contact", "contact"], ["s-phone", "phone"], ["s-mobile", "mobile"], ["s-fax", "fax"]].forEach(function (p) { $("#" + p[0]).value = src[p[1]] || ""; });
        $("#s-customer").dispatchEvent(new Event("input", { bubbles: true }));
      };
    });
    var sSign = $("#s-sign");
    if (sSign) sSign.onclick = function () {
      clearErrors(); readForm();
      var f = c.form, bad = [];
      if (!f.customer) bad.push(["s-customer", "請填寫客戶名稱。"]);
      if (!f.sampleName) bad.push(["s-name", "請填寫樣品名稱。"]);
      if (!f.func) bad.push(["s-func", "請填寫產品功能描述。"]);
      if (!f.useDate) bad.push(["s-use", "請選擇預計使用（出貨）時間。"]);
      if (!$("#s-ok").checked) bad.push(["s-ok", "請勾選確認圖面。"]);
      if (bad.length) { showErrors(bad); return; }
      signPad("業務簽名：" + me().name, "會蓋在圖面「業務」格與紀錄表「業務確認」").then(function (sig) {
        if (!sig) return;
        c.sign.sales = { img: sig, by: state.me, at: Date.now(), method: "本人手機", statement: "我已確認本圖面（版次 " + c.rev + "）的尺寸與規格，同意依此圖製作。" };
        addEvent(c, "業務簽名", "填寫資料欄並簽名");
        save().then(function () { askSupervisor(c); });
      });
    };
    var sNext = $("#s-next"); if (sNext) sNext.onclick = function () { askSupervisor(c); };
    // 主管
    var mSign = $("#m-sign");
    if (mSign) {
      var supId = face ? face.supId : state.me;
      $$('input[name="m-dec"]').forEach(function (r) {
        r.onchange = function () {
          var veto = $('input[name="m-dec"]:checked').value === "否決";
          $("#m-reason-wrap").hidden = !veto; $("#m-chair-wrap").hidden = veto;
          if (veto) $("#m-chair").checked = false;
        };
      });
      var nf = $("#m-noface");
      if (nf) nf.onclick = function () {
        ui.face = null; addEvent(c, "送主管簽核", "改以 LINE 通知 " + pName(c.supId));
        save().then(function () { ui.flash = { type: "success", text: "已用 LINE 通知 " + pName(c.supId) + "（示範）。" }; renderDetail(c); });
      };
      mSign.onclick = function () {
        clearErrors();
        var dec = ($('input[name="m-dec"]:checked') || {}).value, bad = [];
        if (!dec) bad.push(["m-dec", "請選擇同意開發或否決。"]);
        if (dec === "否決" && !$("#m-reason").value.trim()) bad.push(["m-reason", "請填寫否決原因。"]);
        if (!$("#m-ok").checked) bad.push(["m-ok", "請勾選確認。"]);
        if (bad.length) { showErrors(bad); return; }
        var sp = person(supId);
        signPad("主管簽名：" + sp.name, "會蓋在圖面「主管」格與紀錄表「主管簽名」").then(function (sig) {
          if (!sig) return;
          var now = Date.now(), chair = dec === "同意開發" && $("#m-chair").checked, msg;
          c.sign.sup = {
            img: sig, by: supId, at: now, decision: dec, reason: dec === "否決" ? $("#m-reason").value.trim() : "", needChair: chair,
            method: face ? "當面簽（在業務 " + (person(c.salesId) || {}).name + " 的手機）" : "本人手機",
            statement: "我已確認本圖面（版次 " + c.rev + "）與紀錄表內容。"
          };
          ui.face = null;
          addEvent(c, dec === "否決" ? "主管否決" : "主管簽名", (dec === "否決" ? "否決：" + c.sign.sup.reason : "同意開發") + (face ? "（當面簽）" : "") + (chair ? "，需最高主管批示" : ""), supId);
          if (dec === "否決") { c.status = S_VETO; c.closedAt = now; msg = "已否決，已用 LINE 通知開發與業務（示範）。"; }
          else if (chair) { c.status = S_CHAIR; msg = "已簽名，已用 LINE 通知最高主管批示（示範）。"; }
          else { c.status = S_DONE; c.closedAt = now; addEvent(c, "結案", "已簽認，可交工固製作", supId); msg = "已簽認，已用 LINE 通知開發 王小明（示範）。"; }
          save().then(function () { ui.flash = { type: "success", text: c.no + " " + msg }; ui.tab = "drawing"; renderDetail(c); });
        });
      };
    }
    // 最高主管
    var cSign = $("#c-sign");
    if (cSign) cSign.onclick = function () {
      signPad("最高主管簽名", "會寫在紀錄表「最高主管批示」欄").then(function (sig) {
        if (!sig) return;
        var now = Date.now();
        c.sign.chair = { img: sig, by: state.me, at: now, note: $("#c-note").value.trim(), method: "本人手機" };
        c.status = S_DONE; c.closedAt = now;
        addEvent(c, "最高主管批示", c.sign.chair.note || "已批示");
        addEvent(c, "結案", "已簽認，可交工固製作");
        save().then(function () { ui.flash = { type: "success", text: c.no + " 已簽認，已用 LINE 通知開發（示範）。" }; ui.tab = "form"; renderDetail(c); });
      });
    };
    // 下載、分享、改版、提醒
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
        if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: c.no }).catch(function () {});
        else toast("這個瀏覽器不能直接分享檔案，請先下載 PDF 再用 LINE 傳送。", "info");
      });
    };
    var dr = $("#d-rev"); if (dr) dr.onclick = function () { go("#c/" + c.id + "/rev"); };
    var dm = $("#d-remind");
    if (dm) dm.onclick = function () {
      addEvent(c, "提醒", "開發手動提醒"); save();
      var who = c.status === S_SALES ? person(c.salesId).name : c.status === S_SUP ? person(c.supId).name : "最高主管";
      toast("已用 LINE 再提醒 " + who + " 一次（示範）。");
    };
  }

  function askSupervisor(c) {
    var sp = person(c.salesId);
    var opts = PEOPLE.filter(function (p) { return p.role === "sup"; }).map(function (p) {
      return '<option value="' + p.id + '"' + (p.id === sp.sup ? " selected" : "") + '>' + esc(p.name + "（" + p.title + "）") + '</option>';
    }).join("");
    var pick = function (root) { return $("#q-sup", root).value; };
    sheet("已簽名，接下來請主管簽",
      '<p class="sheet-body">主管在旁邊就直接在你的手機上簽；不在的話用 LINE 傳給他。</p>' +
      '<label for="q-sup" class="p-sheet-label">主管</label><select id="q-sup">' + opts + '</select>',
      [{
        label: "傳 LINE 給主管", onClick: function (root) {
          c.supId = pick(root); c.status = S_SUP; addEvent(c, "送主管簽核", "以 LINE 通知 " + pName(c.supId));
          save().then(function () { ui.flash = { type: "success", text: c.no + " 已簽名，已用 LINE 通知 " + pName(c.supId) + "（示範）。" }; renderDetail(c); });
        }
      }, {
        label: "主管在旁邊，當面簽", cls: "primary", onClick: function (root) {
          c.supId = pick(root); c.status = S_SUP; addEvent(c, "送主管簽核", "當面簽：" + pName(c.supId));
          ui.face = { caseId: c.id, supId: c.supId };
          save().then(function () { renderDetail(c); var a = $("#act"); if (a) a.scrollIntoView({ behavior: "smooth" }); });
        }
      }]);
  }

  // ---------- 示範身分切換 ----------
  function fillWho() {
    var sel = $("#who");
    sel.innerHTML = PEOPLE.map(function (p) {
      var label = ROLE_NAME[p.role] + "｜" + p.name + (p.dept ? "（" + p.dept + "）" : p.title && p.role !== "dev" && p.role !== "chair" ? "（" + p.title + "）" : "");
      var n = countTodo(p);
      return '<option value="' + p.id + '"' + (p.id === state.me ? " selected" : "") + '>' + esc(label + (n ? "・待辦 " + n : "")) + '</option>';
    }).join("");
    sel.onchange = function () { state.me = sel.value; ui.face = null; ui.cancelOpen = null; ui.from = null; save(); go("#" + homeTab(me())); };
  }
  function countTodo(p) {
    return state.cases.filter(function (c) {
      if (p.role === "dev") return c.status === S_RETURN;
      if (p.role === "sales") return c.status === S_SALES && c.salesId === p.id;
      if (p.role === "sup") return c.status === S_SUP && c.supId === p.id;
      return c.status === S_CHAIR;
    }).length;
  }

  // 改了欄位就清掉那一欄的錯誤提示（和申請表單一樣）
  function clearOne(e) {
    var el = e.target; if (!el.id && !el.name) return;
    var id = el.name === "m-dec" ? "m-dec" : el.id;
    var holder = el.closest(".p-confirm, .choices, .p-file") || el;
    holder.classList.remove("invalid"); el.classList.remove("invalid");
    var err = $('.field-error[data-for="' + id + '"]'); if (err) err.textContent = "";
  }
  app.addEventListener("input", clearOne);
  app.addEventListener("change", clearOne);

  // ---------- 啟動 ----------
  $("#reset").onclick = function () {
    sheet("重設示範資料？", '<p class="sheet-body">這支手機上的示範開發案會全部清掉，恢復成一開始的兩筆。</p>', [
      { label: "取消" },
      { label: "重設", cls: "danger-solid", onClick: function () { seed().then(function () { fillWho(); ui.from = null; ui.flash = { type: "success", text: "已重設示範資料。" }; go("#" + homeTab(me())); }); } }
    ]);
  };
  window.addEventListener("hashchange", function () { fillWho(); render(); });
  dbGet("state").then(function (s) {
    if (s && s.cases) { state = s; return; }
    return seed();
  }).catch(function () { return seed(); }).then(function () { fillWho(); render(); });
})();
