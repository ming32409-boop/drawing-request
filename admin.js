// 管理設定（系統管理員）：開通帳號、設定角色、部門與部門主管
// 權限與防呆都在資料庫：只有系統管理員能改；至少保留一位管理員；部門主管必須是已啟用帳號；
// 停用部門主管前要先換人。畫面只負責操作與顯示資料庫回傳的原因。
(function () {
  "use strict";
  var C = window.Common;
  var ctx, users = [], depts = [], openId = null;
  var productsActive = null;   // 產品主檔啟用中的筆數（null = 還沒讀到）
  var msgEl, refreshBtn, searchEl;

  var ROLES = [
    ["active", "啟用帳號", "停用後不能使用系統；過去的申請與簽核紀錄會保留。"],
    ["is_admin", "系統管理員", "開通帳號、設定角色與部門。"],
    ["is_issuer", "核發主管（第二關）", "簽核所有申請的第二關，一般是開發部主管。"],
    ["is_dcc", "文管", "發放資料並結案，可以有多位。"],
    // 新產品開發
    ["is_dev", "開發部", "新產品開發：製圖、上傳圖面、代高階主管填表、急件建案。開發部同仁都打開。"],
    ["is_dev_approver", "開發簽核主管", "新產品開發：只用在急件，業務簽名後可以選這位主管。一般申請由「部門與主管」設定的部門主管處理，不用打開。"],
    ["is_chairman", "最高主管", "新產品開發：主管勾「需最高主管批示」時才會送到。"],
  ];

  function canAdmin() {
    return Boolean(ctx && ctx.profile.active && ctx.profile.is_admin);
  }
  function byName(a, b) { return a.display_name.localeCompare(b.display_name, "zh-Hant"); }
  function managedBy(id) {
    return depts.filter(function (d) { return d.active && d.manager_id === id; }).map(function (d) { return d.name; });
  }
  function userById(id) { return users.find(function (u) { return u.id === id; }); }
  function errText(err) {
    if (err && err.code === "23505") return "已經有這個部門名稱。";
    return C.describeError(err);
  }
  function show(type, text) { C.showMessage(msgEl, type, text); }

  // ---------- 待啟用 ----------
  function renderPending() {
    var box = document.getElementById("admin-pending");
    var list = document.getElementById("admin-pending-list");
    var pending = users.filter(function (u) { return !u.active; })
      .sort(function (a, b) { return a.created_at < b.created_at ? 1 : -1; });
    list.replaceChildren();
    C.setTabCount("admin", pending.length);
    document.getElementById("admin-pending-n").textContent = pending.length ? String(pending.length) : "";
    box.hidden = !pending.length;
    pending.forEach(function (u) {
      var li = C.el("li", "pending-row");
      li.dataset.id = u.id;
      var info = C.el("div", "pending-info");
      info.appendChild(C.el("span", "user-name", u.display_name));
      info.appendChild(C.el("span", "user-meta", "首次登入 " + C.formatTime(u.created_at)));
      li.appendChild(info);
      var actions = C.el("div", "pending-actions");
      var del = C.el("button", "secondary small delete-user", "刪除");
      del.type = "button";
      del.setAttribute("aria-label", "刪除 " + u.display_name);
      del.addEventListener("click", function () { removeUser(u, del); });
      actions.appendChild(del);
      var btn = C.el("button", "primary small activate", "啟用");
      btn.type = "button";
      btn.addEventListener("click", function () { activate(u, btn); });
      actions.appendChild(btn);
      li.appendChild(actions);
      list.appendChild(li);
    });
  }

  async function activate(u, btn) {
    btn.disabled = true;
    var res = await ctx.client.from("profiles").update({ active: true }).eq("id", u.id).select("id");
    if (res.error || !res.data || !res.data.length) {
      btn.disabled = false;
      show("error", "無法啟用 " + u.display_name + "：" + (res.error ? errText(res.error) : "沒有權限。"));
      return;
    }
    C.triggerNotify();   // 送出「帳號已開通」通知給本人
    openId = u.id;
    await load();
    show("success", "已啟用 " + u.display_name + "，系統已用 LINE 通知對方。接著請在下方設定角色。");
    var row = document.querySelector('#admin-user-list .user-row[data-id="' + u.id + '"]');
    if (row) row.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  // 刪除帳號：只能刪沒有任何申請或簽核紀錄的帳號（資料庫檢查），有紀錄的請停用
  async function removeUser(u, btn) {
    var yes = await C.confirm({
      title: "刪除 " + u.display_name + " 的帳號？",
      body: "刪除後無法復原。只有還沒有任何申請或簽核紀錄的帳號可以刪除；對方之後如果再用 LINE 登入，會重新出現在「待啟用帳號」。",
      ok: "刪除", danger: true,
    });
    if (!yes) return;
    btn.disabled = true;
    var res = await ctx.client.rpc("admin_delete_user", { p_user_id: u.id });
    if (res.error) {
      btn.disabled = false;
      show("error", "無法刪除：" + errText(res.error));
      return;
    }
    if (openId === u.id) openId = null;
    await load();
    show("success", "已刪除 " + (res.data || u.display_name) + " 的帳號。");
  }

  // ---------- 使用者與角色 ----------
  function tags(u) {
    var box = C.el("span", "user-tags");
    if (u.is_admin) box.appendChild(C.el("span", "badge role-admin", "系統管理員"));
    if (u.is_issuer) box.appendChild(C.el("span", "badge", "核發主管"));
    if (u.is_dcc) box.appendChild(C.el("span", "badge", "文管"));
    if (u.is_dev) box.appendChild(C.el("span", "badge", "開發部"));
    if (u.is_dev_approver) box.appendChild(C.el("span", "badge", "開發簽核主管"));
    if (u.is_chairman) box.appendChild(C.el("span", "badge", "最高主管"));
    if (u.is_dcc && C.isAway(u.away_until)) box.appendChild(C.el("span", "badge badge-away", u.away_until === "infinity" ? "休假中" : "休假至 " + u.away_until.slice(5).replace("-", "/")));
    managedBy(u.id).forEach(function (n) { box.appendChild(C.el("span", "badge", n + "主管")); });
    if (!box.children.length) box.appendChild(C.el("span", "user-meta", "一般申請人"));
    return box;
  }

  function renderUserRow(u) {
    var li = C.el("li", "user-row");
    li.dataset.id = u.id;
    var head = C.el("button", "user-head");
    head.type = "button";
    var name = C.el("span", "user-name", u.display_name);
    if (u.id === ctx.profile.id) name.appendChild(C.el("span", "you", "（你）"));
    head.appendChild(name);
    head.appendChild(tags(u));
    var chev = C.el("span", "chev");
    chev.setAttribute("aria-hidden", "true");
    head.appendChild(chev);
    li.appendChild(head);

    var edit = C.el("div", "user-edit");
    var editId = "user-edit-" + u.id;
    edit.id = editId;
    head.setAttribute("aria-controls", editId);
    ROLES.forEach(function (r) {
      var row = C.el("label", "switch-row");
      var text = C.el("span", "switch-text");
      text.appendChild(C.el("span", "switch-title", r[1]));
      text.appendChild(C.el("span", "switch-desc", r[2]));
      row.appendChild(text);
      var sw = C.el("input", "switch");
      sw.type = "checkbox";
      sw.setAttribute("role", "switch");
      sw.dataset.field = r[0];
      sw.checked = Boolean(u[r[0]]);
      sw.addEventListener("change", function () { setRole(u, r, sw); });
      row.appendChild(sw);
      edit.appendChild(row);
    });
    var m = managedBy(u.id);
    edit.appendChild(C.el("p", "manager-note", m.length
      ? "部門主管：" + m.join("、") + "（在「部門與主管」更換）"
      : "不是任何部門的主管（在「部門與主管」設定）"));
    if (u.is_dcc && u.active) {
      edit.appendChild(C.awayControl(ctx.client, u, u.id === ctx.profile.id, function () {
        var row = document.querySelector('#admin-user-list .user-row[data-id="' + u.id + '"]');
        if (row) row.querySelector(".user-tags").replaceWith(tags(u));
        renderCheck();
      }));
    }
    if (u.id !== ctx.profile.id) {
      var del = C.el("div", "user-delete");
      del.appendChild(C.el("p", "switch-desc", "只有還沒有任何申請或簽核紀錄的帳號可以刪除（例如誤登入、測試用）。有紀錄的人請關閉上方「啟用帳號」，紀錄會保留。"));
      var delBtn = C.el("button", "danger small delete-user", "刪除帳號");
      delBtn.type = "button";
      delBtn.addEventListener("click", function () { removeUser(u, delBtn); });
      del.appendChild(delBtn);
      edit.appendChild(del);
    }
    li.appendChild(edit);

    var open = openId === u.id;
    head.setAttribute("aria-expanded", String(open));
    edit.hidden = !open;
    head.addEventListener("click", function () {
      var nowOpen = edit.hidden;
      // 一次只展開一位：先收起其他人
      if (nowOpen) {
        document.querySelectorAll('#admin-user-list .user-head[aria-expanded="true"]').forEach(function (h) {
          h.setAttribute("aria-expanded", "false");
          h.nextElementSibling.hidden = true;
        });
      }
      edit.hidden = !nowOpen;
      head.setAttribute("aria-expanded", String(nowOpen));
      openId = nowOpen ? u.id : null;
    });
    return li;
  }

  async function setRole(u, role, sw) {
    var field = role[0], value = sw.checked, self = u.id === ctx.profile.id;
    var confirmText = null;
    if (field === "active" && !value) confirmText = "確定停用 " + u.display_name + "？停用後對方不能再使用系統。";
    if (field === "is_admin" && !value && self) confirmText = "確定拿掉你自己的系統管理員身分？拿掉後你就不能再進入管理設定。";
    if (confirmText && !(await C.confirm({ title: confirmText, ok: field === "active" ? "停用" : "拿掉", danger: true }))) { sw.checked = !value; return; }
    sw.disabled = true;
    var patch = {};
    patch[field] = value;
    var res = await ctx.client.from("profiles").update(patch).eq("id", u.id).select("id");
    sw.disabled = false;
    if (res.error || !res.data || !res.data.length) {
      sw.checked = !value;
      show("error", res.error ? errText(res.error) : "沒有權限修改。");
      return;
    }
    u[field] = value;
    var word = value ? "已開啟" : "已關閉";
    show("success", u.display_name + "：" + role[1] + " " + word + "。" +
      (self ? "你自己的權限變更，重新開啟頁面後生效。" : ""));
    if (field === "active") { openId = null; renderAll(); return; }
    var row = sw.closest(".user-row");
    row.querySelector(".user-tags").replaceWith(tags(u));
    renderCheck();
  }

  function renderUsers() {
    var list = document.getElementById("admin-user-list");
    var q = searchEl.value.trim().toLowerCase();
    var active = users.filter(function (u) { return u.active; }).sort(byName);
    document.getElementById("admin-users-n").textContent = String(active.length);
    list.replaceChildren();
    var shown = active.filter(function (u) { return !q || u.display_name.toLowerCase().indexOf(q) !== -1; });
    shown.forEach(function (u) { list.appendChild(renderUserRow(u)); });
    if (!shown.length) list.appendChild(C.el("li", "empty", q ? "找不到符合的名字。" : "還沒有已啟用的帳號。"));
  }

  // ---------- 部門與部門主管 ----------
  function renderDepts() {
    var list = document.getElementById("admin-dept-list");
    list.replaceChildren();
    var candidates = users.filter(function (u) { return u.active; }).sort(byName);
    depts.forEach(function (d) {
      var li = C.el("li", "dept-row" + (d.active ? "" : " is-off"));
      li.dataset.id = String(d.id);
      var top = C.el("div", "dept-top");
      top.appendChild(C.el("span", "dept-name", d.name));
      if (!d.active) top.appendChild(C.el("span", "badge s-withdrawn", "已停用"));
      else if (!d.manager_id) top.appendChild(C.el("span", "badge s-issue", "未設定主管"));
      li.appendChild(top);

      var selId = "dept-mgr-" + d.id;
      var label = C.el("label", "dept-label", "部門主管");
      label.setAttribute("for", selId);
      var sel = C.el("select", "dept-manager");
      sel.id = selId;
      var none = C.el("option", null, "（未設定）");
      none.value = "";
      sel.appendChild(none);
      candidates.forEach(function (u) {
        var o = C.el("option", null, u.display_name);
        o.value = u.id;
        sel.appendChild(o);
      });
      sel.value = d.manager_id && userById(d.manager_id) && userById(d.manager_id).active ? d.manager_id : "";
      sel.addEventListener("change", function () { setManager(d, sel); });
      li.appendChild(label);
      li.appendChild(sel);

      var row = C.el("label", "switch-row compact");
      var text = C.el("span", "switch-text");
      text.appendChild(C.el("span", "switch-title", "啟用部門"));
      text.appendChild(C.el("span", "switch-desc", "停用後，申請表的部門選單不再出現。"));
      row.appendChild(text);
      var sw = C.el("input", "switch");
      sw.type = "checkbox";
      sw.setAttribute("role", "switch");
      sw.checked = d.active;
      sw.addEventListener("change", function () { setDeptActive(d, sw); });
      row.appendChild(sw);
      li.appendChild(row);
      list.appendChild(li);
    });
  }

  async function setManager(d, sel) {
    var before = d.manager_id || "";
    sel.disabled = true;
    var res = await ctx.client.from("departments").update({ manager_id: sel.value || null }).eq("id", d.id).select("id");
    sel.disabled = false;
    if (res.error || !res.data || !res.data.length) {
      sel.value = before;
      show("error", res.error ? errText(res.error) : "沒有權限修改。");
      return;
    }
    d.manager_id = sel.value || null;
    var who = d.manager_id ? userById(d.manager_id).display_name : "";
    show("success", d.manager_id
      ? d.name + " 的部門主管已設為 " + who + "。還沒簽核的申請會改由 " + who + " 簽核。"
      : d.name + " 已取消部門主管。設定新主管前，選這個部門的申請會無法送出。");
    renderAll();
  }

  async function setDeptActive(d, sw) {
    var value = sw.checked;
    if (!value && !(await C.confirm({ title: "停用「" + d.name + "」？", body: "申請表將不再出現這個部門；過去的申請不受影響。", ok: "停用", danger: true }))) { sw.checked = true; return; }
    sw.disabled = true;
    var res = await ctx.client.from("departments").update({ active: value }).eq("id", d.id).select("id");
    sw.disabled = false;
    if (res.error || !res.data || !res.data.length) {
      sw.checked = !value;
      show("error", res.error ? errText(res.error) : "沒有權限修改。");
      return;
    }
    d.active = value;
    show("success", "「" + d.name + "」已" + (value ? "啟用" : "停用") + "。");
    renderAll();
  }

  async function addDept(ev) {
    ev.preventDefault();
    var input = document.getElementById("admin-dept-name");
    var err = document.getElementById("admin-dept-error");
    var name = input.value.trim();
    err.textContent = "";
    input.classList.remove("invalid");
    if (!name) { err.textContent = "請填寫部門名稱。"; input.classList.add("invalid"); input.focus(); return; }
    if (depts.some(function (d) { return d.name === name; })) {
      err.textContent = "已經有這個部門名稱。"; input.classList.add("invalid"); input.focus(); return;
    }
    // 排在「其他」（99）前面
    var order = depts.reduce(function (m, d) { return d.sort_order < 99 ? Math.max(m, d.sort_order) : m; }, 0) + 1;
    var res = await ctx.client.from("departments").insert({ name: name, sort_order: Math.min(order, 98) }).select("id");
    if (res.error) { err.textContent = errText(res.error); input.classList.add("invalid"); return; }
    input.value = "";
    await load();
    show("success", "已新增「" + name + "」。請記得設定部門主管。");
  }

  // ---------- 載入 ----------
  function renderAll() {
    renderPending();
    renderUsers();
    renderDepts();
    renderCheck();
  }

  // ---------- 上線檢查：同仁開始使用前一定要設好的項目 ----------
  function renderCheck() {
    var box = document.getElementById("admin-check");
    var active = users.filter(function (u) { return u.active; });
    var noMgr = depts.filter(function (d) {
      var m = d.manager_id && userById(d.manager_id);
      return d.active && !(m && m.active);
    });
    var activeDepts = depts.filter(function (d) { return d.active; }).length;
    var issuers = active.filter(function (u) { return u.is_issuer; }).length;
    var dccs = active.filter(function (u) { return u.is_dcc; }).length;
    var dccAway = active.filter(function (u) { return u.is_dcc && C.isAway(u.away_until); }).length;
    var pending = users.length - active.length;
    var items = [
      { key: "managers", go: "depts", ok: !noMgr.length, title: "每個部門都有部門主管",
        detail: noMgr.length ? "還沒有主管：" + noMgr.map(function (d) { return d.name; }).join("、") + "。同仁選這些部門會無法送出申請。"
          : activeDepts + " 個部門都設定好了。" },
      { key: "issuer", go: "users", ok: issuers > 0, title: "核發主管（第二關）",
        detail: issuers ? issuers + " 位。" : "還沒有人。第一關核准後，申請會停在第二關沒人簽。" },
      { key: "dcc", go: "users", ok: dccs > 0 && dccAway < dccs, title: "文管",
        detail: !dccs ? "還沒有人。核准後的申請會沒人發放。"
          : dccAway >= dccs ? "所有文管都在休假中。發放通知會照常發給全部文管，請確認有人能處理。"
          : dccs + " 位" + (dccAway ? "（" + dccAway + " 位休假中）" : "") + "。" },
      { key: "products", go: "products", ok: productsActive > 0, title: "產品主檔",
        detail: productsActive === null ? "讀取中…" : productsActive ? "啟用中 " + productsActive + " 筆。"
          : "還沒有匯入。同仁只能手動輸入品號，看板也無法統計產品分類。" },
    ];
    var done = items.filter(function (i) { return i.ok; }).length;
    var all = done === items.length;

    box.replaceChildren();
    box.hidden = false;
    box.classList.toggle("is-done", all);
    var head = C.el("div", "check-head");
    var title = C.el("h3", "block-title", "上線檢查");
    title.id = "admin-check-title";
    head.appendChild(title);
    head.appendChild(C.el("span", "check-score", all ? "全部完成" : done + "／" + items.length + " 完成"));
    box.appendChild(head);
    if (!all) box.appendChild(C.el("p", "hint-text", "同仁開始使用前，這幾項都要設定好。"));

    var list = C.el("ul", "check-list");
    items.forEach(function (it) {
      if (all) return;
      var li = C.el("li", "check-item " + (it.ok ? "is-ok" : "is-todo"));
      li.dataset.check = it.key;
      var mark = C.el("span", "check-mark");
      mark.setAttribute("aria-hidden", "true");
      li.appendChild(mark);
      var text = C.el("div", "check-text");
      text.appendChild(C.el("p", "check-title", (it.ok ? "" : "未完成：") + it.title));
      text.appendChild(C.el("p", "check-detail", it.detail));
      li.appendChild(text);
      if (!it.ok && !(it.key === "products" && productsActive === null)) {
        var go = C.el("button", "secondary small check-go", "去設定");
        go.type = "button";
        go.addEventListener("click", function () {
          selectTab(it.go);
          var target = document.getElementById("admin-" + it.go);
          target.scrollIntoView({ block: "start", behavior: "smooth" });
          if (it.go === "users") searchEl.focus({ preventScroll: true });
        });
        li.appendChild(go);
      }
      list.appendChild(li);
    });
    if (!all) box.appendChild(list);
    if (all) box.appendChild(C.el("p", "check-detail", "部門主管、核發主管、文管、產品主檔都設定好了。"));
    if (pending) {
      box.appendChild(C.el("p", "check-info", "另有 " + pending + " 個帳號未啟用（等待開通或已停用），在下方「帳號與角色」可以查看。"));
    }
  }

  async function load() {
    if (!canAdmin()) return;
    refreshBtn.disabled = true;
    try {
      var r = await Promise.all([
        ctx.client.from("profiles").select("id, display_name, is_admin, is_issuer, is_dcc, is_dev, is_dev_approver, is_chairman, active, created_at, away_until"),
        ctx.client.from("departments").select("id, name, sort_order, active, manager_id").order("sort_order").order("id"),
      ]);
      var failed = r[0].error || r[1].error;
      if (failed) { C.showRetry(msgEl, "無法載入：" + errText(failed), load); return; }
      users = r[0].data;
      depts = r[1].data;
      C.clearLoadMessage(msgEl);
      renderAll();
      refreshProductCount();
    } catch (err) {
      C.showRetry(msgEl, "無法載入：" + errText(err), load);
    } finally {
      refreshBtn.disabled = false;
    }
  }

  function selectTab(which) {
    ["users", "depts", "products", "errors"].forEach(function (k) {
      document.getElementById("admin-tab-" + k).setAttribute("aria-selected", String(which === k));
      document.getElementById("admin-" + k).hidden = which !== k;
    });
    if (which === "products") { loadProductSummary(); loadTestReportsAdmin(); showTrCommand(); }
    if (which === "errors") { loadBackup(); loadErrors(); }
  }

  // ---------- 測試報告清單 ----------
  var trmRows = [];
  async function loadTestReportsAdmin() {
    var r = await Promise.all([
      ctx.client.from("test_reports").select("id, category, name, source, active, sort_order, test_date, note").order("test_date", { ascending: false, nullsFirst: true }).order("sort_order").order("id"),
      ctx.client.rpc("test_report_paths"),
    ]);
    var list = document.getElementById("trm-list");
    if (r[0].error || r[1].error) {
      list.replaceChildren(C.el("li", "empty", "無法讀取測試報告清單：" + errText(r[0].error || r[1].error)));
      return;
    }
    var paths = {};
    (r[1].data || []).forEach(function (x) { paths[x.id] = x.path; });
    var files = {};
    (r[1].data || []).forEach(function (x) { files[x.id] = x.files || []; });
    trmRows = r[0].data.map(function (t) { return Object.assign({}, t, { path: paths[t.id] || "", files: files[t.id] || [] }); });
    renderTestReportsAdmin();
  }
  function renderTestReportsAdmin(editId) {
    var list = document.getElementById("trm-list");
    list.replaceChildren();
    document.getElementById("trm-n").textContent = trmRows.length ? String(trmRows.length) : "";
    if (!trmRows.length && editId !== "new") list.appendChild(C.el("li", "empty", "清單是空的。"));
    trmRows.forEach(function (t) { list.appendChild(editId === t.id ? trmEditor(t) : trmView(t)); });
    if (editId === "new") list.appendChild(trmEditor({ id: null, category: "", name: "", source: "", path: "", active: true }));
  }
  function trmView(t) {
    var li = C.el("li", "trm-row" + (t.active ? "" : " is-off"));
    var main = C.el("div", "trm-main");
    var name = C.el("p", "tr-item-name");
    name.appendChild(C.el("span", "tr-item-cat", t.category));
    name.appendChild(document.createTextNode((t.source ? t.source + " " : "") + t.name));
    if (!t.active) name.appendChild(C.el("span", "badge", "已停用" + (t.note ? "：" + t.note : "")));
    main.appendChild(name);
    var info = [];
    if (t.test_date) info.push("試驗 " + String(t.test_date).replace(/-/g, "."));
    if (t.files && t.files.length) info.push(t.files.length + " 個檔案（" + t.files.map(function (f) { return f.label; }).join("、") + "）");
    else info.push(t.path || "（沒有填路徑）");
    main.appendChild(C.el("p", "trm-path", info.join("・")));
    li.appendChild(main);
    var edit = C.el("button", "secondary small trm-edit", "編輯");
    edit.type = "button";
    edit.addEventListener("click", function () { renderTestReportsAdmin(t.id); });
    li.appendChild(edit);
    return li;
  }
  function trmEditor(t) {
    var li = C.el("li", "trm-row trm-editing");
    var form = C.el("div", "trm-form");
    function field(label, key, ph, list) {
      var id = "trm-" + key + "-" + (t.id || "new");
      var lab = C.el("label", "trm-label", label);
      lab.setAttribute("for", id);
      var input = C.el("input", "trm-" + key);
      input.type = "text"; input.id = id; input.value = t[key] || ""; input.placeholder = ph || "";
      if (list) input.setAttribute("list", "trm-cats");
      form.appendChild(lab);
      form.appendChild(input);
      return input;
    }
    var cats = C.el("datalist");
    cats.id = "trm-cats";
    trmRows.map(function (x) { return x.category; }).concat(["施工架", "支撐架"]).filter(function (v, i, a) { return a.indexOf(v) === i; })
      .forEach(function (c) { var o = C.el("option"); o.value = c; cats.appendChild(o); });
    form.appendChild(cats);
    var cat = field("分類", "category", "例如：施工架、支撐架", true);
    var name = field("報告名稱", "name", "例如：圓盤系統施工架 48.6");
    var src = field("試驗單位", "source", "例如：成功大學");
    var path = field("網路磁碟路徑", "path", "\\\\伺服器\\資料夾\\…");
    var act = C.el("label", "switch-row compact trm-active");
    var at = C.el("span", "switch-text");
    at.appendChild(C.el("span", "switch-title", "啟用"));
    at.appendChild(C.el("span", "switch-desc", "停用後同仁不能再選，舊申請不受影響。"));
    act.appendChild(at);
    var sw = C.el("input", "switch");
    sw.type = "checkbox"; sw.setAttribute("role", "switch"); sw.checked = t.active !== false;
    act.appendChild(sw);
    form.appendChild(act);
    var err = C.el("p", "field-error");
    form.appendChild(err);
    var actions = C.el("div", "trm-actions");
    var cancel = C.el("button", "secondary small", "取消");
    cancel.type = "button";
    cancel.addEventListener("click", function () { renderTestReportsAdmin(); });
    var save = C.el("button", "primary small trm-save", "儲存");
    save.type = "button";
    save.addEventListener("click", async function () {
      if (!cat.value.trim() || !name.value.trim()) { err.textContent = "請填寫分類與報告名稱。"; return; }
      save.disabled = true;
      var res = await ctx.client.rpc("admin_save_test_report", {
        p_id: t.id, p_category: cat.value.trim(), p_name: name.value.trim(),
        p_source: src.value.trim() || null, p_path: path.value.trim() || null, p_active: sw.checked,
      });
      save.disabled = false;
      if (res.error) { err.textContent = errText(res.error); return; }
      C.showMessage(document.getElementById("trm-message"), "success", "已儲存「" + name.value.trim() + "」。");
      loadTestReportsAdmin();
    });
    actions.appendChild(cancel);
    actions.appendChild(save);
    form.appendChild(actions);
    li.appendChild(form);
    setTimeout(function () { cat.focus(); }, 0);
    return li;
  }

  // ---------- 測試報告：上傳 PowerShell 清單匯入 ----------
  var trParsed = null;
  function trCommand(base) {
    return 'Get-ChildItem "' + (base || "報告資料夾的完整路徑") + '" -Recurse -Filter *.pdf | Select-Object FullName, Name, LastWriteTime, Length | ' +
      'Export-Csv "$env:USERPROFILE\\Desktop\\測試報告清單.csv" -NoTypeInformation -Encoding UTF8';
  }
  async function showTrCommand() {
    var res = await ctx.client.rpc("test_report_base");
    var cmd = trCommand(res.error ? null : res.data);
    var row = document.getElementById("trm-cmd").parentNode;
    document.getElementById("trm-cmd").textContent = cmd;
    var old = row.querySelector(".copy-btn");
    if (old) old.remove();
    row.appendChild(C.copyButton(cmd, "複製"));
  }
  // 所有路徑共同的資料夾（例如 C:\…\架子測試報告）
  function commonFolder(paths) {
    if (!paths.length) return "";
    var parts = paths[0].split("\\").slice(0, -1);
    paths.forEach(function (p) {
      var q = p.split("\\");
      var i = 0;
      while (i < parts.length && i < q.length - 1 && parts[i].toLowerCase() === q[i].toLowerCase()) i++;
      parts = parts.slice(0, i);
    });
    return parts.join("\\");
  }
  function trRows(text) {
    var rows = parseCsv(text);
    var head = (rows.shift() || []).map(function (h) { return String(h).replace(/^\uFEFF/, "").trim(); });
    var col = head.indexOf("FullName");
    if (col === -1) return { error: "找不到「FullName」欄位。請用上面的 PowerShell 指令產生清單。" };
    return { rows: rows.filter(function (r) { return r[col]; }).map(function (r) { return { FullName: String(r[col]).trim() }; }) };
  }
  function trPreview() {
    var box = document.getElementById("trm-preview");
    var btn = document.getElementById("trm-import");
    var base = document.getElementById("trm-base").value.trim();
    var out = window.TestReportImport.build(trParsed.rows, base, 10, C.todayTaipei());
    trParsed.result = out;
    box.replaceChildren();
    box.hidden = false;
    var latest = {};
    out.reports.forEach(function (r) { if (!latest[r.spec_key] || latest[r.spec_key] < r.test_date) latest[r.spec_key] = r.test_date; });
    var nLatest = out.reports.filter(function (r) { return latest[r.spec_key] === r.test_date; }).length;
    var sk = out.skipped;
    box.appendChild(C.el("p", "preview-count", "共 " + trParsed.rows.length + " 個檔案，整理出 " + out.reports.length + " 份報告（最新 " + nLatest +
      " 份、舊版 " + (out.reports.length - nLatest) + " 份）。"));
    var why = [];
    if (sk.old) why.push(out.cutoff.replace(/-/g, ".") + " 以前 " + sk.old + " 個");
    if (sk.excluded) why.push("不提供／材質證明 " + sk.excluded + " 個");
    if (sk.nodate) why.push("找不到日期 " + sk.nodate + " 個");
    if (sk.outside) why.push("不在報告資料夾裡 " + sk.outside + " 個");
    if (why.length) box.appendChild(C.el("p", "hint-text", "略過：" + why.join("、") + "。"));
    var ol = C.el("ol", "item-table preview-table");
    out.reports.slice(0, 8).forEach(function (r, k) {
      var li = C.el("li");
      li.appendChild(C.el("span", "it-seq", String(k + 1)));
      li.appendChild(C.el("span", "it-code", r.test_date.replace(/-/g, ".")));
      li.appendChild(C.el("span", "it-name", r.name + "（" + r.files.map(function (f) { return f.label; }).join("、") + "）" +
        (latest[r.spec_key] === r.test_date ? "" : "　舊版") + (r.restricted ? "　" + r.restricted + "，先停用" : "")));
      ol.appendChild(li);
    });
    box.appendChild(ol);
    if (out.reports.length > 8) box.appendChild(C.el("p", "hint-text", "…另外 " + (out.reports.length - 8) + " 份。"));
    btn.disabled = !out.reports.length;
  }
  async function onTrFile(e) {
    var file = e.target.files && e.target.files[0];
    var box = document.getElementById("trm-preview");
    trParsed = null;
    document.getElementById("trm-import").disabled = true;
    C.hideMessage(document.getElementById("trm-message"));
    box.hidden = true;
    if (!file) return;
    var d = decode(await file.arrayBuffer());
    var r = trRows(d.text);
    if (r.error) { box.hidden = false; box.replaceChildren(C.el("p", "field-error", r.error)); return; }
    trParsed = r;
    document.getElementById("trm-fields").hidden = false;
    document.getElementById("trm-base").value = commonFolder(r.rows.map(function (x) { return x.FullName; }));
    trPreview();
  }
  async function importTr() {
    if (!trParsed || !trParsed.result) return;
    var btn = document.getElementById("trm-import");
    var msg = document.getElementById("trm-message");
    var source = document.getElementById("trm-source").value.trim();
    var rows = trParsed.result.reports.map(function (r) {
      return { source_key: r.source_key, category: r.category, kind: r.kind, name: r.name, source: source || null, dia: r.dia,
        sizes: r.sizes, height: r.height, material: r.material, variants: r.variants, part: r.part, test_date: r.test_date,
        files: r.files, spec_key: r.spec_key, restricted: r.restricted };
    });
    btn.disabled = true;
    C.showMessage(msg, "info loading", "匯入中…");
    var res = await ctx.client.rpc("admin_import_test_reports", {
      p_base: document.getElementById("trm-base").value.trim(), p_rows: rows,
      p_deactivate_missing: document.getElementById("trm-deactivate").checked,
    });
    btn.disabled = false;
    if (res.error) { C.showMessage(msg, "error", "匯入失敗：" + errText(res.error)); return; }
    var d = res.data || {};
    C.showMessage(msg, "success", "已匯入：新增 " + (d.added || 0) + " 份、更新 " + (d.updated || 0) + " 份" +
      (d.deactivated ? "、停用 " + d.deactivated + " 份" : "") + "。同仁現在可以在申請表搜尋。");
    showTrCommand();
    loadTestReportsAdmin();
  }

  // ---------- 自動備份 ----------
  var backupConfigured = false;
  async function loadBackup() {
    var el = document.getElementById("backup-status");
    var btn = document.getElementById("backup-token-btn");
    var res = await ctx.client.rpc("backup_status");
    if (res.error) { el.className = "backup-status is-warn"; el.textContent = "無法讀取備份狀態：" + errText(res.error); return; }
    var s = res.data || {};
    backupConfigured = Boolean(s.configured);
    btn.textContent = backupConfigured ? "重新產生備份碼" : "產生備份碼";
    var hours = s.last_backup_at ? (Date.now() - new Date(s.last_backup_at).getTime()) / 3600000 : null;
    if (!backupConfigured) {
      el.className = "backup-status is-warn";
      el.textContent = "還沒設定。先產生備份碼，再照「設定步驟」在 Google Apps Script 設定。";
    } else if (hours === null) {
      el.className = "backup-status is-warn";
      el.textContent = "已產生備份碼（" + C.formatTime(s.token_set_at) + "），還沒有收到第一次備份。";
    } else {
      el.className = "backup-status " + (hours > 48 ? "is-warn" : "is-ok");
      el.textContent = "上次備份：" + C.formatTime(s.last_backup_at) + (hours > 48 ? "。超過 2 天沒有備份，請檢查 Apps Script 是否還在執行。" : "");
    }
  }
  async function newBackupToken() {
    if (backupConfigured && !(await C.confirm({
      title: "重新產生備份碼？",
      body: "舊的備份碼會立刻失效，要把 Apps Script「指令碼屬性」裡的 BACKUP_TOKEN 換成新的，否則明天開始備份會失敗。",
      ok: "重新產生", danger: true,
    }))) return;
    var btn = document.getElementById("backup-token-btn");
    var out = document.getElementById("backup-token-out");
    btn.disabled = true;
    var res = await ctx.client.rpc("create_backup_token");
    btn.disabled = false;
    out.replaceChildren();
    out.hidden = false;
    if (res.error) { out.appendChild(C.el("p", "install-code-error", errText(res.error))); return; }
    var row = C.el("div", "install-code-row backup-token-row");
    row.appendChild(C.el("code", "backup-token", res.data));
    row.appendChild(C.copyButton(res.data, "複製"));
    out.appendChild(row);
    out.appendChild(C.el("p", "install-code-note", "只會顯示這一次。請貼到 Apps Script 的「專案設定 → 指令碼屬性」，名稱 BACKUP_TOKEN。不要傳到群組或寫在文件裡。"));
    loadBackup();
  }

  // ---------- 錯誤紀錄（同仁畫面上的錯誤，自動記錄） ----------
  async function loadErrors() {
    var list = document.getElementById("admin-error-list");
    var n = document.getElementById("admin-errors-n");
    var res = await ctx.client.rpc("admin_client_errors", { p_limit: 100 });
    list.replaceChildren();
    if (res.error) {
      list.appendChild(C.el("li", "empty", "無法讀取錯誤紀錄：" + errText(res.error)));
      return;
    }
    var d = res.data || {};
    n.textContent = d.week ? "近 7 天 " + d.week + " 筆" : "";
    if (!d.rows || !d.rows.length) {
      list.appendChild(C.el("li", "empty", "目前沒有錯誤紀錄。"));
      return;
    }
    d.rows.forEach(function (r) {
      var li = C.el("li", "error-row");
      var head = C.el("p", "error-meta",
        C.formatTime(r.created_at) + "・" + (r.display_name || "未登入") + (r.version ? "・v" + r.version : ""));
      li.appendChild(head);
      li.appendChild(C.el("p", "error-msg", r.message));
      var where = [r.page === "dashboard" ? "管理看板" : r.view, r.user_agent ? window.Support.deviceName(r.user_agent) : ""]
        .filter(Boolean).join("・");
      if (where) li.appendChild(C.el("p", "error-where", where));
      if (r.detail) {
        var det = C.el("details", "error-detail");
        det.appendChild(C.el("summary", "", "技術細節"));
        det.appendChild(C.el("pre", "", r.detail));
        li.appendChild(det);
      }
      list.appendChild(li);
    });
  }

  // ---------- 產品主檔 ----------
  var parsed = null;   // { rows: [...], skipped: [...], encoding }

  // 上線檢查用：只更新產品筆數
  async function refreshProductCount() {
    var res = await ctx.client.rpc("product_summary");
    if (!res.error) {
      productsActive = Number((res.data || {}).active) || 0;
      renderCheck();
    }
  }

  async function loadProductSummary() {
    var box = document.getElementById("product-summary");
    var res = await ctx.client.rpc("product_summary");
    if (res.error) { box.textContent = "無法讀取產品主檔：" + errText(res.error); return; }
    var s = res.data || {};
    productsActive = Number(s.active) || 0;
    renderCheck();
    box.textContent = Number(s.total)
      ? "目前共 " + s.total + " 筆產品，啟用中 " + s.active + " 筆；最後更新 " + C.formatTime(s.updated_at) + "。"
      : "目前還沒有產品主檔。上傳 CSV 後，同仁就能在申請表搜尋產品。";
  }

  // CSV 解析（支援引號、引號內的逗號與換行）
  function parseCsv(text) {
    var rows = [], row = [], cell = "", q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += ch;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (c) { return c.trim(); }); });
  }

  // 讀檔：先試 UTF-8，不是的話用 Big5（Windows Excel 另存的 CSV 常是 Big5）
  function decode(buf) {
    try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(buf), encoding: "UTF-8" }; }
    catch (e) { return { text: new TextDecoder("big5").decode(buf), encoding: "Big5" }; }
  }

  function prepare(text) {
    var table = parseCsv(text.replace(/^\uFEFF/, ""));
    if (!table.length) return { error: "檔案是空的。" };
    var head = table[0].map(function (h) { return h.trim(); });
    function col(names) { for (var k = 0; k < names.length; k++) { var i = head.indexOf(names[k]); if (i !== -1) return i; } return -1; }
    var iCode = col(["產品代碼", "品號", "產品編碼"]), iName = col(["品名", "產品名稱"]);
    var iSpec = col(["規格"]), iCat = col(["產品分類", "分類"]), iCatName = col(["類別名稱"]);
    if (iCode === -1 || iName === -1) return { error: "找不到「產品代碼」或「品名」欄位。請確認第一列是欄位名稱。" };
    var byCode = {}, order = [], skipped = [];
    table.slice(1).forEach(function (r, k) {
      var line = k + 2;
      var code = (r[iCode] || "").trim(), name = (r[iName] || "").trim().replace(/\s+/g, " ");
      var spec = iSpec === -1 ? "" : (r[iSpec] || "").trim().replace(/\s+/g, " ");
      if (!code) { skipped.push("第 " + line + " 列沒有產品代碼"); return; }
      if (code.length > 40 || /[\u0000-\u001f]/.test(code)) { skipped.push("第 " + line + " 列產品代碼格式不對（" + code.slice(0, 20) + "）"); return; }
      if (!name) { skipped.push("第 " + line + " 列 " + code + " 沒有品名"); return; }
      if (!byCode[code]) order.push(code);
      byCode[code] = {
        code: code, name: name.slice(0, 100), spec: spec.slice(0, 100),
        category: iCat === -1 ? "" : (r[iCat] || "").trim(), category_name: iCatName === -1 ? "" : (r[iCatName] || "").trim(),
      };
    });
    return { rows: order.map(function (c) { return byCode[c]; }), skipped: skipped, dupes: table.length - 1 - skipped.length - order.length };
  }

  async function onFile(e) {
    var file = e.target.files && e.target.files[0];
    var box = document.getElementById("product-preview");
    var btn = document.getElementById("product-import");
    C.hideMessage(document.getElementById("product-message"));
    parsed = null;
    btn.disabled = true;
    box.hidden = true;
    if (!file) return;
    var d = decode(await file.arrayBuffer());
    var p = prepare(d.text);
    box.replaceChildren();
    box.hidden = false;
    if (p.error) { box.appendChild(C.el("p", "field-error", p.error)); return; }
    parsed = p;
    box.appendChild(C.el("p", "preview-count", "可匯入 " + p.rows.length + " 筆（" + d.encoding + "）" +
      (p.skipped.length ? "，略過 " + p.skipped.length + " 筆" : "") + (p.dupes ? "，重複的品號 " + p.dupes + " 筆以最後一筆為準" : "") + "。"));
    if (p.skipped.length) box.appendChild(C.el("p", "hint-text", "略過：" + p.skipped.slice(0, 5).join("；") + (p.skipped.length > 5 ? "…" : "")));
    var ol = C.el("ol", "item-table preview-table");
    p.rows.slice(0, 5).forEach(function (x, k) {
      var li = C.el("li");
      li.appendChild(C.el("span", "it-seq", String(k + 1)));
      li.appendChild(C.el("span", "it-code", x.code));
      li.appendChild(C.el("span", "it-name", x.name + (x.spec ? " " + x.spec : "")));
      ol.appendChild(li);
    });
    box.appendChild(ol);
    if (p.rows.length > 5) box.appendChild(C.el("p", "hint-text", "只顯示前 5 筆。"));
    btn.disabled = !p.rows.length;
  }

  async function importProducts() {
    if (!parsed || !parsed.rows.length) return;
    var btn = document.getElementById("product-import"), msg = document.getElementById("product-message");
    var deactivate = document.getElementById("product-deactivate").checked;
    var ok = await C.confirm({
      title: "匯入 " + parsed.rows.length + " 筆產品？",
      body: "已有的品號會更新品名與規格，新的品號會新增。" + (deactivate ? "\n不在這份檔案裡的產品會改為停用。" : ""),
      ok: "匯入",
    });
    if (!ok) return;
    btn.disabled = true;
    var added = 0, BATCH = 1000;
    try {
      for (var i = 0; i < parsed.rows.length; i += BATCH) {
        C.showMessage(msg, "info loading", "匯入中… " + Math.min(i + BATCH, parsed.rows.length) + "／" + parsed.rows.length);
        var res = await ctx.client.rpc("import_products", { p_rows: parsed.rows.slice(i, i + BATCH) });
        if (res.error) throw res.error;
        added += Number(res.data.added) || 0;
      }
      var off = 0;
      if (deactivate) {
        var r2 = await ctx.client.rpc("deactivate_missing_products", { p_codes: parsed.rows.map(function (x) { return x.code; }) });
        if (r2.error) throw r2.error;
        off = Number(r2.data) || 0;
      }
      C.showMessage(msg, "success", "已匯入 " + parsed.rows.length + " 筆（新增 " + added + " 筆、更新 " + (parsed.rows.length - added) + " 筆）" +
        (deactivate ? "，停用 " + off + " 筆" : "") + "。");
      document.getElementById("product-file").value = "";
      document.getElementById("product-preview").hidden = true;
      parsed = null;
      loadProductSummary();
    } catch (err) {
      C.showMessage(msg, "error", "匯入失敗：" + errText(err) + "（已完成的部分會保留，可以重新匯入同一份檔案）");
      btn.disabled = false;
    }
  }

  function init(context) {
    ctx = context;
    msgEl = document.getElementById("admin-message");
    refreshBtn = document.getElementById("admin-refresh");
    searchEl = document.getElementById("admin-search");
    document.querySelector('#tabs a[data-tab="admin"]').hidden = !canAdmin();
    if (!canAdmin()) return;
    refreshBtn.addEventListener("click", function () { C.hideMessage(msgEl); load(); });
    searchEl.addEventListener("input", renderUsers);
    document.getElementById("admin-tab-users").addEventListener("click", function () { selectTab("users"); });
    document.getElementById("admin-tab-depts").addEventListener("click", function () { selectTab("depts"); });
    document.getElementById("admin-tab-products").addEventListener("click", function () { selectTab("products"); });
    document.getElementById("admin-tab-errors").addEventListener("click", function () { selectTab("errors"); });
    document.getElementById("backup-token-btn").addEventListener("click", newBackupToken);
    document.getElementById("trm-add").addEventListener("click", function () { renderTestReportsAdmin("new"); });
    document.getElementById("trm-file").addEventListener("change", onTrFile);
    document.getElementById("trm-base").addEventListener("change", function () { if (trParsed) trPreview(); });
    document.getElementById("trm-import").addEventListener("click", importTr);
    document.getElementById("product-file").addEventListener("change", onFile);
    document.getElementById("product-import").addEventListener("click", importProducts);
    document.getElementById("admin-dept-add").addEventListener("submit", addDept);
    load();   // 先載入一次，分頁上顯示待啟用人數
  }

  window.AdminPanel = { init: init, load: load, canAdmin: canAdmin };
})();
