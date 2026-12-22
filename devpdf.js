// 新產品開發：把圖面、紀錄表、簽核紀錄畫成圖，再組成 PDF（全部在瀏覽器裡做，不需要外部套件）
// - 圖面：PDF 用 pdf.js 畫第 1 頁（vendor/ 內附，第一次用到才載入）；圖片直接畫
// - 簽名蓋進圖面上的「業務｜設計｜主管」章格；加上公司 LOGO 浮水印
// - 紀錄表照紙本「產品修改、樣品開發紀錄表」版面
// - 簽核紀錄列出每一版圖面與簽名的 SHA-256，可以和資料庫對照
(function () {
  "use strict";
  var SANS = '"PingFang TC","Noto Sans TC","Microsoft JhengHei","WenQuanYi Zen Hei",sans-serif';
  var SERIF = '"PMingLiU","MingLiU","Songti TC","Noto Serif TC","WenQuanYi Zen Hei",serif';
  var INK = "#14254a";
  var HEAD_RATIO = 0.32;            // 章格上方「業務｜設計｜主管」字的高度比例
  var CELLS = ["sales", "design", "supervisor"];
  var CELL_LABEL = { sales: "業務", design: "設計", supervisor: "主管" };
  // 資料庫內部仍是「董事長」字樣（狀態代碼、既有紀錄），印到 PDF 前換成「最高主管」
  function RL(v) { return typeof v === "string" ? v.replace(/董事長/g, "最高主管") : v; }
  var PDFJS = "vendor/pdfjs-3.11.174/";
  var MAXPX = 2400;

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  // 一律用台灣時間顯示
  function tw(t) { var d = new Date(new Date(t).getTime() + 8 * 3600000); return d; }
  function fmtDay(t) { if (!t) return ""; var d = tw(t); return d.getUTCFullYear() + "/" + pad(d.getUTCMonth() + 1) + "/" + pad(d.getUTCDate()); }
  function fmtFull(t) {
    if (!t) return ""; var d = tw(t);
    return fmtDay(t) + " " + pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()) + ":" + pad(d.getUTCSeconds());
  }
  function slashDay(s) { return s ? String(s).slice(0, 10).replace(/-/g, "/") : ""; }
  function mkCanvas(w, h) { var c = document.createElement("canvas"); c.width = w; c.height = h; return c; }

  // ---------- 雜湊 ----------
  function sha256(buf) {
    if (!(window.crypto && crypto.subtle)) return Promise.reject(new Error("這個瀏覽器不支援檔案指紋，請改用最新版瀏覽器"));
    return crypto.subtle.digest("SHA-256", buf).then(function (h) {
      return Array.prototype.map.call(new Uint8Array(h), function (x) { return (x < 16 ? "0" : "") + x.toString(16); }).join("");
    });
  }

  // ---------- 載入 pdf.js（第一次用到才載入） ----------
  var pdfjsPromise = null;
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (pdfjsPromise) return pdfjsPromise;
    pdfjsPromise = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = PDFJS + "pdf.min.js";
      s.onload = function () {
        if (!window.pdfjsLib) { reject(new Error("PDF 元件載入失敗")); return; }
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.js";
        resolve(window.pdfjsLib);
      };
      s.onerror = function () { pdfjsPromise = null; reject(new Error("PDF 元件載入失敗，請確認網路後再試")); };
      document.head.appendChild(s);
    });
    return pdfjsPromise;
  }

  function isPdf(blob, name) { return (blob && blob.type === "application/pdf") || /\.pdf$/i.test(name || ""); }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var im = new Image(); im.onload = function () { resolve(im); }; im.onerror = function () { reject(new Error("圖片讀取失敗")); }; im.src = src;
    });
  }

  // 圖面檔（PDF 第 1 頁或圖片）→ 畫布（長邊最多 2400px）
  function renderFile(blob, name) { return readDrawing(blob, name).then(function (r) { return r.canvas; }); }

  // 圖面檔 → { canvas, title }。title：從 PDF 圖框「圖名／品名」欄讀到的名稱（讀不到是空字串）
  function readDrawing(blob, name) {
    if (isPdf(blob, name)) {
      return Promise.all([loadPdfJs(), blob.arrayBuffer()]).then(function (r) {
        return r[0].getDocument({ data: new Uint8Array(r[1]) }).promise;
      }).then(function (pdf) { return pdf.getPage(1); }).then(function (page) {
        var v = page.getViewport({ scale: 1 });
        var vp = page.getViewport({ scale: MAXPX / Math.max(v.width, v.height) });
        var c = mkCanvas(Math.round(vp.width), Math.round(vp.height)), x = c.getContext("2d");
        x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
        var text = page.getTextContent().then(function (tc) {
          var items = tc.items.map(function (it) {
            var t = it.transform || [1, 0, 0, 1, 0, 0];
            return { str: it.str || "", x: t[4], y: t[5], w: it.width || 0, h: it.height || Math.hypot(t[2], t[3]) || 10 };
          });
          var off = v.viewBox || [0, 0, v.width, v.height];
          return { title: titleFromItems(items), stamp: stampFromItems(items, v.width, v.height, off[0], off[1]) };
        }).catch(function () { return { title: "", stamp: null }; });
        return Promise.all([page.render({ canvasContext: x, viewport: vp }).promise, text]).then(function (r) { return { canvas: c, title: r[1].title, stamp: r[1].stamp }; });
      });
    }
    return renderImage(blob).then(function (c) { return { canvas: c, title: "", stamp: null }; });
  }

  // ---------- 從圖框找章格 ----------
  // 找同一行、由左到右、間距差不多的「業務」「設計」「主管」三個字，推算章格位置（0～1 的比例，左上為原點）。
  // 只處理沒有旋轉的頁面；找不到回傳 null，讓開發自己拖。
  function stampFromItems(items, W, H, ox, oy) {
    ox = ox || 0; oy = oy || 0;
    var found = { sales: [], design: [], supervisor: [] }, RE = { sales: /業\s*務/g, design: /設\s*計/g, supervisor: /主\s*管/g };
    (items || []).forEach(function (it) {
      var str = String(it.str || ""); if (!str.trim()) return;
      Object.keys(RE).forEach(function (k) {
        var re = RE[k], m; re.lastIndex = 0;
        while ((m = re.exec(str))) {
          var per = (it.w || 0) / Math.max(str.length, 1);
          found[k].push({ cx: it.x + per * (m.index + m[0].length / 2), y: it.y, h: Math.max(it.h || 0, 4) });
        }
      });
    });
    var best = null;
    found.sales.forEach(function (a) {
      found.design.forEach(function (b) {
        if (Math.abs(b.y - a.y) > a.h * 0.6 || b.cx <= a.cx) return;
        found.supervisor.forEach(function (c) {
          if (Math.abs(c.y - a.y) > a.h * 0.6 || c.cx <= b.cx) return;
          var s1 = b.cx - a.cx, s2 = c.cx - b.cx;
          if (Math.abs(s1 - s2) > Math.max(s1, s2) * 0.25 || s1 > a.h * 20) return;   // 間距要差不多、不能隔太遠
          var score = Math.abs(s1 - s2) + (c.cx - a.cx) * 0.01;
          if (!best || score < best.score) best = { score: score, a: a, c: c, s: (s1 + s2) / 2 };
        });
      });
    });
    if (!best) return null;
    var cw = best.s, h = best.a.h, x0 = best.a.cx - cw / 2;
    var head = h * 2.2, bh = Math.max(head / HEAD_RATIO, cw * 0.9);
    var top = (H + oy) - (best.a.y + h * 1.6);       // PDF 的 y 往上，換成往下
    var box = { x: (x0 - ox) / W, y: top / H, w: (cw * 3) / W, h: bh / H, grid: false };
    if (box.x < -0.02 || box.y < -0.02 || box.x + box.w > 1.02 || box.y + box.h > 1.02) return null;
    box.x = Math.max(0, box.x); box.y = Math.max(0, box.y);
    box.w = Math.min(box.w, 1 - box.x); box.h = Math.min(box.h, 1 - box.y);
    return box;
  }

  // ---------- 從圖框讀圖名 ----------
  // items：[{str, x, y, w, h}]（PDF 座標，y 往上）。先把同一行的字併起來，再找「圖名」「品名」「名稱」標籤：
  // 標籤後面同一行有字就用；沒有就找標籤正下方（或正上方）最近的一行。
  var TITLE_LABEL = /(圖\s*名|品\s*名|名\s*稱|DRAWING\s*(NAME|TITLE)|TITLE)\s*[:：]?/i;
  var OTHER_LABEL = /^(圖\s*號|品\s*號|比\s*例|日\s*期|設\s*計|審\s*核|核\s*准|繪\s*圖|單\s*位|材\s*質|數\s*量|版\s*次|業\s*務|主\s*管|DWG|SCALE|DATE|NO\.?)\b|^(圖號|品號|比例|日期|設計|審核|核准|繪圖|單位|材質|數量|版次|業務|主管)/i;
  function cleanTitle(s) {
    s = String(s || "").replace(/\s+/g, " ").replace(/^[\s:：\-－]+|[\s:：\-－]+$/g, "");
    return s.length > 100 ? s.slice(0, 100) : s;
  }
  function titleFromItems(items) {
    var pieces = (items || []).filter(function (it) { return it && String(it.str).trim(); });
    if (!pieces.length) return "";
    // 併成一行一行（y 差不到半個字高算同一行）
    pieces.sort(function (a, b) { return b.y - a.y || a.x - b.x; });
    var lines = [];
    pieces.forEach(function (it) {
      var h = Math.max(it.h, 1), ln = null;
      for (var i = lines.length - 1; i >= 0 && i >= lines.length - 6; i--) {
        if (Math.abs(lines[i].y - it.y) < h * 0.5) { ln = lines[i]; break; }
      }
      if (!ln) { ln = { y: it.y, h: h, parts: [] }; lines.push(ln); }
      ln.parts.push(it); ln.h = Math.max(ln.h, h);
    });
    lines.forEach(function (ln) {
      ln.parts.sort(function (a, b) { return a.x - b.x; });
      // 字距太大（超過 2 個字高）就視為分開的格子，用「｜」隔開
      var t = "", prev = null;
      ln.parts.forEach(function (p) {
        if (prev && p.x - (prev.x + prev.w) > ln.h * 2) t += "｜";
        else if (prev && p.x - (prev.x + prev.w) > ln.h * 0.3 && /[A-Za-z0-9]$/.test(t) && /^[A-Za-z0-9]/.test(p.str)) t += " ";
        t += p.str; prev = p;
      });
      ln.text = t; ln.x0 = ln.parts[0].x; ln.x1 = prev.x + prev.w;
    });
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i], m = TITLE_LABEL.exec(ln.text);
      if (!m) continue;
      var after = cleanTitle(ln.text.slice(m.index + m[0].length).split("｜").filter(function (s) { return s.trim(); })[0] || "");
      if (after && !OTHER_LABEL.test(after)) return after;
      // 標籤的大概位置
      var lx = ln.x0 + (ln.x1 - ln.x0) * (m.index / Math.max(ln.text.length, 1));
      var best = null, bestD = Infinity;
      lines.forEach(function (o, j) {
        if (j === i) return;
        var dy = Math.abs(o.y - ln.y);
        if (dy > ln.h * 4 || o.x1 < lx - ln.h * 2 || o.x0 > lx + ln.h * 30) return;
        var cand = cleanTitle(o.text.split("｜")[0]);
        if (!cand || OTHER_LABEL.test(cand) || TITLE_LABEL.test(cand)) return;
        var dist = dy + Math.abs(o.x0 - lx) * 0.2 + (o.y > ln.y ? ln.h : 0);    // 下方優先
        if (dist < bestD) { bestD = dist; best = cand; }
      });
      if (best) return best;
    }
    return "";
  }

  function renderImage(blob) {
    var url = URL.createObjectURL(blob);
    return loadImage(url).then(function (im) {
      URL.revokeObjectURL(url);
      var w = im.naturalWidth, h = im.naturalHeight;
      var s = Math.min(1, MAXPX / Math.max(w, h));
      if (w < 1200) s = 1600 / w;
      var c = mkCanvas(Math.round(w * s), Math.round(h * s)), x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(im, 0, 0, c.width, c.height);
      return c;
    });
  }

  // ---------- 資料整理 ----------
  // 目前版次的品項（每個品項一張圖），依品項順序
  function currentItems(d) {
    var rev = d.case.rev;
    return (d.revisions || []).filter(function (r) { return r.rev === rev; })
      .sort(function (a, b) { return (a.item_no || 1) - (b.item_no || 1); })
      .map(function (r) { return Object.assign({}, r, { item_no: r.item_no || 1, sample_name: r.sample_name || d.case.sample_name, stamp_box: r.stamp_box || d.case.stamp_box }); });
  }
  // 目前版次、沒有失效的簽名：{ design, sales, supervisor, chair, sales_cancel, dev_cancel }
  function currentSigs(d) {
    var out = {};
    (d.signatures || []).forEach(function (s) { if (!s.void && s.rev === d.case.rev) out[s.role] = s; });
    return out;
  }
  function closedStamp(d) {
    var s = currentSigs(d), st = d.case.status;
    if (st === "業務取消" && s.sales_cancel) return { title: "業務取消此開發", at: s.sales_cancel.signed_at };
    if (st === "主管否決" && s.supervisor) return { title: "主管否決", at: s.supervisor.signed_at };
    if (st === "開發取消" && s.dev_cancel) return { title: "開發取消", at: s.dev_cancel.signed_at };
    return null;
  }

  // ---------- 畫圖小工具 ----------
  function drawFit(x, im, bx, by, bw, bh) {
    if (!im) return;
    var s = Math.min(bw / im.width, bh / im.height), w = im.width * s, h = im.height * s;
    x.drawImage(im, bx + (bw - w) / 2, by + (bh - h) / 2, w, h);
  }
  function text(x, s, px, py, o) {
    o = o || {};
    x.font = (o.weight || 400) + " " + (o.size || 22) + "px " + (o.font || SERIF);
    x.fillStyle = o.color || "#111"; x.textAlign = o.align || "left"; x.textBaseline = o.base || "middle";
    s = String(s == null ? "" : s);
    if (o.max && x.measureText(s).width > o.max) {
      var t = s; while (t.length > 1 && x.measureText(t + "…").width > o.max) t = t.slice(0, -1);
      s = t + "…";
    }
    x.fillText(s, px, py);
  }
  function val(x, s, px, py, o) { o = o || {}; o.font = SANS; o.color = INK; o.size = o.size || 21; text(x, s, px, py, o); }
  function wrapText(x, s, px, py, w, lh, maxLines, o) {
    o = o || {}; x.font = (o.size || 21) + "px " + SANS; x.fillStyle = INK; x.textAlign = "left"; x.textBaseline = "top";
    var lines = [];
    String(s || "").split("\n").forEach(function (p) {
      var cur = "";
      for (var i = 0; i < p.length; i++) {
        if (x.measureText(cur + p[i]).width > w) { lines.push(cur); cur = p[i]; } else cur += p[i];
      }
      lines.push(cur);
    });
    lines = lines.slice(0, maxLines);
    lines.forEach(function (l, i) { x.fillText(l, px, py + i * lh); });
    return lines.length;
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
  function drawWatermark(x, W, H, logo) {
    var step = W / 3.6, ls = W / 11;
    x.save();
    x.translate(W / 2, H / 2); x.rotate(-Math.PI / 7);
    var span = Math.hypot(W, H) / 2 + step;
    x.font = "600 " + Math.round(W / 70) + "px " + SANS; x.textAlign = "center"; x.textBaseline = "top";
    for (var yy = -span, row = 0; yy <= span; yy += step * 0.62, row++) {
      for (var xx = -span + (row % 2) * step / 2; xx <= span; xx += step) {
        if (logo) { x.globalAlpha = 0.07; x.drawImage(logo, xx - ls / 2, yy - ls / 2, ls, ls * logo.height / logo.width); }
        x.globalAlpha = 0.16; x.fillStyle = "#1a1f66";
        x.fillText("機密圖面", xx, yy + ls * 0.6);
      }
    }
    x.restore();
  }

  // ---------- 圖面＋章格簽名＋浮水印 ----------
  // drawing：renderFile 畫好的畫布；imgs：簽名 id → 圖片；logo：浮水印 LOGO；item：品項（多個品項時在左上角標示）
  function drawingCanvas(d, drawing, imgs, logo, item) {
    var c = d.case, sig = currentSigs(d), items = currentItems(d);
    item = item || items[0] || {};
    var box = item.stamp_box || c.stamp_box || {};
    var cv = mkCanvas(drawing.width, drawing.height), x = cv.getContext("2d");
    x.drawImage(drawing, 0, 0);
    drawWatermark(x, cv.width, cv.height, logo);
    var bx = box.x * cv.width, by = box.y * cv.height, bw = box.w * cv.width, bh = box.h * cv.height;
    var cw = bw / 3, head = bh * HEAD_RATIO;
    if (box.grid) {
      x.strokeStyle = "#1f3fa8"; x.lineWidth = Math.max(2, bw / 120);
      x.strokeRect(bx, by, bw, bh);
      x.beginPath(); x.moveTo(bx, by + head); x.lineTo(bx + bw, by + head);
      x.moveTo(bx + cw, by); x.lineTo(bx + cw, by + bh); x.moveTo(bx + 2 * cw, by); x.lineTo(bx + 2 * cw, by + bh); x.stroke();
      x.fillStyle = "#1f3fa8"; x.font = "700 " + Math.round(head * 0.55) + "px " + SANS; x.textAlign = "center"; x.textBaseline = "middle";
      CELLS.forEach(function (k, i) { x.fillText(CELL_LABEL[k], bx + cw * i + cw / 2, by + head / 2); });
    }
    CELLS.forEach(function (k, i) {
      var s = sig[k], im = s && imgs[s.id]; if (!im) return;
      var cx = bx + cw * i, cy = by + head, ch = bh - head;
      drawFit(x, im, cx + cw * 0.06, cy + ch * 0.04, cw * 0.88, ch * 0.74);
      x.fillStyle = INK; x.font = Math.max(10, Math.round(ch * 0.13)) + "px " + SANS; x.textAlign = "center"; x.textBaseline = "alphabetic";
      x.fillText(fmtDay(s.signed_at), cx + cw / 2, cy + ch * 0.95);
    });
    drawStamp(x, closedStamp(d), cv.width / 2, cv.height * 0.12, Math.round(cv.width / 26));
    if (items.length > 1) {
      var fs = Math.max(14, Math.round(cv.width / 70)), label = "品項 " + item.item_no + "/" + items.length + "：" + (item.sample_name || "");
      x.font = "600 " + fs + "px " + SANS; x.textAlign = "left"; x.textBaseline = "middle";
      var lw = Math.min(x.measureText(label).width, cv.width * 0.6);
      x.fillStyle = "rgba(255,255,255,0.92)"; x.fillRect(fs * 0.6, fs * 0.6, lw + fs * 1.2, fs * 2);
      x.strokeStyle = INK; x.lineWidth = Math.max(1.5, fs / 12); x.strokeRect(fs * 0.6, fs * 0.6, lw + fs * 1.2, fs * 2);
      text(x, label, fs * 1.2, fs * 1.6, { size: fs, font: SANS, weight: 600, color: INK, max: lw });
    }
    return cv;
  }

  // 圖面完成前的紀錄（還沒有版次）
  function isApplyEvent(a) { return /^(申請|代填申請|部門主管同意|開發主管同意|退回補資料|重新送出|不同意|撤回申請|改派製圖人)$/.test(a); }
  function progressLines(d) {
    var lines = (d.events || []).filter(function (e) { return e.action !== "同意機密聲明"; }).map(function (e) {
      var t = tw(e.at);
      return pad(t.getUTCMonth() + 1) + "/" + pad(t.getUTCDate()) + "　" + e.actor_name + "　" + RL(e.action) + (e.note ? "：" + RL(e.note) : "") + (isApplyEvent(e.action) ? "" : "（版次 " + e.rev + "）");
    });
    if (d.case.dev_note) lines.unshift("開發備註：" + d.case.dev_note.replace(/\n/g, " "));
    return lines;
  }

  // ---------- 產品修改、樣品開發紀錄表 ----------
  function formCanvas(d, imgs) {
    var c = d.case, s = currentSigs(d), im = function (k) { return s[k] && imgs[s[k].id]; };
    var W = 1240, H = 1754, cv = mkCanvas(W, H), x = cv.getContext("2d");
    x.fillStyle = "#fff"; x.fillRect(0, 0, W, H); x.strokeStyle = "#111";
    var L = 60, R = 1180, t = tw(c.created_at);
    text(x, "產品修改、樣品開發紀錄表", W / 2, 84, { size: 34, align: "center" });
    text(x, "申請人:", L, 142, { size: 24 }); hline(x, L + 90, L + 330, 158, 1.2);
    val(x, c.sales_name || "", L + 100, 142, { size: 23 });
    text(x, t.getUTCFullYear() + "  年  " + pad(t.getUTCMonth() + 1) + "  月  " + pad(t.getUTCDate()) + "  日", 610, 142, { size: 22 });
    text(x, "NO", 900, 142, { size: 22 }); hline(x, 940, R, 158, 1.2); val(x, c.case_no, 948, 142, { size: 20 });

    var T0 = 172;
    function header(y1, y2, label, size) { hline(x, L, R, y2); text(x, label, W / 2, (y1 + y2) / 2, { size: size || 21, align: "center" }); }
    header(T0, 212, "資料欄(申請人填寫)");
    hline(x, 520, R, 256); hline(x, L, R, 300);
    [210, 520, 640, 930, 1020].forEach(function (px) { vline(x, px, 212, 300); });
    text(x, "客戶名稱", 135, 256, { size: 23, align: "center" }); val(x, c.customer, 222, 256, { max: 290 });
    text(x, "連絡人", 580, 234, { size: 20, align: "center" }); text(x, "手機", 580, 278, { size: 20, align: "center" });
    val(x, c.contact, 650, 234, { max: 270, size: 19 }); val(x, c.mobile, 650, 278, { max: 270, size: 19 });
    text(x, "電話", 975, 234, { size: 20, align: "center" }); text(x, "傳真", 975, 278, { size: 20, align: "center" });
    val(x, c.phone, 1028, 234, { max: 148, size: 17 }); val(x, c.fax, 1028, 278, { max: 148, size: 17 });
    hline(x, L, R, 370); vline(x, 210, 300, 370);
    text(x, "工程名稱", 135, 335, { size: 23, align: "center" }); val(x, c.project, 222, 335, { max: 950 });
    hline(x, L, R, 440); [210, 640, 800].forEach(function (px) { vline(x, px, 370, 440); });
    text(x, "工程地點", 135, 405, { size: 23, align: "center" }); val(x, c.site, 222, 405, { max: 410 });
    text(x, "預計數量", 720, 405, { size: 23, align: "center" }); val(x, c.qty, 812, 405, { max: 220 });
    checkbox(x, 1050, 405, !!c.is_sample, "樣品");
    hline(x, 210, R, 490); hline(x, L, R, 750); vline(x, 210, 440, 750); vline(x, 330, 440, 490);
    text(x, "產品功能", 135, 570, { size: 23, align: "center" }); text(x, "描述", 135, 620, { size: 23, align: "center" });
    var items = currentItems(d);
    text(x, "樣品名稱:", 270, 465, { size: 20, align: "center" });
    if (items.length > 1) {
      val(x, "共 " + items.length + " 個品項（每個品項一張圖面）", 342, 465, { max: 830 });
      var used = wrapText(x, items.map(function (it, i) { return (i + 1) + ". " + it.sample_name; }).join("　"), 224, 504, 940, 32, 3);
      wrapText(x, c.func, 224, 504 + used * 32 + 6, 940, 32, 7 - used);
    } else {
      val(x, items[0] ? items[0].sample_name : c.sample_name, 342, 465, { max: 830 });
      wrapText(x, c.func, 224, 504, 940, 32, 7);
    }
    hline(x, L, R, 820); [210, 640, 800].forEach(function (px) { vline(x, px, 750, 820); });
    text(x, "預計報價", 135, 772, { size: 20, align: "center" }); text(x, "時間", 135, 800, { size: 20, align: "center" });
    val(x, slashDay(c.quote_date), 222, 785);
    text(x, "預計使用", 720, 772, { size: 20, align: "center" }); text(x, "(出貨)時間", 720, 800, { size: 20, align: "center" });
    val(x, slashDay(c.use_date), 812, 785);
    // 評估欄
    header(820, 860, "評估欄(主管填寫)");
    var sup = s.supervisor;
    vline(x, 150, 860, 1010); vline(x, 300, 860, 1010); hline(x, 300, R, 930);
    [460, 800, 920].forEach(function (px) { vline(x, px, 860, 930); });
    text(x, "開發", 105, 915, { size: 22, align: "center" }); text(x, "與否", 105, 950, { size: 22, align: "center" });
    checkbox(x, 165, 900, sup && sup.decision === "同意開發", "同意開發");
    checkbox(x, 165, 970, sup && sup.decision === "否決", "否決");
    text(x, "主管簽名", 380, 895, { size: 23, align: "center" });
    text(x, "日期", 860, 895, { size: 22, align: "center" });
    if (sup) {
      drawFit(x, im("supervisor"), 470, 864, 320, 62);
      val(x, fmtDay(sup.signed_at), 930, 895, { size: 20 });
      text(x, sup.signer_name + (sup.method === "當面簽" ? "（當面簽）" : "") + (c.need_chair ? "　｜需最高主管批示" : ""), R - 10, 990,
        { size: 16, align: "right", font: SANS, color: "#666" });
    }
    text(x, "否決原因:", 312, 950, { size: 20 });
    if (sup && sup.decision === "否決") wrapText(x, sup.reason, 420, 940, 750, 28, 2);
    // 最高主管批示
    hline(x, L, R, 1010, 3.5); hline(x, L, R, 1112, 3.5); vline(x, 300, 1010, 1112);
    text(x, "最高主管批示", 180, 1061, { size: 27, align: "center", weight: 700 });
    if (s.chair) {
      wrapText(x, s.chair.reason || "", 316, 1024, 560, 28, 3);
      drawFit(x, im("chair"), 900, 1016, 260, 70); val(x, fmtDay(s.chair.signed_at), 1030, 1096, { size: 15, align: "center" });
    }
    // 開發欄
    header(1112, 1182, "開發欄(開發部填寫)", 26);
    vline(x, 110, 1182, 1642);
    "開發部進度紀錄".split("").forEach(function (ch, i) { text(x, ch, 85, 1240 + i * 52, { size: 23, align: "center" }); });
    hline(x, 110, R, 1228); vline(x, 680, 1182, 1228); vline(x, 760, 1182, 1228);
    text(x, "初估(原始)圖面:", 122, 1205, { size: 20 }); val(x, c.init_drawing, 290, 1205, { max: 380, size: 19 });
    text(x, "圖號", 720, 1205, { size: 20, align: "center" }); val(x, c.drawing_no, 772, 1205, { max: 400, size: 19 });
    hline(x, 110, R, 1274);
    text(x, "報價完成時間:", 122, 1251, { size: 20 }); val(x, slashDay(c.quote_done), 270, 1251, { size: 19 });
    var pl = progressLines(d);
    x.setLineDash([3, 4]);
    for (var i = 0; i < 7; i++) hline(x, 110, R, 1274 + 45 * (i + 1), 1);
    x.setLineDash([]);
    pl.slice(-7).forEach(function (l, i) { val(x, l, 122, 1274 + 45 * i + 23, { size: 17, max: 1050 }); });
    hline(x, 110, R, 1592);
    [680, 760, 1000, 1080].forEach(function (px) { vline(x, px, 1592, 1642); });
    text(x, "結案確認圖面時間:", 122, 1617, { size: 20 });
    var lastRev = (d.revisions || [])[d.revisions.length - 1];
    if (c.status === "已簽認" && lastRev) val(x, fmtDay(lastRev.created_at), 310, 1617, { size: 19 });
    text(x, "圖號", 720, 1617, { size: 20, align: "center" }); val(x, c.drawing_no, 772, 1617, { max: 220, size: 19 });
    text(x, "版次", 1040, 1617, { size: 20, align: "center" }); val(x, String(c.rev), 1120, 1617, { size: 20, align: "center" });
    x.lineWidth = 3.5; x.strokeRect(L, T0, R - L, 1642 - T0);
    // 表尾
    var cy = 1700;
    text(x, "結案時間:", L, cy, { size: 22 });
    if (c.closed_at) { var cd = tw(c.closed_at); val(x, cd.getUTCFullYear() + "　年　" + pad(cd.getUTCMonth() + 1) + "　月　" + pad(cd.getUTCDate()) + "　日", 170, cy, { size: 21 }); }
    else text(x, "　　年　　月　　日", 170, cy, { size: 21 });
    text(x, "開發部:", 560, cy, { size: 22 }); drawFit(x, im("design"), 640, cy - 36, 200, 70);
    text(x, "業務確認:", 880, cy, { size: 22 }); drawFit(x, im("sales"), 985, cy - 36, 195, 70);
    // 主管自己提出的開發只簽一次（在「主管簽名」），這一格註明不用簽
    if (!s.sales && (c.origin === "高階主管代填" || (c.origin === "業務申請" && c.sales_id === c.supervisor_id))) text(x, "主管提出，免簽", 990, cy, { size: 19, color: "#444" });
    drawStamp(x, closedStamp(d), 236, 72, 30);
    var cancel = s.sales_cancel || s.dev_cancel;
    if (cancel && (c.status === "業務取消" || c.status === "開發取消")) val(x, "取消原因：" + cancel.reason, L, 1738, { size: 18, max: 1100 });
    return cv;
  }

  // ---------- 簽核紀錄（含 SHA-256） ----------
  var ROLE_LABEL = { design: "設計／開發部", sales: "業務", supervisor: "業務主管", chair: "最高主管",
    sales_cancel: "業務（取消此開發）", dev_cancel: "開發部（取消此開發）" };
  function auditCanvas(d, imgs) {
    var c = d.case;
    var W = 1240, H = 1754, cv = mkCanvas(W, H), x = cv.getContext("2d");
    x.fillStyle = "#fff"; x.fillRect(0, 0, W, H); x.strokeStyle = "#999";
    var L = 70, y = 90, mono = "ui-monospace,Menlo,monospace";
    text(x, "簽核紀錄", L, y, { size: 36, weight: 700, font: SANS });
    text(x, "由圖面資料申請系統產生。紀錄只能新增、不能修改；指紋可和系統紀錄對照。", L, y + 44, { size: 18, font: SANS, color: "#666" });
    y += 100;
    [["單號", c.case_no], ["樣品名稱", c.sample_name], [c.origin === "高階主管代填" ? "提出主管" : "業務", c.sales_name], ["狀態", RL(c.status)], ["確認版次", "版次 " + c.rev],
     ["結案時間", c.closed_at ? fmtFull(c.closed_at) : "—"], ["PDF 產生時間", fmtFull(new Date())]].forEach(function (m) {
      text(x, m[0], L, y, { size: 21, font: SANS, color: "#555" }); text(x, m[1], L + 190, y, { size: 21, font: SANS, max: 900 }); y += 34;
    });
    y += 16; text(x, "圖面版本與指紋（SHA-256）", L, y, { size: 24, weight: 700, font: SANS }); y += 38;
    var multi = currentItems(d).length > 1, skipped = 0;
    (d.revisions || []).forEach(function (r) {
      if (y > H - 520) { skipped++; return; }
      text(x, "版次 " + r.rev + (multi ? "　品項 " + (r.item_no || 1) + "：" + (r.sample_name || "") : "") + "　" + fmtFull(r.created_at) + "　" + r.by_name + "　" + (r.note || ""),
        L, y, { size: 19, font: SANS, max: 1100 }); y += 28;
      text(x, r.file_name + "　" + r.sha256, L + 20, y, { size: 15, font: mono, color: "#444", max: 1080 }); y += 34;
    });
    if (skipped) { text(x, "（另有 " + skipped + " 張舊版圖面，完整清單請看系統的簽核紀錄）", L, y, { size: 16, font: SANS, color: "#666" }); y += 30; }
    var cur = (d.signatures || []).filter(function (s) { return !s.void && s.rev === c.rev; });
    y += 10; text(x, "簽名（版次 " + c.rev + "）", L, y, { size: 24, weight: 700, font: SANS }); y += 28;
    cur.forEach(function (s) {
      if (y > H - 300) return;
      x.strokeRect(L, y, 1100, 128);
      drawFit(x, imgs[s.id], L + 10, y + 10, 230, 98);
      text(x, ROLE_LABEL[s.role] + "　" + s.signer_name + (s.method === "當面簽" ? "（當面簽，在 " + s.operator_name + " 的手機）" : ""), L + 260, y + 24, { size: 20, font: SANS, weight: 600, max: 820 });
      text(x, fmtFull(s.signed_at) + "　" + (s.statement || ""), L + 260, y + 54, { size: 17, font: SANS, color: "#444", max: 820 });
      var extra = s.role === "supervisor" ? (s.decision || "") + (s.reason ? "：" + s.reason : "")
        : s.role === "chair" ? "批示：" + (s.reason || "（無）")
        : /cancel/.test(s.role) ? "取消原因：" + s.reason : "";
      if (extra) text(x, extra, L + 260, y + 82, { size: 17, font: SANS, color: "#444", max: 820 });
      text(x, "簽名指紋 " + s.image_sha256, L + 260, y + 110, { size: 13, font: mono, color: "#777", max: 820 });
      y += 140;
    });
    var voided = (d.signatures || []).filter(function (s) { return s.void; });
    if (voided.length && y < H - 200) {
      y += 4; text(x, "已作廢的簽名（改版後失效）", L, y, { size: 21, weight: 700, font: SANS }); y += 32;
      voided.forEach(function (s) {
        if (y > H - 160) return;
        text(x, "版次 " + s.rev + "　" + ROLE_LABEL[s.role] + "　" + s.signer_name + "　" + fmtFull(s.signed_at), L, y, { size: 17, font: SANS, color: "#666", max: 1100 }); y += 28;
      });
    }
    y += 10; text(x, "操作紀錄", L, y, { size: 24, weight: 700, font: SANS }); y += 34;
    (d.events || []).forEach(function (e) {
      if (y > H - 40) return;
      text(x, fmtFull(e.at) + "　" + e.actor_name + "　" + RL(e.action) + (e.note ? "：" + RL(e.note) : "") + (isApplyEvent(e.action) ? "" : "（版次 " + e.rev + "）"), L, y, { size: 17, font: SANS, max: 1100 });
      y += 28;
    });
    return cv;
  }

  // ---------- 最小 PDF 產生器（每頁一張 JPEG） ----------
  function bytesFromDataUrl(u) {
    var b = atob(u.split(",")[1]), a = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return a;
  }
  function pageFrom(cv, landscapeOk) {
    var jpeg = bytesFromDataUrl(cv.toDataURL("image/jpeg", 0.88));
    var A4w = 595.28, A4h = 841.89, land = landscapeOk && cv.width > cv.height;
    var pw = land ? A4h : A4w, ph = land ? A4w : A4h, s = Math.min(pw / cv.width, ph / cv.height);
    return { jpeg: jpeg, w: cv.width, h: cv.height, wPt: cv.width * s, hPt: cv.height * s };
  }
  function buildPdf(canvases) {
    // 第 1 頁紀錄表、最後一頁簽核紀錄是直的；中間的圖面可以橫放
    var pages = canvases.map(function (cv, i) { return pageFrom(cv, i > 0 && i < canvases.length - 1); });
    var enc = new TextEncoder(), parts = [], offsets = [], len = 0;
    function push(b) { if (typeof b === "string") b = enc.encode(b); parts.push(b); len += b.length; }
    function obj(i, body) { offsets[i] = len; push(i + " 0 obj\n"); body(); push("\nendobj\n"); }
    push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    var n = 2 + pages.length * 3;
    obj(1, function () { push("<< /Type /Catalog /Pages 2 0 R >>"); });
    obj(2, function () { push("<< /Type /Pages /Kids [" + pages.map(function (p, i) { return (3 + i * 3) + " 0 R"; }).join(" ") + "] /Count " + pages.length + " >>"); });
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
    var xref = len, t = "xref\n0 " + (n + 1) + "\n0000000000 65535 f \n";
    for (var i = 1; i <= n; i++) t += ("0000000000" + offsets[i]).slice(-10) + " 00000 n \n";
    push(t + "trailer\n<< /Size " + (n + 1) + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
    var out = new Uint8Array(len), o = 0;
    parts.forEach(function (b) { out.set(b, o); o += b.length; });
    return new Blob([out], { type: "application/pdf" });
  }

  window.DevPdf = {
    sha256: sha256, loadPdfJs: loadPdfJs, loadImage: loadImage, renderFile: renderFile, readDrawing: readDrawing,
    titleFromItems: titleFromItems, stampFromItems: stampFromItems, currentItems: currentItems, isApplyEvent: isApplyEvent, currentSigs: currentSigs, drawingCanvas: drawingCanvas, formCanvas: formCanvas, auditCanvas: auditCanvas,
    buildPdf: buildPdf, fmtDay: fmtDay, fmtFull: fmtFull, CELLS: CELLS, HEAD_RATIO: HEAD_RATIO,
  };
})();
