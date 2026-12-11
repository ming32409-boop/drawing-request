// 產品明細（逐筆輸入）：每筆一張卡片，可從產品主檔搜尋帶入，找不到時手動輸入。
// 用法：ItemEditor.init(容器, 新增鈕, 計數, { client, onChange })；getItems()、setItems(list)、validate()、reset()
(function () {
  "use strict";
  var C = window.Common;
  var MAX = 10;
  var list, addBtn, countEl, opts, uid = 0;

  function el(tag, cls, text) { return C.el(tag, cls, text); }

  var recent = {};   // 品號 → 我 30 天內申請過的那張單 { doc, at, status }

  function cards() { return Array.prototype.slice.call(list.querySelectorAll(":scope > .item-card")); }

  // ---------- 一筆產品的卡片 ----------
  function makeCard(item) {
    item = item || {};
    var n = ++uid;
    var li = el("li", "item-card");
    li.picked = item.fromMaster ? item.code : "";   // 從主檔選的品號（品號被改掉就視為手動輸入）

    var head = el("div", "item-card-head");
    var no = el("span", "item-no");
    var src = el("span", "item-src");
    var remove = el("button", "item-remove", "刪除");
    remove.type = "button";
    head.appendChild(no);
    head.appendChild(src);
    head.appendChild(remove);
    li.appendChild(head);
    // 30 天內自己申請過同一個品號：提醒一下（不擋送出）
    var dup = el("p", "item-dup");
    dup.hidden = true;
    li.appendChild(dup);

    // 從主檔選好之後：收成一行摘要（品號＋品名），按「修改」再展開
    var pickBox = el("div", "item-pick");
    var pickText = el("div", "item-pick-text");
    var pickCode = el("span", "item-pick-code", "");
    var pickName = el("span", "item-pick-name", "");
    pickText.appendChild(pickCode);
    pickText.appendChild(pickName);
    var editBtn = el("button", "item-edit", "修改");
    editBtn.type = "button";
    pickBox.appendChild(pickText);
    pickBox.appendChild(editBtn);
    li.appendChild(pickBox);

    // 搜尋產品（combobox）
    var combo = el("div", "combo");
    var sLabel = el("label", null, "搜尋產品（品號／品名／規格）");
    sLabel.setAttribute("for", "item-s-" + n);
    var search = el("input", "item-search");
    search.type = "text";
    search.id = "item-s-" + n;
    search.autocomplete = "off";
    search.setAttribute("autocapitalize", "off");
    search.spellcheck = false;
    search.placeholder = "例如 FA-176426、槽鋼 2000";
    search.setAttribute("role", "combobox");
    search.setAttribute("aria-autocomplete", "list");
    search.setAttribute("aria-expanded", "false");
    search.setAttribute("aria-controls", "item-lb-" + n);
    var lb = el("ul", "combo-list");
    lb.id = "item-lb-" + n;
    lb.setAttribute("role", "listbox");
    lb.setAttribute("aria-label", "搜尋結果");
    lb.hidden = true;
    combo.appendChild(sLabel);
    combo.appendChild(search);
    combo.appendChild(lb);
    li.appendChild(combo);
    var manualBtn = el("button", "item-manual", "找不到？手動輸入");
    manualBtn.type = "button";
    li.appendChild(manualBtn);
    // 手動輸入時搜尋框先收起來，想改回從主檔帶入再展開
    var useSearchBtn = el("button", "item-use-search", "改用搜尋帶入");
    useSearchBtn.type = "button";
    li.appendChild(useSearchBtn);
    var fields = el("div", "item-fields");
    li.appendChild(fields);

    function field(box, cls, label, max, required, value, hint) {
      var id = "item-" + cls + "-" + n;
      var l = el("label", null, label + " ");
      l.setAttribute("for", id);
      l.appendChild(required ? el("span", "req", "*") : el("span", "sub opt", "選填"));
      var input = el("input", "item-" + cls);
      input.type = "text";
      input.id = id;
      input.maxLength = max;
      input.autocomplete = "off";
      input.value = value || "";
      var err = el("p", "field-error item-error");
      err.dataset.item = cls;
      box.appendChild(l);
      box.appendChild(input);
      if (hint) box.appendChild(el("p", "hint-text item-hint", hint));
      box.appendChild(err);
      return input;
    }
    var code = field(fields, "code", "產品編碼", 40, true, item.code, null);
    code.setAttribute("autocapitalize", "off");
    code.spellcheck = false;
    code.classList.add("mono-input");
    var name = field(fields, "name", "品名／規格", 100, true, item.name, null);
    var noteBtn = el("button", "item-add-note", "＋ 產品備註（選填）");
    noteBtn.type = "button";
    li.appendChild(noteBtn);
    var noteBox = el("div", "item-note-box");
    li.appendChild(noteBox);
    var note = field(noteBox, "note", "產品備註", 200, false, item.note, null);
    note.placeholder = "只跟這一筆有關的補充說明";
    function showNote(show) { noteBox.hidden = !show; noteBtn.hidden = show; }
    showNote(Boolean(item.note));
    noteBtn.addEventListener("click", function () { showNote(true); note.focus(); });

    // 卡片狀態：search＝只有搜尋框；pick＝主檔摘要；manual＝編碼／品名欄位（搜尋框收起，按「改用搜尋帶入」或「修改」才展開）
    function setMode(m, searchOpen) {
      li.mode = m;
      pickBox.hidden = m !== "pick";
      combo.hidden = m === "pick" || (m === "manual" && !searchOpen);
      useSearchBtn.hidden = m !== "manual" || Boolean(searchOpen);
      manualBtn.hidden = m !== "search";
      fields.hidden = m !== "manual";
      if (m === "pick") {
        pickCode.textContent = code.value.trim();
        pickName.textContent = name.value.trim();
        editBtn.setAttribute("aria-label", "修改產品：" + code.value.trim());
      }
    }
    li.setMode = setMode;
    manualBtn.addEventListener("click", function () { setMode("manual"); code.focus(); });
    editBtn.addEventListener("click", function () { setMode("manual", true); search.focus(); });
    useSearchBtn.addEventListener("click", function () { setMode("manual", true); search.focus(); });
    setMode(item.fromMaster && item.code ? "pick" : (item.code || item.name ? "manual" : "search"));

    function updateSource() {
      var v = code.value.trim();
      if (!v) { src.textContent = ""; src.className = "item-src"; return; }
      var master = li.picked && v === li.picked;
      src.textContent = master ? "產品主檔" : "手動輸入";
      src.className = "item-src " + (master ? "is-master" : "is-manual");
      updateDup();
    }
    function updateDup() {
      var hit = recent[code.value.trim()];
      dup.hidden = !hit;
      dup.replaceChildren();
      if (!hit) return;
      var no = el("span", "nowrap", hit.doc);   // 單號不從中間斷行
      dup.appendChild(document.createTextNode("你 " + C.formatTime(hit.at).slice(5, 10) + " 申請過這個品號（"));
      dup.appendChild(no);
      dup.appendChild(document.createTextNode("，" + hit.status + "）。確定要再申請一次嗎？"));
      var go = el("a", "item-dup-link", "查看那張單");
      go.href = "#mine";
      go.addEventListener("click", function () { C.setPendingDoc("mine", hit.doc); });
      dup.appendChild(go);
    }
    li.updateSource = updateSource;
    code.addEventListener("input", function () { updateSource(); clearErr(li, "code"); });
    name.addEventListener("input", function () { clearErr(li, "name"); });
    remove.addEventListener("click", function () {
      var all = cards();
      var idx = all.indexOf(li);
      li.remove();
      if (!cards().length) list.appendChild(makeCard());
      renumber();
      var next = cards()[Math.min(idx, cards().length - 1)];
      if (next) next.querySelector(".item-search").focus();
      changed();
    });
    wireSearch(li, search, lb, code, name, note);
    updateSource();
    return li;
  }

  function clearErr(li, which) {
    var p = li.querySelector('.item-error[data-item="' + which + '"]');
    if (p) p.textContent = "";
    var input = li.querySelector(".item-" + which);
    if (input) input.classList.remove("invalid");
  }

  // ---------- 搜尋下拉 ----------
  // 手機注意：鍵盤會蓋住輸入框下方，所以列表打開時把搜尋框捲到畫面上方、限制列表高度；
  // 收起鍵盤（輸入框失去焦點但沒有跳到別的欄位）時列表保留，點列表外面或改填別的欄位才關。
  var coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
  function minLen(q) { return /[^\x00-\x7f]/.test(q) ? 1 : 2; }   // 中文 1 個字就搜，英數 2 個字

  function wireSearch(li, search, lb, code, name, note) {
    var timer = null, seq = 0, results = [], active = -1, composing = false;
    var combo = search.parentNode;
    search.setAttribute("enterkeyhint", "search");
    function close() {
      lb.hidden = true;
      search.setAttribute("aria-expanded", "false");
      search.removeAttribute("aria-activedescendant");
      active = -1;
    }
    function open() {
      lb.hidden = false;
      search.setAttribute("aria-expanded", "true");
      fit();
    }
    // 讓列表在看得到的範圍（扣掉鍵盤與上方分頁列）：不夠高就把搜尋框捲到上方，再不夠就往上開
    function fit() {
      if (lb.hidden) return;
      var vv = window.visualViewport;
      var vTop = vv ? vv.offsetTop : 0, vBottom = vTop + (vv ? vv.height : window.innerHeight);
      var tabs = document.querySelector(".tabs");
      var headBottom = tabs ? Math.max(vTop, tabs.getBoundingClientRect().bottom) : vTop;
      var want = Math.min(lb.scrollHeight + 2, 300);
      var r = search.getBoundingClientRect();
      if (vBottom - r.bottom - 8 < want) {
        var delta = r.top - headBottom - 8;
        if (delta > 4) { window.scrollBy(0, delta); r = search.getBoundingClientRect(); }
      }
      var below = vBottom - r.bottom - 8, above = r.top - headBottom - 8;
      var up = below < Math.min(want, 160) && above > below;
      lb.classList.toggle("combo-up", up);
      lb.style.bottom = up ? (combo.getBoundingClientRect().bottom - r.top + 4) + "px" : "";
      lb.style.maxHeight = Math.max(120, Math.min(300, up ? above : below)) + "px";
    }
    function highlight(i) {
      var opts = lb.querySelectorAll('[role="option"]');
      if (!opts.length) return;
      active = (i + opts.length) % opts.length;
      opts.forEach(function (o, k) { o.setAttribute("aria-selected", String(k === active)); });
      search.setAttribute("aria-activedescendant", opts[active].id);
      opts[active].scrollIntoView({ block: "nearest" });
    }
    function pick(p) {
      code.value = p.code;
      name.value = p.name + (p.spec ? " " + p.spec : "");
      li.picked = p.code;
      li.updateSource();
      clearErr(li, "code");
      clearErr(li, "name");
      search.value = "";
      close();
      li.setMode("pick");
      (li.querySelector(".item-add-note:not([hidden])") || note).focus();
      changed();
    }
    function message(text) {
      results = [];
      lb.replaceChildren(el("li", "combo-empty", text));
      open();
    }
    function render(q) {
      lb.replaceChildren();
      if (!results.length) {
        var empty = el("li", "combo-empty", "找不到「" + q + "」，可以換個關鍵字，或手動輸入產品編碼與品名。");
        if (li.mode === "search") {
          var go = el("button", "combo-manual", "手動輸入");
          go.type = "button";
          go.addEventListener("mousedown", function (e) { e.preventDefault(); });
          go.addEventListener("click", function () { close(); li.setMode("manual"); code.focus(); });
          empty.appendChild(go);
        }
        lb.appendChild(empty);
      } else if (results[0].fuzzy) {
        lb.appendChild(el("li", "combo-note", "沒有完全符合的，以下是相近的產品："));
      }
      results.forEach(function (p, k) {
        var o = el("li", "combo-option");
        o.id = search.id + "-opt-" + k;
        o.setAttribute("role", "option");
        o.setAttribute("aria-selected", "false");
        o.appendChild(el("span", "opt-code", p.code));
        o.appendChild(el("span", "opt-name", p.name + (p.spec ? " " + p.spec : "")));
        var cat = el("span", "opt-cat");
        if (p.fuzzy) cat.appendChild(el("span", "opt-fuzzy", "相近"));
        if (p.category) cat.appendChild(document.createTextNode(p.category));
        if (cat.childNodes.length) o.appendChild(cat);
        // mousedown 擋掉預設：電腦上點選時輸入框不會先失去焦點；選取在 click（手機點一下也一樣）
        o.addEventListener("mousedown", function (e) { e.preventDefault(); });
        o.addEventListener("click", function () { pick(p); });
        lb.appendChild(o);
      });
      active = -1;
      open();
    }
    async function run() {
      clearTimeout(timer);
      var q = search.value.trim();
      if (q.length < minLen(q)) { seq++; close(); return; }
      var my = ++seq;
      if (lb.hidden) message("搜尋中…");
      var res = await opts.client.rpc("search_products", { p_q: q, p_limit: 8 });
      if (my !== seq || search.value.trim() !== q || !search.isConnected) return;
      // 結果回來時已經在填別的欄位：不要再跳出來
      var ae = document.activeElement;
      if (ae && ae !== search && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
      if (res.error) { message("搜尋失敗：" + C.describeError(res.error)); return; }
      results = res.data || [];
      render(q);
    }
    search.addEventListener("compositionstart", function () { composing = true; });
    search.addEventListener("compositionend", function () {
      composing = false;
      clearTimeout(timer);
      timer = setTimeout(run, 250);
    });
    search.addEventListener("input", function (e) {
      if (composing || e.isComposing) return;   // 注音、拼音選字中：等選完字再搜
      clearTimeout(timer);
      timer = setTimeout(run, 250);
    });
    search.addEventListener("keydown", function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "ArrowDown") { e.preventDefault(); if (lb.hidden) run(); else highlight(active + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); highlight(active - 1); }
      else if (e.key === "Enter") {
        e.preventDefault();   // 不要送出整張表單
        if (!lb.hidden && active >= 0 && results[active]) pick(results[active]);
        else if (!lb.hidden && results.length === 1) pick(results[0]);
        else {
          run();
          if (coarse) search.blur();   // 手機按「搜尋」：收起鍵盤，列表就不會被蓋住
        }
      } else if (e.key === "Escape") { if (!lb.hidden) { e.preventDefault(); close(); } }
    });
    // 手機：點進搜尋框、鍵盤跳出後，先把搜尋框捲到上方，留位置給列表
    search.addEventListener("focus", function () {
      if (!coarse) return;
      setTimeout(function () {
        if (document.activeElement !== search) return;
        var vv = window.visualViewport;
        var vBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
        if (vBottom - search.getBoundingClientRect().bottom < 240) {
          var tabs = document.querySelector(".tabs");
          var top = tabs ? tabs.getBoundingClientRect().bottom : 0;
          window.scrollBy(0, search.getBoundingClientRect().top - top - 8);
        }
        fit();
      }, 350);
    });
    // 跳到別的欄位才關；收起鍵盤（沒有下一個焦點）時列表保留
    search.addEventListener("blur", function (e) {
      var to = e.relatedTarget;
      if (to && !combo.contains(to)) close();
    });
    function outside(e) {
      if (!search.isConnected) { document.removeEventListener("pointerdown", outside, true); return; }
      if (!lb.hidden && !combo.contains(e.target)) close();
    }
    document.addEventListener("pointerdown", outside, true);
    if (window.visualViewport) window.visualViewport.addEventListener("resize", function () { if (!lb.hidden) fit(); });
  }

  // ---------- 整體 ----------
  function renumber() {
    var all = cards();
    all.forEach(function (li, k) {
      li.querySelector(".item-no").textContent = "產品 " + (k + 1);
      li.querySelector(".item-remove").setAttribute("aria-label", "刪除產品 " + (k + 1));
      li.querySelector(".item-remove").hidden = all.length === 1 && isEmpty(li);
    });
    var full = all.length >= MAX;
    addBtn.disabled = full;
    addBtn.textContent = full ? "已達 " + MAX + " 筆上限" : "＋ 新增一筆產品";
    countEl.textContent = all.length + "／" + MAX + " 筆";
  }
  function isEmpty(li) {
    return !li.querySelector(".item-code").value.trim() && !li.querySelector(".item-name").value.trim() &&
      !li.querySelector(".item-note").value.trim();
  }
  function changed() {
    renumber();
    if (opts.onChange) opts.onChange();
  }

  function getItems() {
    return cards().map(function (li) {
      var code = li.querySelector(".item-code").value.trim();
      return {
        code: code,
        name: li.querySelector(".item-name").value.trim(),
        note: li.querySelector(".item-note").value.trim(),
        fromMaster: Boolean(li.picked && code === li.picked),
      };
    });
  }
  function setItems(items) {
    list.replaceChildren();
    (items && items.length ? items : [{}]).slice(0, MAX).forEach(function (it) { list.appendChild(makeCard(it)); });
    renumber();
  }
  function reset() { setItems([]); }
  // 我最近申請過的品號（form.js 載入後傳進來）；每張卡片的提醒跟著更新
  function setRecent(map) {
    recent = map || {};
    cards().forEach(function (li) { li.updateSource(); });
  }

  // 檢查每一筆；錯誤寫在該欄下方。回傳 { items: 要送出的清單, count: 錯誤數, first: 第一個有錯的欄位 }
  function validate() {
    var errors = 0, first = null, seen = {};
    var all = cards();
    // 整筆都空白、而且不是唯一一筆：略過
    var filled = all.filter(function (li, k) { return !isEmpty(li) || all.length === 1; });
    function fail(li, which, text) {
      if (li.mode !== "manual") li.setMode("manual");   // 有錯的欄位要看得到
      var p = li.querySelector('.item-error[data-item="' + which + '"]');
      p.textContent = text;
      var input = li.querySelector(".item-" + which);
      input.classList.add("invalid");
      errors++;
      if (!first) first = input;
    }
    all.forEach(function (li) { clearErr(li, "code"); clearErr(li, "name"); });
    filled.forEach(function (li) {
      var no = all.indexOf(li) + 1;
      var code = li.querySelector(".item-code").value.trim();
      var name = li.querySelector(".item-name").value.trim();
      if (!code) fail(li, "code", "請填寫產品編碼，或用上方「搜尋產品」帶入。");
      else if (seen[code]) fail(li, "code", "與第 " + seen[code] + " 筆的產品編碼相同（大小寫視為不同）。");
      else seen[code] = no;
      if (!name) fail(li, "name", "請填寫品名或規格。");
    });
    var items = filled.map(function (li) {
      return {
        code: li.querySelector(".item-code").value.trim(),
        name: li.querySelector(".item-name").value.trim(),
        note: li.querySelector(".item-note").value.trim() || null,
      };
    });
    return { items: items, count: errors, first: first };
  }

  function init(listEl, addEl, countElement, options) {
    list = listEl;
    addBtn = addEl;
    countEl = countElement;
    opts = options || {};
    addBtn.addEventListener("click", function () {
      if (cards().length >= MAX) return;
      var li = makeCard();
      list.appendChild(li);
      changed();
      li.querySelector(".item-search").focus();
    });
    list.addEventListener("input", function () { renumber(); });
    setItems([]);
  }

  // 一張申請的品項（新申請有逐筆資料；舊申請依「品號/名稱」文字的第一個斜線拆開）
  function fromRequest(r) {
    var rows = r.request_items || r.item_list;
    if (rows && rows.length) {
      return rows.slice().sort(function (a, b) { return a.seq - b.seq; }).map(function (x) {
        return { code: x.code, name: x.name, note: x.note || "", fromMaster: Boolean(x.from_master) };
      });
    }
    return String(r.items || "").split("\n").map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
      var pos = l.indexOf("/");
      return pos === -1 ? { code: "", name: l } : { code: l.slice(0, pos).trim(), name: l.slice(pos + 1).trim() };
    });
  }

  window.ItemEditor = { init: init, getItems: getItems, setItems: setItems, reset: reset, validate: validate, setRecent: setRecent, fromRequest: fromRequest, MAX: MAX };
})();
