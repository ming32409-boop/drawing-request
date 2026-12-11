// 我的申請：列表、明細、簽核紀錄、撤回
(function () {
  "use strict";
  var C = window.Common;
  var LIMIT = 50;
  var ctx, listEl, msgEl, refreshBtn;

  var REQUEST_FIELDS = [
    "id", "doc_no", "created_at", "status", "is_external",
    "department_id", "department_other", "data_types", "items", "purpose", "purpose_other",
    "formats", "format_other", "need_date", "external_note",
    "stage1_result", "stage1_reason", "stage2_result", "stage2_reason",
    "delivery_method", "delivery_method_other", "delivery_note", "delivered_at", "claimed_at",
    "claimed_by_profile:profiles!requests_claimed_by_fkey(display_name)",
    "request_items(seq, code, name, note, from_master)", "test_report_other", "material_note", "request_test_reports(report_id, category, name, source, test_date)",
    "stage1_by_profile:profiles!requests_stage1_by_fkey(display_name)",
    "stage2_by_profile:profiles!requests_stage2_by_fkey(display_name)",
    // 部門主管的名字：還沒簽時顯示「待簽核（王小明）」，讓申請人知道在等誰
    "department:departments(name, manager:profiles!departments_manager_id_fkey(display_name))",
  ].join(", ");

  // ---------- 新進度（這台手機上記住每張單上次看到的狀態） ----------
  // 狀態和上次看到的不同（主管核准、駁回、已發放…；自己撤回不算）就是「有新進度」，
  // 分頁與 App 圖示角標顯示件數；打開「我的申請」看過就清掉。
  // 第一次使用時，現有的單都當作看過；之後新送出的單，以「申請主管簽核中」為起點。
  var FIRST_STATUS = "申請主管簽核中";
  function seenKey() { return "mine-seen:" + ctx.profile.id; }
  function updatedDocs(rows) {
    var seen = C.store.get(seenKey());
    if (!seen) { markSeen(rows); return {}; }
    var out = {};
    rows.forEach(function (r) {
      if (r.status !== "已撤回" && r.status !== (seen[r.doc_no] || FIRST_STATUS)) out[r.doc_no] = true;
    });
    return out;
  }
  function markSeen(rows) {
    var map = {};
    rows.forEach(function (r) { map[r.doc_no] = r.status; });
    C.store.set(seenKey(), map);
  }
  // 不在「我的申請」分頁時：只查單號與狀態，算出有幾張有新進度
  async function checkUpdates() {
    if (!ctx || !ctx.profile.active) return;
    var res = await ctx.client.from("requests").select("doc_no, status")
      .eq("applicant_id", ctx.profile.id)
      .order("created_at", { ascending: false }).limit(LIMIT);
    if (res.error) return;
    C.setTabCount("mine", Object.keys(updatedDocs(res.data)).length);
  }

  function row(dl, label, value) {
    if (value === null || value === undefined || value === "") return;
    dl.appendChild(C.el("dt", null, label));
    dl.appendChild(C.el("dd", null, value));
  }

  function withOther(value, other) {
    return other ? value + "（" + other + "）" : value;
  }

  // 結果後面加上簽核人：「已核准（王小明）」；查詢頁的資料沒有簽核人時只寫結果
  function withSigner(result, who, reason) {
    var name = who && who.display_name;
    return result + (name && (result === "已核准" || result === "已駁回") ? "（" + name + "）" : "") + (reason ? "：" + reason : "");
  }
  // 部門主管欄：還沒簽時寫出在等哪位主管
  function stage1Text(r) {
    var mgr = r.department && r.department.manager && r.department.manager.display_name;
    if (r.stage1_result === "待簽核" && r.status === "申請主管簽核中") return "待簽核" + (mgr ? "（" + mgr + "）" : "");
    return withSigner(r.stage1_result, r.stage1_by_profile, r.stage1_reason);
  }
  // 核發主管欄：還沒輪到時寫「等部門主管核准」；部門主管駁回或已撤回時不顯示這一欄
  function stage2Text(r) {
    if (r.stage2_result !== "待第一關簽核") return withSigner(r.stage2_result, r.stage2_by_profile, r.stage2_reason);
    return r.status === "已駁回" || r.status === "已撤回" ? "" : "等部門主管核准";
  }

  function formatsText(r) {
    return r.formats.map(function (f) { return f === "其他" && r.format_other ? "其他（" + r.format_other + "）" : f; }).join("、");
  }

  async function loadEvents(r, box) {
    box.replaceChildren(C.el("p", "muted", "載入簽核紀錄…"));
    var res = await ctx.client.from("request_events")
      .select("action, stage, note, created_at, actor:profiles!request_events_actor_id_fkey(display_name)")
      .eq("request_id", r.id).order("id", { ascending: true });
    box.replaceChildren();
    if (res.error) {
      box.appendChild(C.el("p", "muted", "無法載入簽核紀錄：" + C.describeError(res.error)));
      return;
    }
    var ol = C.el("ol", "timeline");
    res.data.forEach(function (ev) {
      // 關卡用和進度條一樣的名稱
      var stage = ev.stage === 1 ? "部門主管" : ev.stage === 2 ? "核發主管" : ev.stage === 3 ? "文管" : "";
      var li = C.el("li");
      li.appendChild(C.el("span", "t-time", C.formatTime(ev.created_at)));
      var who = ev.actor ? ev.actor.display_name : "";
      li.appendChild(C.el("span", "t-what", (stage ? stage + " " : "") + ev.action + (who ? "｜" + who : "")));
      if (ev.note) li.appendChild(C.el("span", ev.action === "駁回" ? "t-note reject" : "t-note", ev.note));
      ol.appendChild(li);
    });
    box.appendChild(ol);
  }

  async function withdraw(r, btn) {
    if (!(await C.confirm({ title: "撤回申請 " + r.doc_no + "？", body: "撤回後不能復原；需要的話可以複製內容重新申請。", ok: "撤回", danger: true }))) return;
    btn.disabled = true;
    var res = await ctx.client.rpc("withdraw_request", { p_request_id: r.id });
    if (res.error) {
      btn.disabled = false;
      C.showMessage(msgEl, "error", C.describeError(res.error));
      return;
    }
    C.showMessage(msgEl, "success", "已撤回 " + r.doc_no + "。");
    load();
  }

  // 進度條：送出 → 部門主管 → 核發主管 → 文管發放
  function progress(r) {
    var withdrawn = r.status === "已撤回";
    var s1 = r.stage1_result === "已核准" || r.stage1_result === "免簽" ? "done"
      : r.stage1_result === "已駁回" ? "rejected" : withdrawn ? "todo" : "current";
    var s2 = r.stage2_result === "已核准" ? "done"
      : r.stage2_result === "已駁回" ? "rejected" : r.stage2_result === "待簽核" ? "current" : "todo";
    var s3 = r.status === "已發放結案" ? "done" : r.status === "待文管發放" ? "current" : "todo";
    var steps = [
      ["送出", "done"],
      [r.stage1_result === "免簽" ? "主管免簽" : "部門主管", s1],
      ["核發主管", s2],
      ["文管發放", s3],
    ];
    var words = { done: "已完成", current: "進行中", todo: "尚未開始", rejected: "已駁回" };
    var ol = C.el("ol", "progress" + (r.status === "已發放結案" ? " is-closed" : ""));   // 已結案：整條改綠色，藍色只留給進行中
    ol.setAttribute("aria-label", "進度：" + steps.map(function (s) { return s[0] + words[s[1]]; }).join("，"));
    steps.forEach(function (s) { ol.appendChild(C.el("li", s[1], s[0])); });
    return ol;
  }

  // 申請單卡片。opts.readonly：不顯示撤回、複製（查詢頁用）；opts.showApplicant：顯示申請人與部門
  function renderItem(r, opts) {
    opts = opts || {};
    var li = C.el("li", "request-item");
    li.dataset.doc = r.doc_no;
    li.dataset.status = r.status;
    var head = C.el("button", "item-head");
    head.type = "button";
    head.setAttribute("aria-expanded", "false");
    var top = C.el("div", "item-top");
    top.appendChild(C.el("span", "doc-no", r.doc_no));
    var flags = C.flags(r);
    if (opts.updated) {
      flags = flags || C.el("span", "item-flags");
      flags.insertBefore(C.el("span", "badge new-badge", "有新進度"), flags.firstChild);
      li.classList.add("is-updated");
    }
    if (flags) top.appendChild(flags);
    top.appendChild(C.el("span", "badge status " + (C.STATUS_CLASS[r.status] || ""), C.statusLabel(r.status)));
    head.appendChild(top);
    head.appendChild(C.el("p", "item-summary", C.itemsSummary(r)));
    var metaRow = C.el("div", "item-meta-row");
    var who = opts.showApplicant && r.applicant
      ? r.applicant.display_name + "（" + (r.department ? r.department.name : "") + "）・" : "";
    var meta = C.el("p", "item-meta", who + r.data_types.join("、") + "・");
    meta.appendChild(C.el("span", "item-time", C.formatTime(r.created_at)));   // 日期和時間不拆成兩行
    metaRow.appendChild(meta);
    var chev = C.el("span", "chev");
    chev.setAttribute("aria-hidden", "true");
    metaRow.appendChild(chev);
    head.appendChild(metaRow);
    head.appendChild(progress(r));
    // 文管已認領：讓申請人知道有人在備檔
    if (r.status === "待文管發放" && r.claimed_by_profile) {
      head.appendChild(C.el("p", "claim-note", "文管 " + r.claimed_by_profile.display_name + " 正在備檔" +
        (r.claimed_at ? "（" + C.formatTime(r.claimed_at).slice(5) + " 開始）" : "")));
    }
    li.appendChild(head);

    var detail = C.el("div", "item-detail");
    detail.hidden = true;
    var dl = C.el("dl", "detail");
    // 單號＋複製（回報問題、跟文管溝通時常要貼單號）
    dl.appendChild(C.el("dt", null, "單號"));
    var docDd = C.el("dd", "doc-row");
    docDd.appendChild(C.el("span", "doc-no", r.doc_no));
    docDd.appendChild(C.copyButton(r.doc_no, "複製"));
    dl.appendChild(docDd);
    if (opts.showApplicant && r.applicant) row(dl, "申請人", r.applicant.display_name);
    row(dl, "所屬部門", withOther(r.department ? r.department.name : "", r.department_other));
    row(dl, "申請資料別", r.data_types.join("、"));
    row(dl, "申請用途", withOther(r.purpose, r.purpose_other));
    row(dl, "需求格式", formatsText(r));
    row(dl, "需要日期", C.dateText(r.need_date));
    row(dl, "外發對象／備註", r.external_note);
    row(dl, "部門主管", stage1Text(r));
    row(dl, "核發主管", stage2Text(r));
    if (r.delivered_at) {
      row(dl, "發放方式", withOther(r.delivery_method, r.delivery_method_other));
      if (r.delivery_note) {
        // 連結／備註：網址可以直接點開
        dl.appendChild(C.el("dt", null, "連結／備註"));
        var dd = C.el("dd", "delivery-note");
        dd.appendChild(C.linkify(r.delivery_note));
        // 有網址就複製網址，否則複製整段備註
        var url = (String(r.delivery_note).match(/https?:\/\/[^\s<>"'，。、）]+/) || [])[0];
        dd.appendChild(C.copyButton(url || r.delivery_note, url ? "複製連結" : "複製"));
        dl.appendChild(dd);
      }
      row(dl, "發放時間", C.formatTime(r.delivered_at));
    }
    detail.appendChild(dl);
    detail.appendChild(C.itemTable(r));
    detail.appendChild(C.materialBlock(r));
    detail.appendChild(C.testReportBlock(r));
    var events = C.el("div", "events");
    detail.appendChild(events);
    if (!opts.readonly && r.status === "申請主管簽核中" && r.stage1_result === "待簽核") {
      var wbtn = C.el("button", "danger", "撤回申請");
      wbtn.type = "button";
      wbtn.addEventListener("click", function () { withdraw(r, wbtn); });
      detail.appendChild(wbtn);
    }
    // 被駁回或已撤回的申請：把內容帶回表單，修改後送出成為新的申請
    if (!opts.readonly && (r.status === "已駁回" || r.status === "已撤回") && ctx.onCopy) {
      var cbtn = C.el("button", "secondary copy-request", "複製內容重新申請");
      cbtn.type = "button";
      cbtn.addEventListener("click", function () { ctx.onCopy(r); });
      detail.appendChild(cbtn);
    }
    li.appendChild(detail);

    var loaded = false;
    head.addEventListener("click", function () {
      detail.hidden = !detail.hidden;
      head.setAttribute("aria-expanded", String(!detail.hidden));
      if (!detail.hidden && !loaded) { loaded = true; loadEvents(r, events); }
    });
    return li;
  }

  async function load() {
    refreshBtn.disabled = true;
    // 第一次載入（清單是空的）：先放骨架；上次的空狀態或錯誤先收起來
    if (!listEl.children.length) {
      C.clearLoadMessage(msgEl);
      C.listLoading(listEl, true);
    }
    try {
      var res = await ctx.client.from("requests").select(REQUEST_FIELDS)
        .eq("applicant_id", ctx.profile.id)
        .order("created_at", { ascending: false }).limit(LIMIT);
      if (res.error) { C.showRetry(msgEl, "無法載入：" + C.describeError(res.error), load); return; }
      listEl.replaceChildren();
      var updated = updatedDocs(res.data);
      markSeen(res.data);
      C.setTabCount("mine", 0);
      if (!res.data.length) { C.showEmpty(msgEl, "還沒有申請紀錄", "送出申請後，簽核進度會顯示在這裡。", { text: "填寫申請", href: "#new" }); return; }
      C.clearLoadMessage(msgEl);
      res.data.forEach(function (r) { listEl.appendChild(renderItem(r, { updated: updated[r.doc_no] })); });
      // 5 張以上才出現狀態篩選；要跳到某張單時先回到「全部」
      filterEl.hidden = res.data.length < 5;
      if (filterEl.hidden || (C.pendingDoc && C.pendingDoc.tab === "mine")) filter = "";
      applyFilter();
      C.revealDoc("mine", listEl, msgEl);
    } catch (err) {
      C.showRetry(msgEl, "無法載入：" + C.describeError(err), load);
    } finally {
      C.listLoading(listEl, false);
      refreshBtn.disabled = false;
    }
  }

  // 狀態篩選：只在畫面上隱藏，不重新讀取
  var FILTER_GROUPS = {
    "進行中": ["申請主管簽核中", "核發主管簽核中", "待文管發放"],
    "已發放結案": ["已發放結案"],
    "已駁回": ["已駁回"],
  };
  var filter = "", filterEl = null, filterEmpty = null;
  function applyFilter() {
    var shown = 0, group = FILTER_GROUPS[filter];
    filterEl.querySelectorAll("button").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.status === filter)); });
    Array.prototype.forEach.call(listEl.children, function (li) {
      li.hidden = !!group && group.indexOf(li.dataset.status) < 0;
      if (!li.hidden) shown++;
    });
    filterEmpty.hidden = !listEl.children.length || shown > 0;
  }

  function init(context) {
    ctx = context;
    listEl = document.getElementById("mine-list");
    msgEl = document.getElementById("mine-message");
    refreshBtn = document.getElementById("mine-refresh");
    refreshBtn.addEventListener("click", function () { C.hideMessage(msgEl); load(); });
    filterEl = document.getElementById("mine-filter");
    filterEmpty = document.getElementById("mine-filter-empty");
    filterEl.querySelectorAll("button").forEach(function (b) {
      b.addEventListener("click", function () { filter = b.dataset.status; applyFilter(); });
    });
    if (location.hash !== "#mine") checkUpdates();
  }

  window.MyRequests = { init: init, load: load, checkUpdates: checkUpdates, renderCard: renderItem };
})();
