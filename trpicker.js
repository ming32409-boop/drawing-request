// 申請表的測試報告選擇器：像「搜尋產品」一樣用關鍵字找，並可依架體、管徑、尺寸、材質篩選。
// 同規格以最新一份為主（標「最新」），舊的一樣搜得到（標「2019 年版」）。點一下加入／移除，最多 10 份。
// 用法：TestReportPicker.init(容器, supabase client, 變更時呼叫)；getIds()、setIds(ids)、reset()
(function () {
  "use strict";
  var C = window.Common;
  var MAX = 10;
  var client, root, onChange, timer = null, seq = 0;
  var selected = [];   // { id, name, test_date, category }
  var els = {};

  function el(tag, cls, text) { return C.el(tag, cls, text); }
  function dateText(d) { return d ? String(d).slice(0, 10).replace(/-/g, ".") : ""; }
  function isSel(id) { return selected.some(function (s) { return s.id === id; }); }

  function select(label, key, hint) {
    var wrap = el("label", "trp-filter");
    wrap.appendChild(el("span", "trp-filter-label", label));
    var s = el("select", "trp-" + key);
    s.setAttribute("aria-label", hint || label);
    var o = el("option", "", "全部");
    o.value = "";
    s.appendChild(o);
    s.addEventListener("change", function () { search(); });
    wrap.appendChild(s);
    els[key] = s;
    return wrap;
  }

  function init(container, supabaseClient, changed) {
    client = supabaseClient;
    root = container;
    onChange = changed || function () {};
    root.replaceChildren();
    var box = el("div", "trp");
    var q = el("input", "trp-q");
    q.type = "text";
    q.setAttribute("inputmode", "search");
    q.setAttribute("enterkeyhint", "search");
    q.autocomplete = "off";
    q.placeholder = "搜尋：架體、管徑、尺寸、材質、年份（例如：支撐架 60.2 1.8x1.5）";
    q.setAttribute("aria-label", "搜尋測試報告");
    q.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(search, 250); });
    q.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); clearTimeout(timer); search(); } });
    els.q = q;
    box.appendChild(q);
    var filters = el("div", "trp-filters");
    filters.appendChild(select("架體", "category"));
    filters.appendChild(select("管徑", "dia"));
    filters.appendChild(select("尺寸（長×寬 m）", "size", "尺寸"));
    filters.appendChild(select("材質", "material"));
    box.appendChild(filters);
    els.count = el("p", "trp-count");
    els.count.setAttribute("aria-live", "polite");
    box.appendChild(els.count);
    els.results = el("ul", "trp-results");
    box.appendChild(els.results);
    els.selBox = el("div", "trp-selected");
    els.selTitle = el("p", "trp-sel-title");
    els.chips = el("ul", "trp-chips");
    els.selBox.appendChild(els.selTitle);
    els.selBox.appendChild(els.chips);
    box.appendChild(els.selBox);
    root.appendChild(box);
    renderSelected();
    loadFilters();
    search();
  }

  async function loadFilters() {
    var res = await client.rpc("test_report_filters");
    if (res.error || !res.data) return;
    var f = res.data;
    fill(els.category, f.categories || [], function (v) { return v; });
    fill(els.dia, f.dias || [], function (v) { return "φ" + v; });
    fill(els.size, f.sizes || [], function (v) { return v + " m"; });
    fill(els.material, f.materials || [], function (v) { return v; });
    function fill(s, list, label) {
      list.forEach(function (v) { var o = el("option", "", label(v)); o.value = String(v); s.appendChild(o); });
    }
  }

  async function search() {
    var my = ++seq;
    var args = { p_q: els.q.value.trim() || null, p_limit: 30 };
    if (els.category.value) args.p_category = els.category.value;
    if (els.dia.value) args.p_dia = Number(els.dia.value);
    if (els.size.value) args.p_size = els.size.value;
    if (els.material.value) args.p_material = els.material.value;
    els.count.textContent = "搜尋中…";
    var res = await client.rpc("search_test_reports", args);
    if (my !== seq) return;
    els.results.replaceChildren();
    if (res.error) { els.count.textContent = "無法搜尋：" + C.describeError(res.error); return; }
    var rows = res.data || [];
    els.count.textContent = rows.length ? "找到 " + rows.length + " 份" + (rows.length >= 30 ? "（最多顯示 30 份，可再加條件）" : "")
      : "找不到符合的報告，可以換個關鍵字，或寫在下方「其他測試報告」。";
    // 先列 6 份，其餘按「顯示更多」（不在清單裡再捲動，手機比較好滑）
    var FIRST = 6;
    rows.slice(0, FIRST).forEach(function (r) { els.results.appendChild(resultRow(r)); });
    if (rows.length > FIRST) {
      var li = el("li", "trp-more-row");
      var more = el("button", "secondary small trp-more", "顯示其餘 " + (rows.length - FIRST) + " 份");
      more.type = "button";
      more.addEventListener("click", function () {
        li.remove();
        rows.slice(FIRST).forEach(function (r) { els.results.appendChild(resultRow(r)); });
      });
      li.appendChild(more);
      els.results.appendChild(li);
    }
  }

  function resultRow(r) {
    var li = el("li");
    var b = el("button", "trp-result" + (r.is_latest ? "" : " is-old"));
    b.type = "button";
    b.dataset.id = String(r.id);
    b.setAttribute("aria-pressed", String(isSel(r.id)));
    var mark = el("span", "trp-mark");
    mark.setAttribute("aria-hidden", "true");
    b.appendChild(mark);
    var body = el("span", "trp-body");
    body.appendChild(el("span", "trp-name", r.name));
    var meta = el("span", "trp-meta");
    meta.appendChild(el("span", "trp-tag " + (r.is_latest ? "is-latest" : "is-old"), r.is_latest ? "最新" : (r.year ? r.year + " 年版" : "舊版")));
    var info = [r.category, dateText(r.test_date), r.source].filter(Boolean).join("・");
    if (info) meta.appendChild(el("span", "trp-info", info));
    body.appendChild(meta);
    b.appendChild(body);
    b.addEventListener("click", function () { toggle(r, b); });
    li.appendChild(b);
    return li;
  }

  function toggle(r, btn) {
    if (isSel(r.id)) selected = selected.filter(function (s) { return s.id !== r.id; });
    else {
      if (selected.length >= MAX) { els.count.textContent = "最多選 " + MAX + " 份。"; return; }
      selected.push({ id: r.id, name: r.name, test_date: r.test_date, category: r.category });
    }
    if (btn) btn.setAttribute("aria-pressed", String(isSel(r.id)));
    renderSelected();
    onChange();
  }

  function renderSelected() {
    els.chips.replaceChildren();
    els.selBox.hidden = !selected.length;
    els.selTitle.textContent = "已選 " + selected.length + " 份";
    selected.forEach(function (s) {
      var li = el("li", "trp-chip");
      li.appendChild(el("span", "trp-chip-name", s.name + (s.test_date ? "（" + dateText(s.test_date) + "）" : "")));
      var x = el("button", "trp-remove");
      x.type = "button";
      x.setAttribute("aria-label", "移除 " + s.name);
      x.textContent = "×";
      x.addEventListener("click", function () {
        selected = selected.filter(function (o) { return o.id !== s.id; });
        var b = els.results.querySelector('.trp-result[data-id="' + s.id + '"]');
        if (b) b.setAttribute("aria-pressed", "false");
        renderSelected();
        onChange();
      });
      li.appendChild(x);
      els.chips.appendChild(li);
    });
  }

  function getIds() { return selected.map(function (s) { return String(s.id); }); }

  // 草稿、複製重新申請：帶回已選的報告（只帶回還在清單裡的）
  async function setIds(ids) {
    var list = (ids || []).map(Number).filter(function (n) { return n > 0; });
    selected = [];
    if (list.length && client) {
      var res = await client.from("test_reports").select("id, name, test_date, category").in("id", list).eq("active", true);
      if (!res.error) selected = list.map(function (id) { return (res.data || []).find(function (x) { return x.id === id; }); }).filter(Boolean);
    }
    if (!els.chips) return;
    renderSelected();
    els.results.querySelectorAll(".trp-result").forEach(function (b) { b.setAttribute("aria-pressed", String(isSel(Number(b.dataset.id)))); });
  }

  function reset() {
    selected = [];
    if (!els.chips) return;
    els.q.value = "";
    ["category", "dia", "size", "material"].forEach(function (k) { els[k].value = ""; });
    renderSelected();
    search();
  }

  window.TestReportPicker = { init: init, getIds: getIds, setIds: setIds, reset: reset };
})();
