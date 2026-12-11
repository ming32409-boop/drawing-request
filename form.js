// 新增申請表單
(function () {
  "use strict";
  var C = window.Common;
  var EXTERNAL_PURPOSES = ["提供給客戶", "廠商詢價或發包"];

  var form, deptSelect, deptOther, purposeSelect, purposeOther, formatOther,
      externalNote, sourceNote, needDate, submitBtn, msg, prefillNote, draftTimer, ctx;
  var trField, trList, trOther, itemsField;   // 測試報告（選擇器在 trpicker.js）
  var materialField, materialNote;                                // 材質證明需求
  var Items = window.ItemEditor;

  // ---------- 草稿與上次的部門：只存在這台手機上，依登入帳號分開 ----------
  function draftKey() { return "drawing-request.draft." + ctx.profile.id; }
  function deptKey() { return "drawing-request.last-dept." + ctx.profile.id; }

  function snapshot() {
    return {
      department: deptSelect.value, department_other: deptOther.value,
      data_types: checked("data_types"), items: Items.getItems(),
      test_reports: window.TestReportPicker.getIds(), test_report_other: trOther.value, material_note: materialNote.value,
      purpose: purposeSelect.value, purpose_other: purposeOther.value,
      formats: checked("formats"), format_other: formatOther.value,
      need_date: needDate.value, external_note: form.elements.external_note.value,
    };
  }
  // 只有部門被自動帶入、其他都沒填：不算草稿
  function isBlank(d) {
    var noItems = !Array.isArray(d.items) || d.items.every(function (x) { return !x.code && !x.name && !x.note; });
    return !d.data_types.length && noItems && !d.purpose && !d.formats.length && !(d.test_reports || []).length &&
      !d.need_date && !d.external_note.trim();
  }
  function saveDraft() {
    var d = snapshot();
    if (isBlank(d)) { C.store.remove(draftKey()); return; }
    d.saved_at = new Date().toISOString();
    C.store.set(draftKey(), d);
  }
  // ---------- 需要日期：快速選（明天／3 天後／1 週後／2 週後／不指定） ----------
  function plusDays(n) {
    var t = C.todayTaipei().split("-").map(Number);
    return new Date(Date.UTC(t[0], t[1] - 1, t[2] + n)).toISOString().slice(0, 10);
  }
  function markDateChips() {
    Array.prototype.forEach.call(document.querySelectorAll("#need-date-chips [data-days]"), function (b) {
      var d = b.getAttribute("data-days");
      b.setAttribute("aria-pressed", String(d === "" ? !needDate.value : needDate.value === plusDays(Number(d))));
    });
  }

  // ---------- 還有幾項必填（貼在畫面下方，送出鍵出現時就停在它上面） ----------
  function missingRequired() {
    var m = [];
    if (!deptSelect.value || (!deptOther.hidden && !deptOther.value.trim())) m.push("department");
    if (!checked("data_types").length) m.push("data_types");
    if (!itemsField.hidden && !Items.getItems().some(function (x) { return x.code && x.name; })) m.push("items");
    if (!materialField.hidden && !materialNote.value.trim()) m.push("material_note");
    if (!trField.hidden && !window.TestReportPicker.getIds().length && !trOther.value.trim()) m.push("test_reports");
    if (!purposeSelect.value || (!purposeOther.hidden && !purposeOther.value.trim())) m.push("purpose");
    var f = checked("formats");
    if (!f.length || (!formatOther.hidden && !formatOther.value.trim())) m.push("formats");
    if (noteRequired() && !form.elements.external_note.value.trim()) m.push("external_note");
    // 依畫面上的順序
    return m.sort(function (a, b) {
      var ea = form.querySelector('.field-error[data-for="' + a + '"]'), eb = form.querySelector('.field-error[data-for="' + b + '"]');
      return ea && eb && (ea.compareDocumentPosition(eb) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
    });
  }
  function updateReqBar() {
    var bar = document.getElementById("req-bar");
    if (!bar) return;
    var m = missingRequired();
    bar.hidden = !m.length;
    if (!m.length) return;
    document.getElementById("req-bar-text").textContent = "還有 " + m.length + " 項必填";
    var go = document.getElementById("req-bar-go");
    go.textContent = "跳至：" + FIELD_NAMES[m[0]] + " ↓";   // 只跳到欄位，不是送出
    go.dataset.for = m[0];
  }

  function scheduleSave() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 400);
  }
  function setChecks(name, values) {
    Array.prototype.forEach.call(form.querySelectorAll('input[name="' + name + '"]'), function (i) {
      i.checked = (values || []).indexOf(i.value) !== -1;
    });
  }
  function hasDept(id) {
    return ctx.departments.some(function (d) { return String(d.id) === String(id); });
  }
  // 帶入上次送出時選的部門
  function applyLastDept() {
    var last = C.store.get(deptKey());
    if (!last || !hasDept(last.id)) return;
    deptSelect.value = String(last.id);
    updateOthers();
    deptOther.value = last.other || "";
  }
  function applyDraft(d) {
    deptSelect.value = hasDept(d.department) ? String(d.department) : "";
    setChecks("data_types", d.data_types);
    setChecks("formats", d.formats);
    window.TestReportPicker.setIds(d.test_reports || []);
    trOther.value = d.test_report_other || "";
    materialNote.value = d.material_note || "";
    // 舊版草稿的品號是一整段文字
    Items.setItems(Array.isArray(d.items) ? d.items : Items.fromRequest({ items: d.items || "" }));
    purposeSelect.value = d.purpose || "";
    updateOthers();
    deptOther.value = d.department_other || "";
    purposeOther.value = d.purpose_other || "";
    formatOther.value = d.format_other || "";
    needDate.value = d.need_date && d.need_date >= C.todayTaipei() ? d.need_date : "";
    form.elements.external_note.value = d.external_note || "";
  }
  // 清空表單（保留上次的部門），並刪掉草稿
  function clearForm() {
    form.reset();
    ["department", "data_types", "material_note", "test_reports", "items", "purpose", "formats", "need_date", "external_note"].forEach(function (k) { setError(k, ""); });
    Items.reset();
    window.TestReportPicker.reset();
    prefillNote.hidden = true;
    C.store.remove(draftKey());
    setDefaults();
    updateOthers();
    applyLastDept();
  }
  // 開啟頁面時：有沒送出的草稿就還原，並告訴使用者可以清除
  function restoreDraft() {
    var d = C.store.get(draftKey());
    if (!d || isBlank(d)) { applyLastDept(); return; }
    applyDraft(d);
    var when = d.saved_at ? C.formatTime(d.saved_at) : "";
    prefillNote.className = "message info prefill-note";
    prefillNote.replaceChildren();
    prefillNote.appendChild(C.el("span", "message-text", "已還原上次還沒送出的內容" + (when ? "（" + when + "）" : "") + "。"));
    var clear = C.el("button", "message-link", "清除重填");
    clear.type = "button";
    clear.id = "draft-clear";
    clear.addEventListener("click", function () { clearForm(); deptSelect.focus(); });
    prefillNote.appendChild(clear);
    prefillNote.hidden = false;
  }

  function checked(name) {
    return Array.prototype.slice.call(form.querySelectorAll('input[name="' + name + '"]:checked'))
      .map(function (i) { return i.value; });
  }

  function selectedDeptName() {
    var opt = deptSelect.options[deptSelect.selectedIndex];
    return opt && opt.value ? opt.textContent : "";
  }

  function setError(name, text) {
    var p = form.querySelector('.field-error[data-for="' + name + '"]');
    if (p) p.textContent = text || "";
    var input = form.elements[name];
    if (input && input.classList) input.classList.toggle("invalid", Boolean(text));
  }

  // 依選項顯示或隱藏「其他」說明欄與外部用途提示
  function updateOthers() {
    deptOther.hidden = selectedDeptName() !== "其他";
    purposeOther.hidden = purposeSelect.value !== "其他";
    formatOther.hidden = checked("formats").indexOf("其他") === -1;
    externalNote.hidden = EXTERNAL_PURPOSES.indexOf(purposeSelect.value) === -1;
    sourceNote.hidden = checked("formats").indexOf("3D 原始檔") === -1;
    // 外部用途或 3D 原始檔：「預計外發對象／原因」變必填
    var needNote = noteRequired();
    document.getElementById("note-req").hidden = !needNote;
    document.getElementById("note-hint").hidden = !needNote;
    document.getElementById("note-label").textContent = needNote ? "預計外發對象／原因" : "預計外發對象／備註說明";
    document.getElementById("extra-optional").hidden = needNote;
    form.elements.external_note.setAttribute("aria-required", needNote ? "true" : "false");
    // 測試報告：勾了才出現；只申請測試報告時不用填產品明細
    var types = checked("data_types");
    trField.hidden = types.indexOf("測試報告") === -1;
    materialField.hidden = types.indexOf("材質證明") === -1;
    // 圖面、樣品要填產品明細；只申請材質證明、測試報告時用文字說明，不用填產品
    itemsField.hidden = types.length > 0 && !types.some(function (t) { return t === "圖面" || t === "樣品"; });
    var fw = document.getElementById("format-warn"), warn = formatWarning();
    fw.hidden = !warn;
    fw.textContent = warn;
    markDateChips();
    updateReqBar();
  }



  var FIELD_NAMES = {
    department: "所屬部門", data_types: "申請資料別", material_note: "材質證明說明", test_reports: "測試報告",
    items: "產品明細", purpose: "申請用途", formats: "需求格式", need_date: "需要日期", external_note: "預計外發對象／原因",
  };

  // 我 30 天內申請過的品號（撤回、駁回的不算），讓產品卡片提醒「申請過了」
  async function loadRecent() {
    try {
      var since = new Date(Date.now() - 30 * 86400000).toISOString();
      var res = await ctx.client.from("requests").select("doc_no, created_at, status, request_items(code)")
        .eq("applicant_id", ctx.profile.id).gte("created_at", since)
        .order("created_at", { ascending: false }).limit(200);
      if (res.error || !res.data) return;
      var map = {};
      res.data.forEach(function (r) {
        if (r.status === "已撤回" || r.status === "已駁回") return;
        (r.request_items || []).forEach(function (it) {
          if (it.code && !map[it.code]) map[it.code] = { doc: r.doc_no, at: r.created_at, status: r.status };
        });
      });
      Items.setRecent(map);
    } catch (e) { /* 提醒而已，載不到就算了 */ }
  }

  // 送出失敗時：列出每個要修正的欄位，點了直接跳過去
  function fieldTarget(key, firstItem) {
    if (key === "items" && firstItem) return firstItem;
    if (key === "items") {
      var vis = Array.prototype.find.call(form.querySelectorAll("#item-list .item-search, #item-list .item-code"), function (i) { return i.offsetParent; });
      if (vis) return vis;
    }
    var el = form.elements[key];
    if (el && el.length !== undefined && !el.tagName) el = el[0];   // 一組勾選框：跳到第一個
    if (key === "test_reports" && !(el && el.offsetParent)) el = form.querySelector("#test-report-field input, #test_report_other");
    return el || form.querySelector('.field-error[data-for="' + key + '"]');
  }
  function jumpTo(target) {
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
  }
  function showErrorSummary(errors, firstItem) {
    var keys = Object.keys(errors);
    C.showMessage(msg, "error", "");
    var box = C.el("div", "error-summary-box");   // 標題和清單上下排（.message 本身是橫排：圖示＋內容）
    box.appendChild(C.el("p", "error-summary-title", "還有 " + keys.length + " 個地方要修正："));
    var ul = C.el("ul", "error-summary");
    keys.forEach(function (k) {
      var li = C.el("li");
      li.dataset.for = k;
      var b = C.el("button", "error-jump", FIELD_NAMES[k] || k);
      b.type = "button";
      b.addEventListener("click", function () { jumpTo(fieldTarget(k, firstItem)); });
      li.appendChild(b);
      li.appendChild(C.el("span", "error-why", errors[k]));
      ul.appendChild(li);
    });
    box.appendChild(ul);
    msg.appendChild(box);
  }
  // 改好一個欄位，就把它從清單拿掉；全部改好清單就收起來
  function pruneErrorSummary() {
    if (!msg.classList.contains("error")) return;
    var ul = msg.querySelector(".error-summary");
    if (!ul) { C.hideMessage(msg); return; }
    Array.prototype.forEach.call(ul.querySelectorAll("li"), function (li) {
      var p = form.querySelector('.field-error[data-for="' + li.dataset.for + '"]');
      if (p && !p.textContent) li.remove();
    });
    var n = ul.children.length;
    if (!n) { C.hideMessage(msg); return; }
    msg.querySelector(".error-summary-title").textContent = "還有 " + n + " 個地方要修正：";
  }

  // 外部用途或 3D 原始檔：送出前把重點列出來再確認一次
  function confirmSummary(d) {
    var lines = [];
    var purpose = d.p_purpose === "其他" ? d.p_purpose_other : d.p_purpose;
    lines.push("用途：" + purpose + (EXTERNAL_PURPOSES.indexOf(d.p_purpose) !== -1 ? "（外部）" : ""));
    lines.push("格式：" + d.p_formats.map(function (f) { return f === "其他" ? d.p_format_other : f; }).join("、"));
    lines.push("資料別：" + d.p_data_types.join("、"));
    if (d.p_item_list.length) {
      var shown = d.p_item_list.slice(0, 3).map(function (it) { return it.code; }).join("、");
      lines.push("產品：" + shown + (d.p_item_list.length > 3 ? " 等 " + d.p_item_list.length + " 筆" : ""));
    }
    lines.push("給誰／原因：" + d.p_external_note);
    return C.confirm({
      title: d.p_formats.indexOf("3D 原始檔") !== -1 ? "要申請 3D 原始檔，確認送出？" : "資料要給公司以外的人，確認送出？",
      body: lines.join("\n") + "\n\n主管審核時會特別看這幾項。",
      ok: "確認送出", cancel: "回去修改",
    });
  }

  // 依資料別檢查格式：只提醒，不擋送出。
  // 圖面：格式不限；樣品：只有紙本或實體；材質證明、測試報告：2D PDF 或紙本或實體。「其他」由使用者自己說明，不檢查。
  var FORMATS_BY_TYPE = {
    "樣品": ["紙本或實體"],
    "材質證明": ["2D PDF", "紙本或實體"],
    "測試報告": ["2D PDF", "紙本或實體"],
  };
  function formatWarning() {
    var types = checked("data_types"), formats = checked("formats");
    if (!types.length || !formats.length || (types.indexOf("圖面") !== -1 && types.indexOf("樣品") === -1)) return "";
    var lines = [];
    if (types.indexOf("圖面") === -1) {
      var allowed = {};
      types.forEach(function (t) { (FORMATS_BY_TYPE[t] || []).forEach(function (f) { allowed[f] = true; }); });
      var extra = formats.filter(function (f) { return f !== "其他" && !allowed[f]; });
      if (extra.length) {
        var why = [];
        if (types.indexOf("樣品") !== -1) why.push("樣品只提供紙本或實體");
        if (types.indexOf("材質證明") !== -1 || types.indexOf("測試報告") !== -1) {
          why.push(types.filter(function (t) { return t === "材質證明" || t === "測試報告"; }).join("、") + "只提供 2D PDF 或紙本或實體");
        }
        lines.push("「" + extra.join("、") + "」用不到：" + why.join("；") + "。");
      }
    }
    if (types.indexOf("樣品") !== -1 && formats.indexOf("紙本或實體") === -1) lines.push("申請樣品記得勾「紙本或實體」。");
    return lines.length ? lines.join("") + "（只是提醒，照樣可以送出）" : "";
  }

  function noteRequired() {
    return EXTERNAL_PURPOSES.indexOf(purposeSelect.value) !== -1 || checked("formats").indexOf("3D 原始檔") !== -1;
  }

  function readAndValidate() {
    var d = {
      p_department_id: deptSelect.value ? Number(deptSelect.value) : null,
      p_department_other: deptOther.hidden ? null : deptOther.value.trim(),
      p_data_types: checked("data_types"),
      p_item_list: [],
      p_purpose: purposeSelect.value,
      p_purpose_other: purposeOther.hidden ? null : purposeOther.value.trim(),
      p_formats: checked("formats"),
      p_format_other: formatOther.hidden ? null : formatOther.value.trim(),
      p_need_date: needDate.value || null,
      p_external_note: form.elements.external_note.value.trim() || null,
    };
    var e = {};
    if (!d.p_department_id) e.department = "請選擇所屬部門。";
    else if (!deptOther.hidden && !d.p_department_other) e.department = "選「其他」時請填寫部門名稱。";
    if (!d.p_data_types.length) e.data_types = "請至少選擇一種申請資料別。";
    var items = itemsField.hidden ? { items: [], count: 0, first: null } : Items.validate();
    d.p_item_list = items.items;
    if (!itemsField.hidden) {
      if (!items.items.length) e.items = "請至少填寫 1 筆產品。";
      else if (items.count) e.items = "產品明細有 " + items.count + " 個地方要修正（見各筆紅字）。";
    }
    if (!materialField.hidden) {
      d.p_material_note = materialNote.value.trim() || null;
      if (!d.p_material_note) e.material_note = "請說明需要哪一種材質證明，例如：平面調整座材質證明。";
    }
    if (!trField.hidden) {
      d.p_test_reports = window.TestReportPicker.getIds().map(Number);
      d.p_test_report_other = trOther.value.trim() || null;
      if (!d.p_test_reports.length && !d.p_test_report_other) e.test_reports = "請選擇要哪一份測試報告，清單沒有的請寫在「其他」。";
    }
    if (!d.p_purpose) e.purpose = "請選擇申請用途。";
    else if (!purposeOther.hidden && !d.p_purpose_other) e.purpose = "選「其他」時請說明用途。";
    if (!d.p_formats.length) e.formats = "請至少選擇一種需求格式。";
    else if (!formatOther.hidden && !d.p_format_other) e.formats = "選「其他」時請說明格式。";
    if (d.p_need_date && d.p_need_date < C.todayTaipei()) e.need_date = "需要日期不能早於今天。";
    if (noteRequired() && !d.p_external_note) e.external_note = "外部用途或 3D 原始檔，請寫明給誰、為什麼需要。";

    ["department", "data_types", "material_note", "test_reports", "items", "purpose", "formats", "need_date", "external_note"].forEach(function (k) {
      setError(k, e[k]);
    });
    return { data: d, errors: e, firstItem: items.first };
  }

  async function onSubmit(event) {
    event.preventDefault();
    C.hideMessage(msg);
    var r = readAndValidate();
    var first = Object.keys(r.errors)[0];
    if (first) {
      showErrorSummary(r.errors, r.firstItem);
      var target = first === "items" && r.firstItem ? r.firstItem : form.querySelector('.field-error[data-for="' + first + '"]');
      if (target) target.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (noteRequired() && !(await confirmSummary(r.data))) return;
    var sent = false;
    submitBtn.disabled = true;
    submitBtn.textContent = "送出中…";
    try {
      var res = await ctx.client.rpc("submit_request_items", r.data);
      if (res.error) {
        C.showMessage(msg, "error", C.describeError(res.error));
        return;
      }
      var docNo = res.data;
      C.triggerNotify();
      C.store.set(deptKey(), { id: r.data.p_department_id, other: r.data.p_department_other || "" });
      clearTimeout(draftTimer);
      C.store.remove(draftKey());
      form.reset();
      setDefaults();
      updateOthers();
      applyLastDept();
      Items.reset();
      window.TestReportPicker.reset();
      prefillNote.hidden = true;
      C.showMessage(msg, "success", "");
      var text = document.createElement("span");
      text.className = "message-text";
      text.appendChild(document.createTextNode("已送出申請，單號 "));
      var no = document.createElement("strong");
      no.className = "nowrap";
      no.textContent = docNo;
      text.appendChild(no);
      text.appendChild(document.createTextNode("。主管會收到 LINE 通知。"));
      msg.appendChild(text);
      msg.appendChild(C.copyButton(docNo, "複製單號"));
      var link = document.createElement("a");
      link.href = "#mine";
      link.className = "message-link";
      link.textContent = "查看進度";
      msg.appendChild(link);
      // 送出成功：紙飛機飛出、按鈕短暫顯示「已送出」
      sent = true;
      submitBtn.textContent = "已送出";
      submitBtn.classList.add("is-sent");
      setTimeout(function () {
        submitBtn.classList.remove("is-sent");
        submitBtn.textContent = "送出申請";
      }, 1800);
      if (ctx.onSubmitted) ctx.onSubmitted(docNo);
      loadRecent();
    } catch (err) {
      C.showMessage(msg, "error", C.describeError(err));
    } finally {
      submitBtn.disabled = false;
      if (!sent) submitBtn.textContent = "送出申請";
    }
  }

  function setDefaults() {
    needDate.min = C.todayTaipei();
  }


  // 把一張舊申請的內容帶入表單（複製內容重新申請）。送出後會是一張新的申請。
  function prefill(r) {
    form.reset();
    ["department", "data_types", "material_note", "test_reports", "items", "purpose", "formats", "need_date", "external_note"].forEach(function (k) { setError(k, ""); });
    C.hideMessage(msg);
    var deptOk = ctx.departments.some(function (d) { return d.id === r.department_id; });
    deptSelect.value = deptOk ? String(r.department_id) : "";
    Array.prototype.forEach.call(form.querySelectorAll('input[name="data_types"]'), function (i) {
      i.checked = r.data_types.indexOf(i.value) !== -1;
    });
    Array.prototype.forEach.call(form.querySelectorAll('input[name="formats"]'), function (i) {
      i.checked = r.formats.indexOf(i.value) !== -1;
    });
    var textOnly = !(r.request_items || []).length && ((r.request_test_reports || []).length || r.test_report_other || r.material_note);
    Items.setItems(Items.fromRequest(textOnly ? { items: "" } : r));
    materialNote.value = r.material_note || "";
    window.TestReportPicker.setIds((r.request_test_reports || []).map(function (t) { return t.report_id; }));
    trOther.value = r.test_report_other || "";
    purposeSelect.value = r.purpose || "";
    updateOthers();
    deptOther.value = r.department_other || "";
    purposeOther.value = r.purpose_other || "";
    formatOther.value = r.format_other || "";
    // 需要日期已經過了就不帶入
    var need = r.need_date ? String(r.need_date).slice(0, 10) : "";
    needDate.value = need && need >= C.todayTaipei() ? need : "";
    form.elements.external_note.value = r.external_note || "";
    setDefaults();

    var reason = r.stage2_reason || r.stage1_reason;
    prefillNote.className = "message info prefill-note";
    prefillNote.textContent = "已帶入 " + r.doc_no + " 的內容，請修改後送出，會成為一張新的申請。" +
      (reason ? "上次的駁回原因：" + reason : "");
    prefillNote.hidden = false;
    saveDraft();
    window.scrollTo(0, 0);
  }

  function init(context) {
    ctx = context;
    form = document.getElementById("request-form");
    deptSelect = document.getElementById("department");
    deptOther = document.getElementById("department_other");
    purposeSelect = document.getElementById("purpose");
    purposeOther = document.getElementById("purpose_other");
    formatOther = document.getElementById("format_other");
    externalNote = document.getElementById("external-note");
    trField = document.getElementById("test-report-field");
    trList = document.getElementById("test-report-list");
    trOther = document.getElementById("test_report_other");
    itemsField = document.getElementById("items-field");
    materialField = document.getElementById("material-field");
    materialNote = document.getElementById("material_note");
    sourceNote = document.getElementById("source-note");
    needDate = document.getElementById("need_date");
    submitBtn = document.getElementById("submit-btn");
    msg = document.getElementById("form-message");
    prefillNote = document.getElementById("prefill-note");

    ctx.departments.forEach(function (d) {
      var opt = document.createElement("option");
      opt.value = String(d.id);
      opt.textContent = d.name;
      deptSelect.appendChild(opt);
    });

    setDefaults();
    form.addEventListener("change", function () {
      updateOthers();
      pruneErrorSummary();
    });
    form.addEventListener("input", function (ev) {
      var name = ev.target.name;
      if (ev.target.closest && ev.target.closest(".item-card")) name = "items";   // 改了任一筆就清掉「產品明細」的總提示
      if (name === "department_other") name = "department";
      if (name === "purpose_other") name = "purpose";
      if (name === "format_other") name = "formats";
      if (name === "test_report_other") name = "test_reports";
      setError(name, "");
      pruneErrorSummary();
    });
    form.addEventListener("submit", onSubmit);
    Items.init(document.getElementById("item-list"), document.getElementById("item-add"), document.getElementById("items-count"), {
      client: ctx.client,
      onChange: function () { scheduleSave(); updateReqBar(); },   // 新增、刪除、從主檔帶入時也要存草稿
    });
    // 每次修改都自動暫存草稿（停手 0.4 秒後存）
    form.addEventListener("input", scheduleSave);
    form.addEventListener("change", scheduleSave);
    window.TestReportPicker.init(trList, ctx.client, function () { setError("test_reports", ""); scheduleSave(); updateReqBar(); });
    form.addEventListener("input", function () { markDateChips(); updateReqBar(); });
    document.getElementById("need-date-chips").addEventListener("click", function (e) {
      var b = e.target.closest("[data-days]");
      if (!b) return;
      var d = b.getAttribute("data-days");
      needDate.value = d === "" ? "" : plusDays(Number(d));
      needDate.dispatchEvent(new Event("input", { bubbles: true }));
      needDate.dispatchEvent(new Event("change", { bubbles: true }));
    });
    document.getElementById("req-bar-go").addEventListener("click", function () {
      var t = fieldTarget(this.dataset.for);
      if (t) jumpTo(t);
    });
    // 手機打字時鍵盤已經佔掉下半部：先把提示條藏起來，免得擋住正在填的欄位
    form.addEventListener("focusin", function (e) {
      if (e.target.matches('input[type="text"], input:not([type]), textarea')) form.classList.add("is-typing");
    });
    form.addEventListener("focusout", function () { form.classList.remove("is-typing"); });   // 先建好選擇器，草稿才能帶回已選的報告
    updateOthers();
    restoreDraft();
    loadRecent();
  }

  window.RequestForm = { init: init, prefill: prefill };
})();
