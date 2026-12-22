// 管理看板：讀取 dashboard_data，畫出重點數字與圖表；匯出 Excel（CSV）
(function () {
  "use strict";
  var C = window.Common;
  var el = C.el;
  var client = null;
  var statusEl = document.getElementById("status");
  var msgEl = document.getElementById("dash-message");
  var tip = document.getElementById("tooltip");
  var presetButtons = document.querySelectorAll("#filters [data-preset]");
  var applyBtn = document.getElementById("apply-btn");
  var rangeEl = document.querySelector("#filters .range");
  var preset = "12m";
  var fromIn = document.getElementById("from");
  var toIn = document.getElementById("to");
  var exportBtn = document.getElementById("export-btn");
  var view = "req";            // req＝圖面申請、dev＝新產品開發
  var canReq = false, canDev = false;

  // 關卡用和申請頁進度條一樣的名稱（匯出的欄位名稱不變）
  var STAGE_LABEL = { stage1: "部門主管", stage2: "核發主管", issue: "文管發放" };

  // ---------- 格式 ----------
  function fmtHours(h) {
    if (h === null || h === undefined || h === "") return "—";
    h = Number(h);
    if (h < 1) return Math.round(h * 60) + " 分鐘";
    if (h < 48) return h.toFixed(1) + " 小時";
    return (h / 24).toFixed(1) + " 天";
  }
  function pct(a, b) { return b ? Math.round((a / b) * 1000) / 10 + "%" : "—"; }
  function ymd(d) { return d.toISOString().slice(0, 10); }
  // 畫面上的日期和其他頁一樣用斜線（2026/12/05）；日期欄位的值仍是 2026-12-05，匯出檔不變
  function slash(d) { return String(d).replace(/-/g, "/"); }
  function todayTaipei() { return C.todayTaipei(); }

  function rangeFor(preset) {
    var t = todayTaipei();
    var y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7));
    function first(yy, mm) { return ymd(new Date(Date.UTC(yy, mm - 1, 1))); }
    switch (preset) {
      case "month": return [first(y, m), t];
      case "3m": return [first(y, m - 2), t];
      case "12m": return [first(y, m - 11), t];
      case "year": return [y + "-01-01", t];
      case "all": return ["", ""];
      default: return [fromIn.value, toIn.value];
    }
  }

  // ---------- 提示框（滑鼠與鍵盤都能顯示） ----------
  function attachTip(node, text) {
    node.tabIndex = 0;
    node.setAttribute("aria-label", text.replace(/\n/g, "，"));
    function show() {
      tip.textContent = text;
      tip.hidden = false;
      var r = node.getBoundingClientRect();
      var tw = tip.offsetWidth, th = tip.offsetHeight;
      var left = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), window.innerWidth - tw - 8);
      var top = r.top - th - 8;
      if (top < 8) top = r.bottom + 8;
      tip.style.left = left + "px";
      tip.style.top = top + "px";
    }
    function hide() { tip.hidden = true; }
    node.addEventListener("mouseenter", show);
    node.addEventListener("mouseleave", hide);
    node.addEventListener("focus", show);
    node.addEventListener("blur", hide);
  }

  // ---------- 元件 ----------
  function tile(label, value, hint) {
    var t = el("div", "tile");
    t.appendChild(el("div", "label", label));
    // 數字放大、單位縮小（例如「9.8 小時」「21.7%」）
    var v = el("div", "value");
    var m = /^([\d.,]+)\s*([^\d.,\s].*)$/.exec(value);
    if (m) {
      v.appendChild(document.createTextNode(m[1]));
      v.appendChild(el("span", "unit", m[2]));
    } else {
      v.textContent = value;
    }
    t.appendChild(v);
    // 0 件的格子數字變淡，一眼看出哪裡有事
    if (m ? Number(m[1].replace(/,/g, "")) === 0 : value === "0") t.classList.add("is-zero");
    if (hint) t.appendChild(el("div", "hint", hint));
    return t;
  }

  // 橫條圖：rows = [{label, n, text?, flag?, tag?, tip?}]
  function hbars(container, rows, opts) {
    opts = opts || {};
    container.replaceChildren();
    if (!rows.length) { container.appendChild(el("p", "empty", opts.empty || "期間內沒有資料。")); return; }
    var max = Math.max.apply(null, rows.map(function (r) { return Number(r.n) || 0; })) || 1;
    rows.forEach(function (r) {
      var row = el("div", "hbar");
      var name = el("span", "name");
      name.appendChild(document.createTextNode(r.label));
      if (r.flag) name.appendChild(el("span", "flag", r.flag));
      row.appendChild(name);
      var track = el("div", "track");
      var fill = el("div", "fill");
      fill.style.width = Math.max(0.5, (Number(r.n) / max) * 100) + "%";
      track.appendChild(fill);
      row.appendChild(track);
      var val = el("span", "val", r.text !== undefined ? r.text : String(r.n));
      if (r.tag) val.appendChild(el("span", "tag", r.tag));
      row.appendChild(val);
      attachTip(row, r.tip || (r.label + "\n" + (r.text !== undefined ? r.text : r.n + " 件")));
      container.appendChild(row);
    });
  }

  function table(container, headers, rows, numericCols, colClasses) {
    container.replaceChildren();
    if (!rows.length) { container.appendChild(el("p", "empty", "期間內沒有資料。")); return; }
    var wrap = el("div", "table-scroll");
    var t = el("table", "data");
    var thead = el("thead"), tr = el("tr");
    headers.forEach(function (h, i) { var th = el("th", numericCols && numericCols.indexOf(i) >= 0 ? "n" : null, h); th.scope = "col"; tr.appendChild(th); });
    thead.appendChild(tr);
    t.appendChild(thead);
    var tb = el("tbody");
    rows.forEach(function (r) {
      var row = el("tr");
      r.forEach(function (c, i) {
        var td = el("td", numericCols && numericCols.indexOf(i) >= 0 ? "n" : (colClasses && colClasses[i]) || null);
        if (c instanceof Node) td.appendChild(c); else td.textContent = c === null || c === undefined ? "" : String(c);
        if (td.className === "part") td.title = td.textContent;
        row.appendChild(td);
      });
      tb.appendChild(row);
    });
    t.appendChild(tb);
    wrap.appendChild(t);
    container.appendChild(wrap);
  }

  // ---------- 各區塊 ----------
  function renderTiles(d) {
    var k = d.kpi, box = document.getElementById("tiles");
    box.replaceChildren();
    // 加總對不上時說明差額：撤回的單不在其他任何一格
    box.appendChild(tile("申請總數", String(k.total), Number(k.withdrawn) ? "期間內送出（含 " + k.withdrawn + " 件已撤回）" : "期間內送出的申請"));
    box.appendChild(tile("簽核中", String(k.in_review), "等部門主管或核發主管"));
    box.appendChild(tile("待文管發放", String(k.to_issue), "核發主管已核准"));
    box.appendChild(tile("已發放結案", String(k.issued), "文管已發放"));
    box.appendChild(tile("駁回率", pct(k.rejected, k.decided), k.rejected + " / " + k.decided + " 件已有結果"));
    box.appendChild(tile("外部用途比例", pct(k.external, k.total), k.external + " 件提供給公司外部"));
    var total = d.speed.total;
    box.appendChild(tile("平均申請到發放", total ? fmtHours(total.avg_hours) : "—", total ? "中位數 " + fmtHours(total.median_hours) + "，共 " + total.n + " 件" : "期間內尚無結案"));
  }

  function renderMonthly(d) {
    var box = document.getElementById("monthly");
    box.replaceChildren();
    box.parentNode.querySelectorAll(".col-labels").forEach(function (n) { n.remove(); });
    var rows = d.monthly;
    var tableBox = document.getElementById("monthly-table");
    if (!rows.length) { box.appendChild(el("p", "empty", "期間內沒有資料。")); tableBox.replaceChildren(); return; }
    var max = Math.max.apply(null, rows.map(function (r) { return r.total; })) || 1;
    var labels = el("div", "col-labels");
    // 依寬度決定每幾個月標一次，避免標籤擠在一起（每個標籤約需 44px）
    var fit = Math.max(3, Math.floor((box.clientWidth || 320) / 44));
    var step = Math.max(1, Math.ceil(rows.length / fit));
    var roomy = (box.clientWidth || 320) / rows.length >= 28;
    rows.forEach(function (r, i) {
      var col = el("div", "col");
      // 數字標示：欄寬夠（約 28px 以上）就每根都標；太窄只標最大值與最後一個月
      if (r.total > 0 && (roomy || r.total === max || i === rows.length - 1)) col.appendChild(el("span", "num", String(r.total)));
      var bar = el("div", "bar");
      bar.style.height = (r.total / max) * 85 + "%";
      if (r.total > 0) bar.style.minHeight = "2px";
      col.appendChild(bar);
      attachTip(col, r.month + "\n申請 " + r.total + " 件\n已發放 " + r.issued + "・進行中 " + r.open + "\n已駁回 " + r.rejected + "・已撤回 " + r.withdrawn);
      box.appendChild(col);
      labels.appendChild(el("span", null, i % step === 0 ? r.month.slice(2).replace("-", "/") : ""));
    });
    box.after(labels);
    table(tableBox, ["月份", "申請", "已發放", "進行中", "已駁回", "已撤回"],
      rows.map(function (r) { return [r.month, r.total, r.issued, r.open, r.rejected, r.withdrawn]; }), [1, 2, 3, 4, 5]);
  }

  function renderSpeed(d) {
    var stages = ["stage1", "stage2", "issue"].filter(function (s) { return d.speed[s]; });
    var slowest = stages.reduce(function (a, s) { return !a || Number(d.speed[s].avg_hours) > Number(d.speed[a].avg_hours) ? s : a; }, null);
    hbars(document.getElementById("speed"), stages.map(function (s) {
      var x = d.speed[s];
      return {
        label: STAGE_LABEL[s], n: Number(x.avg_hours),
        text: fmtHours(x.avg_hours) + "（" + fmtHours(x.median_hours) + "）",
        tag: stages.length > 1 && s === slowest ? "耗時最久" : "",
        tip: STAGE_LABEL[s] + "\n平均 " + fmtHours(x.avg_hours) + "\n中位數 " + fmtHours(x.median_hours) + "\n最長 " + fmtHours(x.max_hours) + "\n共 " + x.n + " 件",
      };
    }), { empty: "期間內還沒有完成任何一關。" });
    table(document.getElementById("pending"), ["關卡", "件數", "平均已等", "最久已等"],
      ["stage1", "stage2", "issue"].map(function (s) {
        var p = d.pending[s];
        return [STAGE_LABEL[s], p ? p.n : 0, p ? fmtHours(p.avg_hours) : "—", p ? fmtHours(p.oldest_hours) : "—"];
      }), [1, 2, 3]);
  }

  function renderReject(d) {
    var k = d.kpi, box = document.getElementById("reject-summary");
    box.replaceChildren();
    [["駁回率", pct(k.rejected, k.decided)], ["部門主管駁回", k.rejected_stage1 + " 件"], ["核發主管駁回", k.rejected_stage2 + " 件"]]
      .forEach(function (p) { var c = el("div"); c.appendChild(el("div", "k", p[0])); c.appendChild(el("div", "v", p[1])); box.appendChild(c); });
    hbars(document.getElementById("reject-reasons"), d.reject_reasons.map(function (r) { return { label: r.label, n: r.n, text: r.n + " 件" }; }),
      { empty: "期間內沒有駁回。" });
  }

  function renderExternal(d) {
    hbars(document.getElementById("purpose"), d.by_purpose.map(function (r) {
      return { label: r.label, n: r.n, flag: r.external ? "外部" : "", text: r.n + " 件", tip: r.label + (r.external ? "（外部用途）" : "") + "\n" + r.n + " 件" };
    }));
    hbars(document.getElementById("external-targets"), d.external_targets.map(function (r) { return { label: r.label, n: r.n, text: r.n + " 件" }; }),
      { empty: "期間內沒有填寫外發對象的外部用途申請。" });
  }

  // 最常被調閱的品號：先列前 8 名，其餘按「顯示全部」再展開
  var TOP_ITEMS = 8;
  function renderItems(d) {
    var box = document.getElementById("top-items");
    var all = d.top_items, max = all.length ? all[0].n : 1;
    var shown = all.length > TOP_ITEMS ? all.slice(0, TOP_ITEMS) : all;
    function draw(list) {
      table(box, ["#", "品號", "名稱（最近一次）", "次數", "最近申請"],
      list.map(function (r, i) {
        var n = el("span");
        var bar = el("span", "item-bar");
        bar.style.width = Math.max(4, (r.n / max) * 60) + "px";
        n.appendChild(bar);
        n.appendChild(document.createTextNode(String(r.n)));
        var day = String(r.last_day).slice(0, 10);
        // 今年的日期只顯示月/日，節省手機版空間
        if (day.slice(0, 4) === todayTaipei().slice(0, 4)) day = day.slice(5);
        return [i + 1, r.part, r.name || "", n, slash(day)];
      }), [0, 3], [null, "part", null, null, "nowrap"]);
    }
    draw(shown);
    if (shown.length < all.length) {
      var more = el("button", "more-btn", "顯示全部（" + all.length + "）");
      more.type = "button";
      more.addEventListener("click", function () {
        draw(all);
        var cell = box.querySelectorAll("tbody tr")[TOP_ITEMS];
        if (cell) { cell.tabIndex = -1; cell.focus({ preventScroll: true }); }
      });
      box.appendChild(more);
    }
  }

  // 各產品分類：最多列 12 類，其餘合併成「其他」；品號對不到主檔的另外說明
  function renderCategories(c) {
    var box = document.getElementById("by-category"), note = document.getElementById("category-note");
    if (!c) {
      box.replaceChildren(el("p", "empty", "暫時無法取得產品分類統計。若持續出現，請確認已執行 012 的資料庫更新。"));
      note.hidden = true;
      return;
    }
    var rows = c.categories || [], TOP = 12;
    if (rows.length > TOP) {
      var rest = rows.slice(TOP - 1);
      rows = rows.slice(0, TOP - 1).concat([{
        label: "其他（" + rest.length + " 類）",
        items: rest.reduce(function (s, r) { return s + Number(r.items); }, 0),
        requests: null,
        tip: rest.map(function (r) { return r.label + " " + r.items + " 筆"; }).join("\n"),
      }]);
    }
    hbars(box, rows.map(function (r) {
      return {
        label: r.label, n: Number(r.items), text: r.items + " 筆",
        tip: r.tip ? r.label + "\n" + r.tip : r.label + "\n" + r.items + " 筆產品・" + r.requests + " 張申請",
      };
    }), { empty: Number(c.total) ? "期間內的品號都不在產品主檔。" : "期間內沒有資料。" });
    // 分類少時改單欄、限制寬度，長條不會拉到整頁寬
    box.classList.toggle("is-few", rows.length > 0 && rows.length <= 4);
    var un = Number(c.unmatched) || 0;
    note.hidden = !un;
    note.textContent = un ? "另有 " + un + " 筆品號不在產品主檔（手動輸入或主檔還沒有），未列入分類。可到「管理設定 → 產品主檔」更新。" : "";
  }

  function renderSimple(id, rows) {
    hbars(document.getElementById(id), rows.map(function (r) { return { label: r.label, n: r.n, text: r.n + " 件" }; }));
  }

  // ---------- 新產品開發（文管、開發部主管） ----------
  function waitText(since) {
    if (!since) return "—";
    var h = Math.max(0, (Date.now() - new Date(since).getTime()) / 3600000);
    return h < 24 ? Math.floor(h) + " 小時" : Math.floor(h / 24) + " 天";
  }
  async function loadDev(range, my) {
    var res = await client.rpc("dev_dashboard", { p_from: range[0] || null, p_to: range[1] || null });
    if (my !== loadSeq) return;   // 已經換了條件，忽略舊的結果
    if (res.error) { loadFailed(res.error, "無法載入新產品開發看板："); return; }
    var d = res.data, k = d.counts, box = document.getElementById("dev-tiles");
    document.getElementById("range-text").textContent =
      range[0] || range[1] ? (range[0] ? slash(range[0]) : "最早") + " 至 " + (range[1] ? slash(range[1]) : "今天") + " 建立的開發案" : "全部期間的開發案";
    box.replaceChildren();
    box.appendChild(tile("開發案", String(k.total), "期間內建立"));
    box.appendChild(tile("進行中", String(k.open), [k.applying ? "申請審核 " + k.applying : "", k.drawing ? "製圖 " + k.drawing : "", k.returned ? "退回修改 " + k.returned : ""].filter(Boolean).join("・") || "等業務或主管簽名"));
    box.appendChild(tile("已簽認", String(k.signed), "可交工固製作"));
    box.appendChild(tile("簽認率", pct(k.signed, k.total - k.open), (k.total - k.open) + " 件已結案"));
    box.appendChild(tile("申請到簽認", d.speed && d.speed.n ? fmtHours(d.speed.avg_hours) : "—", d.speed && d.speed.n ? (d.speed.n >= 3 ? "中位數 " + fmtHours(d.speed.median_hours) + "，" : "") + "共 " + d.speed.n + " 件" : "期間內尚無簽認"));   // 少於 3 件，中位數沒有意義
    box.appendChild(tile("改過圖", String(k.revised), "退回後改版的開發案"));
    // 申請沒通過、撤回（圖面完成前）和否決、取消（圖面完成後）合計；只列有發生的
    var dead = [["申請未通過", k.refused], ["撤回", k.withdrawn], ["主管否決", k.vetoed], ["業務取消", k.sales_cancel], ["開發取消", k.dev_cancel]].filter(function (x) { return Number(x[1]); });
    box.appendChild(tile("沒有開發", String(dead.reduce(function (a, x) { return a + Number(x[1]); }, 0)), dead.map(function (x) { return x[0] + " " + x[1]; }).join("・") || "沒有未通過或取消的案子"));
    table(document.getElementById("dev-waiting"), ["單號", "樣品名稱", "狀態", "等誰", "已等"],
      d.waiting.map(function (w) {
        var a = el("a", "text-link nowrap", w.case_no); a.href = "./#dev/c/" + w.case_no;   // 單號不換行
        return [a, w.sample_name, C.relabel(w.status), C.relabel(w.waiting_for), waitText(w.since)];
      }), [], ["nowrap", null, null, null, "n"]);
    if (!d.waiting.length) document.getElementById("dev-waiting").replaceChildren(el("p", "empty", "目前沒有進行中的開發案。"));
    table(document.getElementById("dev-by-sales"), ["業務", "開發案", "已簽認", "進行中", "沒有開發"],
      d.by_sales.map(function (r) { return [r.name, r.total, r.signed, r.open, r.cancelled]; }), [1, 2, 3, 4]);
    hbars(document.getElementById("dev-reasons"), d.reasons.map(function (r) {
      return { label: r.action + "：" + String(r.note).replace(/^否決：/, ""), n: Number(r.n), text: r.n + " 件" };
    }));
    return true;
  }

  function setView(v) {
    view = v;
    document.querySelectorAll("#dash-views [data-view]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.view === v)); });
    document.getElementById("req-view").hidden = v !== "req";
    document.getElementById("dev-view").hidden = v !== "dev";
    document.getElementById("dash-title").textContent = v === "dev" ? "新產品開發概況" : "申請概況";
    try { sessionStorage.setItem("dash-view", v); } catch (e) { /* 不支援就算了 */ }
  }

  // ---------- 讀資料 ----------
  // 每個看板第一次讀取時，空的數字區與圖表先放灰色區塊（.first-load）；之後換期間時，舊圖表先變淡（aria-busy），讀到再換掉。
  // 連按好幾次時只採用最後一次的結果。
  var loadSeq = 0, loadedOnce = {};
  async function load() {
    var my = ++loadSeq, v = view, range = rangeFor(preset), dash = document.getElementById("dash");
    fromIn.value = range[0];
    toIn.value = range[1];
    C.hideMessage(msgEl);
    dash.classList.toggle("first-load", !loadedOnce[v]);
    dash.classList.toggle("settled", !!loadedOnce[v]);   // 讀過的看板：數字與長條不再重播進場動畫
    dash.setAttribute("aria-busy", "true");
    try {
      if (await (v === "dev" ? loadDev(range, my) : loadReq(range, my))) loadedOnce[v] = true;
    } catch (err) {
      if (my === loadSeq) loadFailed(err);
    } finally {
      if (my === loadSeq) { dash.removeAttribute("aria-busy"); dash.classList.remove("first-load"); }
    }
  }
  function loadFailed(err, prefix) {
    C.showRetry(msgEl, (prefix || "無法載入看板：") + C.describeError(err), load);
  }

  async function loadReq(range, my) {
    var args = { p_from: range[0] || null, p_to: range[1] || null };
    var both = await Promise.all([client.rpc("dashboard_data", args), client.rpc("dashboard_categories", args)]);
    if (my !== loadSeq) return;   // 已經換了條件，忽略舊的結果
    var res = both[0];
    if (res.error) { loadFailed(res.error); return; }
    var d = res.data;
    document.getElementById("range-text").textContent =
      range[0] || range[1] ? (range[0] ? slash(range[0]) : "最早") + " 至 " + (range[1] ? slash(range[1]) : "今天") + " 送出的申請" : "全部期間的申請";
    renderTiles(d);
    renderMonthly(d);
    renderSpeed(d);
    renderReject(d);
    renderExternal(d);
    renderItems(d);
    renderSimple("by-department", d.by_department);
    renderSimple("by-data-type", d.by_data_type);
    renderCategories(both[1].error ? null : both[1].data);   // 分類統計失敗不影響其他圖表
    return true;
  }

  // ---------- 本月 LINE 通知用量（由 line-notify 向 LINE 查詢；只有核發主管、文管、管理員看得到） ----------
  function renderUsage(u) {
    var box = document.getElementById("line-usage");
    var num = document.getElementById("usage-num");
    var meter = document.getElementById("usage-meter");
    var hint = document.getElementById("usage-hint");
    box.hidden = false;
    box.className = "usage";
    if (!u) {
      num.textContent = "";
      meter.hidden = true;
      hint.textContent = "暫時無法取得 LINE 用量。若持續出現，請確認 line-notify 已部署最新版本。";
      return;
    }
    var failed = u.failed ? "本月有 " + u.failed + " 則通知發送失敗。" : "";
    if (u.limit === null || u.limit === undefined) {
      num.textContent = "已發送 " + u.used + " 則";
      meter.hidden = true;
      hint.textContent = "目前方案沒有則數上限。" + failed;
      return;
    }
    var pct = u.limit ? Math.min(100, Math.round((u.used / u.limit) * 100)) : 100;
    var left = Math.max(0, u.limit - u.used);
    meter.hidden = false;
    meter.setAttribute("aria-valuemax", String(u.limit));
    meter.setAttribute("aria-valuenow", String(Math.min(u.used, u.limit)));
    meter.setAttribute("aria-valuetext", "已用 " + u.used + "／" + u.limit + " 則（" + pct + "%）");
    meter.querySelector(".meter-fill").style.width = pct + "%";
    num.textContent = "已用 " + u.used + "／" + u.limit + " 則（" + pct + "%）";
    if (u.used >= u.limit) {
      box.classList.add("is-over");
      hint.textContent = "本月額度已用完，之後的 LINE 通知會發送失敗，直到下個月重置；同事仍可在網頁上看到待辦。" + failed;
    } else if (pct >= 80) {
      box.classList.add("is-warn");
      hint.textContent = "本月已用超過 80%，只剩 " + left + " 則。用完後通知會發送失敗，請考慮升級方案或減少通知。" + failed;
    } else {
      hint.textContent = "還剩 " + left + " 則。每張申請約用「3＋文管人數」則。" + failed;
    }
  }
  async function loadUsage() {
    try {
      var res = await client.functions.invoke("line-notify", { body: { action: "quota" } });
      if (res.error || !res.data || typeof res.data.used !== "number") throw res.error || new Error("no data");
      renderUsage(res.data);
    } catch (err) {
      console.warn("LINE 用量讀取失敗", err);
      renderUsage(null);
    }
  }

  // ---------- 匯出 Excel（CSV，加 BOM 讓 Excel 正確顯示中文） ----------
  var EXPORT_COLUMNS = [
    ["doc_no", "單號"], ["created_at", "申請時間"], ["applicant", "申請人"], ["department", "部門"],
    ["data_types", "申請資料別"], ["items", "品號／零件名稱／規格"], ["test_reports", "測試報告"], ["material_note", "材質證明需求"], ["purpose", "申請用途"], ["is_external", "外部用途"],
    ["formats", "需求格式"], ["need_date", "需要日期"], ["external_note", "外發對象／備註"], ["status", "狀態"],
    ["stage1_result", "第一關"], ["stage1_by", "第一關簽核人"], ["stage1_at", "第一關時間"], ["stage1_reason", "第一關駁回原因"],
    ["stage2_result", "第二關"], ["stage2_by", "第二關簽核人"], ["stage2_at", "第二關時間"], ["stage2_reason", "第二關駁回原因"],
    ["delivery_method", "發放方式"], ["delivery_note", "發放連結／備註"], ["delivered_by", "發放人"], ["delivered_at", "發放時間"],
  ];
  var TIME_COLS = ["created_at", "stage1_at", "stage2_at", "delivered_at"];

  function csvCell(v) {
    var s = v === null || v === undefined ? "" : String(v);
    // 避免以 = + - @ 開頭的內容被 Excel 當成公式執行
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // 匯出按鈕狀態：busy＝轉圈（取資料中）→ done＝圈補滿變打勾 1.8 秒 → 回到原狀
  var exportLabel = exportBtn.querySelector(".btn-label");
  var exportTimer = null;
  function exportState(state) {
    clearTimeout(exportTimer);
    exportBtn.classList.remove("is-busy", "is-done");
    exportBtn.setAttribute("aria-busy", String(state === "busy"));
    if (state === "busy") { exportBtn.classList.add("is-busy"); exportLabel.textContent = "匯出中…"; }
    else if (state === "done") {
      exportBtn.classList.add("is-done");
      exportLabel.textContent = "已匯出";
      exportTimer = setTimeout(function () { exportState(null); }, 1800);
    } else exportLabel.textContent = "匯出 Excel";
  }

  var DEV_COLUMNS = ["單號", "來源", "樣品名稱", "狀態", "版次", "業務", "申請部門", "主管", "客戶名稱", "工程名稱", "預計數量", "預計使用（出貨）時間", "圖號", "製圖人", "預計完成製圖日",
    "建案時間", "部門主管同意時間", "開發主管同意時間", "完成製圖時間", "業務簽名時間", "主管簽名時間", "結案時間", "退回／否決／取消原因"];
  async function exportDev(range) {
    var res = await client.rpc("dev_export", { p_from: range[0] || null, p_to: range[1] || null });
    if (res.error) { C.showMessage(msgEl, "error", "匯出失敗：" + C.describeError(res.error)); return false; }
    var lines = [DEV_COLUMNS.join(",")];
    res.data.forEach(function (r) { lines.push(DEV_COLUMNS.map(function (c) { return csvCell(C.relabel(r[c])); }).join(",")); });
    var blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "dev-cases_" + (range[0] || "all") + "_" + (range[1] || todayTaipei()) + ".csv";
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    C.showMessage(msgEl, "success", "已匯出 " + res.data.length + " 個開發案。若在 LINE 裡無法下載，請改用電腦瀏覽器開啟本頁。");
    return true;
  }

  async function exportCsv() {
    if (exportBtn.classList.contains("is-busy")) return;
    if (view === "dev") {
      exportBtn.disabled = true; exportState("busy");
      var ok = false;
      try { ok = await exportDev(rangeFor(preset)); } catch (err) { C.showMessage(msgEl, "error", "匯出失敗：" + C.describeError(err)); }
      exportBtn.disabled = false; exportState(ok ? "done" : null);
      return;
    }
    exportBtn.disabled = true;
    exportState("busy");
    var done = false;
    try {
      var range = rangeFor(preset);
      var res = await client.rpc("export_requests", { p_from: range[0] || null, p_to: range[1] || null });
      if (res.error) { C.showMessage(msgEl, "error", "匯出失敗：" + C.describeError(res.error)); return; }
      var lines = [EXPORT_COLUMNS.map(function (c) { return c[1]; }).join(",")];
      res.data.forEach(function (r) {
        lines.push(EXPORT_COLUMNS.map(function (c) {
          var v = r[c[0]];
          if (TIME_COLS.indexOf(c[0]) >= 0) v = C.formatTime(v);
          if (c[0] === "is_external") v = v ? "是" : "否";
          if (c[0] === "need_date" && v) v = String(v).slice(0, 10);
          return csvCell(v);
        }).join(","));
      });
      var blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      // 檔名只用英數字，各種瀏覽器（含 LINE 內建瀏覽器）都能正確存檔
      a.download = "drawing-requests_" + (range[0] || "all") + "_" + (range[1] || todayTaipei()) + ".csv";
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      C.showMessage(msgEl, "success", "已匯出 " + res.data.length + " 筆。若在 LINE 裡無法下載，請改用電腦瀏覽器開啟本頁。");
      done = true;
      exportState("done");
    } catch (err) {
      C.showMessage(msgEl, "error", "匯出失敗：" + C.describeError(err));
    } finally {
      exportBtn.disabled = false;
      if (!done) exportState(null);
    }
  }

  // ---------- 啟動 ----------
  async function main() {
    try {
      var session = await window.DrawingAuth.signIn();
      client = session.client;
      var me = await client.from("profiles").select("id, display_name, is_admin, is_issuer, is_dcc, active")
        .eq("id", session.user.id).single();
      if (me.error) throw me.error;
      document.getElementById("who").textContent = me.data.display_name;
      // 新產品開發看板：文管、開發部主管（還沒執行 025 時當作沒有）
      var mgr = me.data.active ? await client.rpc("me_is_dev_manager") : { data: false };
      canReq = me.data.active && (me.data.is_admin || me.data.is_issuer || me.data.is_dcc);
      canDev = me.data.active && (me.data.is_dcc || (!mgr.error && mgr.data === true));
      if (!canReq && !canDev) {
        C.showMessage(statusEl, "error", "管理看板只開放給核發主管、文管、系統管理員與開發部主管。");
        return;
      }
      C.hideMessage(statusEl);
      document.getElementById("dash").hidden = false;
      document.getElementById("dash-views").hidden = !(canReq && canDev);
      var saved = null; try { saved = sessionStorage.getItem("dash-view"); } catch (e) { /* 不支援 */ }
      setView(!canReq ? "dev" : canDev && (saved === "dev" || /[?&]view=dev/.test(location.search)) ? "dev" : "req");
      await load();
      if (canReq) loadUsage();   // 不等它：LINE 查詢較慢，不影響看板其他內容
      // 離開超過 5 分鐘再回來：重新載入（期間不變）
      C.onReturn(function () { load(); if (canReq) loadUsage(); }, 5 * 60 * 1000);
    } catch (err) {
      console.error(err);
      C.showMessage(statusEl, "error", "登入失敗：" + C.describeError(err));
    }
  }

  // 期間：點快速選項立即重新整理；改日期或選「自訂」後按「套用」
  function setPreset(p) {
    preset = p;
    presetButtons.forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.preset === p)); });
    applyBtn.hidden = p !== "custom";
    rangeEl.hidden = p !== "custom";   // 快速選項時不顯示日期欄（日期仍在背景更新）
  }
  presetButtons.forEach(function (b) {
    b.addEventListener("click", function () {
      setPreset(b.dataset.preset);
      if (preset === "custom") fromIn.focus(); else load();
    });
  });
  [fromIn, toIn].forEach(function (i) { i.addEventListener("change", function () { setPreset("custom"); }); });
  document.getElementById("filters").addEventListener("submit", function (e) { e.preventDefault(); load(); });
  exportBtn.addEventListener("click", exportCsv);
  document.querySelectorAll("#dash-views [data-view]").forEach(function (b) {
    b.addEventListener("click", function () { if (b.dataset.view !== view) { setView(b.dataset.view); load(); } });
  });
  window.addEventListener("scroll", function () { tip.hidden = true; }, { passive: true });
  main();
})();
