// 共用小工具
(function () {
  "use strict";

  var timeFmt = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  var dateFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  });

  // 資料庫限制名稱 → 中文說明
  var CONSTRAINT_MESSAGES = {
    requests_purpose_other_check: "申請用途選「其他」時必須填寫說明（最多 100 字）。",
    requests_format_other_check: "需求格式選「其他」時必須填寫說明（最多 100 字）。",
    requests_department_other_check: "部門說明最多 100 字。",
    requests_items_check: "品號／零件名稱／規格必填，最多 3000 字。",
    requests_data_types_check: "申請資料別選項不正確。",
    requests_formats_check: "需求格式選項不正確。",
    requests_external_note_check: "備註說明最多 1000 字。",
  };

  window.Common = {
    // 建立元素；文字一律用 textContent，避免 XSS
    el: function (tag, className, text) {
      var node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = text;
      return node;
    },
    formatTime: function (value) {
      if (!value) return "";
      var d = new Date(value);
      return isNaN(d.getTime()) ? "" : timeFmt.format(d);
    },
    // 台灣時間的今天，格式 yyyy-mm-dd
    todayTaipei: function () {
      return dateFmt.format(new Date());
    },
    // 沒有產品明細時，用文字說明的需求（卡片摘要用）：材質證明、測試報告
    textNeeds: function (r) {
      var list = [];
      if (r && r.material_note) list.push("材質證明：" + r.material_note);
      return list.concat(this.testReportNames(r).map(function (n) { return "測試報告：" + n; }));
    },
    // 明細裡的「材質證明需求」
    materialBlock: function (r) {
      var C = window.Common;
      if (!r || !r.material_note) return document.createDocumentFragment();
      var box = C.el("div", "tr-block material-block");
      box.appendChild(C.el("p", "tr-block-title", "材質證明需求"));
      box.appendChild(C.el("p", "material-text", r.material_note));
      return box;
    },
    // ---------- 測試報告 ----------
    testReportNames: function (r) {
      var list = (r && r.request_test_reports || []).map(function (t) { return (t.source ? t.source + " " : "") + t.name; });
      if (r && r.test_report_other) list.push("其他：" + r.test_report_other);
      return list;
    },
    // 明細裡的「測試報告」清單（報告名稱與試驗日期）
    testReportBlock: function (r) {
      var C = window.Common;
      var trs = (r && r.request_test_reports) || [];
      if (!trs.length && !(r && r.test_report_other)) return document.createDocumentFragment();
      var box = C.el("div", "tr-block");
      box.appendChild(C.el("p", "tr-block-title", "測試報告"));
      var ul = C.el("ul", "tr-items");
      trs.slice().sort(function (a, b) { return a.category < b.category ? -1 : a.category > b.category ? 1 : 0; }).forEach(function (t) {
        var li = C.el("li", "tr-item");
        var head = C.el("p", "tr-item-name");
        head.appendChild(C.el("span", "tr-item-cat", t.category));
        head.appendChild(document.createTextNode((t.source ? t.source + " " : "") + t.name +
          (t.test_date ? "（" + String(t.test_date).slice(0, 10).replace(/-/g, ".") + "）" : "")));
        li.appendChild(head);
        ul.appendChild(li);
      });
      if (r.test_report_other) {
        var li = C.el("li", "tr-item");
        var head = C.el("p", "tr-item-name");
        head.appendChild(C.el("span", "tr-item-cat", "其他"));
        head.appendChild(document.createTextNode(r.test_report_other));
        li.appendChild(head);
        ul.appendChild(li);
      }
      box.appendChild(ul);
      return box;
    },
    // 需求格式含 3D 原始檔（可直接修改與重製，外流風險最高）
    SOURCE_FORMAT: "3D 原始檔",
    hasSource: function (r) {
      return Boolean(r && r.formats && r.formats.indexOf("3D 原始檔") !== -1);
    },
    // 卡片上單號下方的標記：3D 原始檔（紅）、外部用途（橘）
    flags: function (r) {
      var C = window.Common;
      if (!C.hasSource(r) && !(r && r.is_external)) return null;
      var box = C.el("span", "item-flags");
      if (C.hasSource(r)) {
        var b = C.el("span", "badge source-badge", "3D 原始檔");
        b.setAttribute("title", "含 3D 原始檔：可直接修改與重製");
        box.appendChild(b);
      }
      if (r.is_external) box.appendChild(C.el("span", "badge external-badge", "外部用途"));
      return box;
    },
    // 簽核、發放卡片上的紅色提醒
    sourceAlert: function (who) {
      var p = window.Common.el("p", "source-alert",
        who === "dcc" ? "含 3D 原始檔：請只發放核准的範圍，並確認發放方式與對象。"
                      : "含 3D 原始檔：可直接修改與重製，外流風險最高。請確認用途與對象再核准。");
      p.setAttribute("role", "note");
      return p;
    },
    // 文管休假：away_until 是 'infinity' 或今天（含）以後
    isAway: function (until) {
      return Boolean(until) && (until === "infinity" || until >= window.Common.todayTaipei());
    },
    awayText: function (until) {
      if (!window.Common.isAway(until)) return "";
      return until === "infinity" ? "休假中，直到關掉休假模式" : "休假中，到 " + until.slice(5).replace("-", "/") + "（含）";
    },
    // 文管休假模式開關（文管發放分頁：自己；管理設定：系統管理員替文管設定）
    // user：{ id, away_until }；self：是不是自己；onSaved(新值)
    awayControl: function (client, user, self, onSaved) {
      var C = window.Common;
      var box = C.el("div", "away-box");
      var DESC = "不會收到「待發放」的 LINE 通知；打開系統仍可處理。所有文管都休假時，通知照常發給全部文管。";
      var sw = null, barText = null, barBtn = null;
      if (self) {
        // 文管自己：平常只是一條細工具列，按「設定休假」要再確認，避免滑過去誤開、漏接通知
        var bar = C.el("div", "away-bar");
        barText = C.el("span", "away-bar-text");
        barBtn = C.el("button", "secondary small away-toggle");
        barBtn.type = "button";
        bar.appendChild(barText);
        bar.appendChild(barBtn);
        box.appendChild(bar);
      } else {
        var row = C.el("label", "switch-row compact");
        var text = C.el("span", "switch-text");
        text.appendChild(C.el("span", "switch-title", "休假模式"));
        text.appendChild(C.el("span", "switch-desc", "開啟後" + DESC));
        row.appendChild(text);
        sw = C.el("input", "switch away-switch");
        sw.type = "checkbox";
        sw.setAttribute("role", "switch");
        row.appendChild(sw);
        box.appendChild(row);
      }

      var dateRow = C.el("div", "away-until");
      var id = "away-until-" + user.id;
      var lab = C.el("label", "away-until-label", "休假到（含當天，不填＝" + (self ? "直到按「恢復通知」" : "直到關掉") + "）");
      lab.setAttribute("for", id);
      var date = C.el("input", "away-date");
      date.type = "date";
      date.id = id;
      dateRow.appendChild(lab);
      dateRow.appendChild(date);
      box.appendChild(dateRow);
      var status = C.el("p", "away-status");
      status.setAttribute("aria-live", "polite");
      box.appendChild(status);

      function paint() {
        var on = C.isAway(user.away_until);
        if (sw) sw.checked = on;
        if (barText) {
          barText.replaceChildren();
          if (on) { barText.appendChild(C.el("strong", null, "休假模式開啟中")); barText.appendChild(document.createTextNode("・已暫停待發放通知")); }
          else barText.textContent = "接收 LINE 待發放通知中";
          barBtn.textContent = on ? "恢復通知" : "設定休假";
          barBtn.className = "secondary small away-toggle";   // 藍色主按鈕留給卡片上的「確認已發放」
        }
        box.classList.toggle("is-on", on);
        dateRow.hidden = !on;
        date.min = C.todayTaipei();
        date.value = on && user.away_until !== "infinity" ? user.away_until : "";
        status.className = "away-status";
        status.textContent = C.awayText(user.away_until);
      }
      var ctl = sw || barBtn;
      async function save(until) {
        ctl.disabled = true;
        date.disabled = true;
        var args = { p_until: until };
        if (!self) args.p_user_id = user.id;
        var res = await client.rpc("set_away", args);
        ctl.disabled = false;
        date.disabled = false;
        if (res.error) {
          paint();
          status.className = "away-status is-error";
          status.textContent = C.describeError(res.error);
          return;
        }
        user.away_until = until;
        paint();
        if (onSaved) onSaved(until);
      }
      if (sw) sw.addEventListener("change", function () { save(sw.checked ? "infinity" : null); });
      else barBtn.addEventListener("click", async function () {
        if (C.isAway(user.away_until)) { save(null); return; }
        if (await C.confirm({ title: "開啟休假模式？", body: "開啟後你" + DESC, ok: "開啟休假模式" })) save("infinity");
      });
      date.addEventListener("change", function () {
        if (date.value && date.value < C.todayTaipei()) { date.value = ""; return; }
        save(date.value || "infinity");
      });
      paint();
      return box;
    },
    showMessage: function (el, type, text) {
      el.className = "message " + type;
      el.textContent = text;
      el.hidden = false;
    },
    // 讀取失敗：錯誤訊息＋「再試一次」（按了先收起訊息再重新讀取）。
    // 加上 load-error：清單重新讀取成功時只收起這種錯誤，簽核、發放失敗的訊息留著
    showRetry: function (el, text, retry) {
      el.className = "message error load-error";
      el.replaceChildren();
      var t = document.createElement("span");
      t.className = "message-text";
      t.textContent = text;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "message-link";
      b.textContent = "再試一次";
      b.addEventListener("click", function () { window.Common.hideMessage(el); retry(); });
      el.appendChild(t);
      el.appendChild(b);
      el.hidden = false;
    },
    // 清單沒有資料時的空狀態（細線圖示＋說明）；action＝{ text, href } 時多一個前往的按鈕
    showEmpty: function (el, title, hint, action) {
      el.className = "empty-state";
      el.replaceChildren();
      var t = document.createElement("p");
      t.className = "empty-title";
      t.textContent = title;
      el.appendChild(t);
      if (hint) {
        var h = document.createElement("p");
        h.className = "empty-hint";
        h.textContent = hint;
        el.appendChild(h);
      }
      if (action) {
        var a = document.createElement("a");
        a.className = "secondary small empty-action";
        a.href = action.href;
        a.textContent = action.text;
        el.appendChild(a);
      }
      el.hidden = false;
    },
    hideMessage: function (el) {
      el.hidden = true;
      el.textContent = "";
    },
    // 新產品開發的「董事長」關卡對外顯示為「最高主管」；資料庫內部代碼（狀態「待董事長批示」、
    // 既有簽核紀錄）不改，顯示前一律經過這裡換字。
    relabel: function (s) { return typeof s === "string" ? s.replace(/董事長/g, "最高主管") : s; },
    describeError: function (error) {
      if (!error) return "發生未知錯誤，請稍後再試。";
      var msg = String(error.message || "");
      for (var key in CONSTRAINT_MESSAGES) {
        if (msg.indexOf(key) !== -1) return CONSTRAINT_MESSAGES[key];
      }
      if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return "無法連線到伺服器，請檢查網路後再試。";
      if (error.code === "42501" && !/[一-鿿]/.test(msg)) return "沒有權限執行這個動作。";
      if (error.code === "PGRST301" || /JWT/i.test(msg)) return "登入已過期，請重新開啟頁面。";
      // 資料庫函式回傳的中文訊息直接顯示；英文或技術訊息不給使用者看（記在主控台）
      // （資料庫訊息裡的舊名稱「開發確認」對外一律寫「新產品開發」）
      if (msg && /[一-鿿]/.test(msg)) return msg.replace(/開發確認/g, "新產品開發");
      if (msg) console.warn("未對應的錯誤訊息", error);
      return "操作沒有完成，請再試一次；一直失敗請按頁尾「回報問題」。";
    },
    // 請後端發送待發的 LINE 通知（失敗不影響畫面，下次動作時會再補發）
    triggerNotify: function () {
      var cfg = window.APP_CONFIG;
      try {
        fetch(cfg.supabaseUrl + "/functions/v1/line-notify", {
          method: "POST",
          headers: { apikey: cfg.supabaseKey },
          keepalive: true,
        }).catch(function (err) { console.warn("LINE 通知觸發失敗", err); });
      } catch (err) {
        console.warn("LINE 通知觸發失敗", err);
      }
    },
    // ---------- 從 LINE 通知直接打開某張單（網址帶 ?tab=…&doc=單號） ----------
    // 只記下「要找哪個分頁的哪張單」；清單畫好後由 revealDoc 捲過去、展開並短暫標示。
    // 「待我簽核」「文管發放」登入時會先載入一次、切到分頁再載入一次，所以標示後 3 秒內重畫也會再標一次。
    pendingDoc: null,
    setPendingDoc: function (tab, doc) {
      this.pendingDoc = tab && doc ? { tab: tab, doc: doc, shownAt: 0 } : null;
    },
    revealDoc: function (tab, listEl, msgEl) {
      var p = this.pendingDoc;
      if (!p || p.tab !== tab) return;
      var view = listEl.closest("section");
      if (view && view.hidden) return;                       // 分頁還沒顯示：等下一次載入
      if (p.shownAt && Date.now() - p.shownAt > 3000) { this.pendingDoc = null; return; }
      var item = Array.prototype.find.call(listEl.children, function (li) { return li.dataset.doc === p.doc; });
      if (!item) {
        this.pendingDoc = null;
        if (msgEl && listEl.children.length) {
          this.showMessage(msgEl, "notice", "單號 " + p.doc + " 已不在這個清單裡，可能已經有人處理了。");   // 用 notice：清單重新載入時不會被清掉
        }
        return;
      }
      if (!p.shownAt) p.shownAt = Date.now();
      var head = item.querySelector('.item-head[aria-expanded="false"], .detail-toggle[aria-expanded="false"]');
      if (head) head.click();
      item.classList.add("spotlight");
      setTimeout(function () { item.classList.remove("spotlight"); }, 2600);
      requestAnimationFrame(function () { item.scrollIntoView({ block: "start", behavior: "smooth" }); });
    },
    // ---------- 頁內確認面板（取代瀏覽器原生的確認視窗） ----------
    // 用法：if (!(await C.confirm({ title, body, ok, danger }))) return;
    // 手機上從下方滑出、電腦上置中；Esc 或點背景＝取消；關閉後焦點回到原本的按鈕。
    confirm: function (opts) {
      opts = opts || {};
      var sheet = document.getElementById("confirm-sheet");
      if (!sheet) {
        sheet = document.createElement("div");
        sheet.id = "confirm-sheet";
        sheet.className = "sheet-backdrop";
        sheet.hidden = true;
        sheet.innerHTML =
          '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" aria-describedby="sheet-body">' +
          '<h3 id="sheet-title" class="sheet-title"></h3><p id="sheet-body" class="sheet-body"></p>' +
          '<label class="sheet-check" hidden><input type="checkbox" class="sheet-check-box"><span class="sheet-check-text"></span></label>' +
          '<div class="sheet-actions"><button type="button" class="secondary sheet-cancel">取消</button>' +
          '<button type="button" class="primary sheet-ok"></button></div></div>';
        document.body.appendChild(sheet);
      }
      var okBtn = sheet.querySelector(".sheet-ok"), cancelBtn = sheet.querySelector(".sheet-cancel");
      sheet.querySelector(".sheet-title").textContent = opts.title || "確定嗎？";
      sheet.querySelector(".sheet-body").textContent = opts.body || "";
      sheet.querySelector(".sheet-body").hidden = !opts.body;
      // opts.check：要先勾選這句話才能按確定（例如釋出 3D 原始檔）
      var checkRow = sheet.querySelector(".sheet-check"), checkBox = sheet.querySelector(".sheet-check-box");
      checkRow.hidden = !opts.check;
      checkBox.checked = false;
      sheet.querySelector(".sheet-check-text").textContent = opts.check || "";
      okBtn.disabled = Boolean(opts.check);
      function onCheck() { okBtn.disabled = !checkBox.checked; }
      okBtn.textContent = opts.ok || "確定";
      okBtn.className = (opts.danger ? "danger-solid" : "primary") + " sheet-ok";
      cancelBtn.textContent = opts.cancel || "取消";
      var before = document.activeElement;
      document.body.appendChild(sheet);   // 移到最後：疊在其他面板（例如選主管）上面
      sheet.hidden = false;
      document.documentElement.classList.add("sheet-open");
      // 危險動作預設停在「取消」，避免手滑
      (opts.check ? checkBox : opts.danger ? cancelBtn : okBtn).focus();
      return new Promise(function (resolve) {
        function close(result) {
          sheet.hidden = true;
          document.documentElement.classList.remove("sheet-open");
          okBtn.removeEventListener("click", onOk);
          cancelBtn.removeEventListener("click", onCancel);
          sheet.removeEventListener("click", onBackdrop);
          checkBox.removeEventListener("change", onCheck);
          document.removeEventListener("keydown", onKey, true);
          if (before && before.focus && document.contains(before)) before.focus();
          resolve(result);
        }
        function onOk() { close(true); }
        function onCancel() { close(false); }
        function onBackdrop(e) { if (e.target === sheet) close(false); }
        function onKey(e) {
          if (e.key === "Escape") { e.preventDefault(); close(false); }
          if (e.key === "Tab") {   // 焦點只在對話框裡（勾選框、取消、確定）切換
            e.preventDefault();
            var list = [checkBox, cancelBtn, okBtn].filter(function (x) { return !x.disabled && !(x === checkBox && checkRow.hidden); });
            var i = list.indexOf(document.activeElement);
            list[(i + (e.shiftKey ? list.length - 1 : 1)) % list.length].focus();
          }
        }
        okBtn.addEventListener("click", onOk);
        cancelBtn.addEventListener("click", onCancel);
        sheet.addEventListener("click", onBackdrop);
        checkBox.addEventListener("change", onCheck);
        document.addEventListener("keydown", onKey, true);
      });
    },
    // ---------- 複製按鈕：按一下複製文字，圖示變成打勾 1.6 秒 ----------
    // label：按鈕文字（例如「複製單號」）；螢幕報讀器會聽到「已複製」
    // 載入中：先畫出清單卡片的骨架（灰色區塊），資料到了再換成內容；報讀器念「讀取中」
    skeletonList: function (n, label) {
      var card = '<div class="skel-card" aria-hidden="true"><div class="skel-row"><span class="skel w30"></span><span class="skel w18 pill"></span></div>' +
        '<span class="skel w70 lg"></span><span class="skel w45"></span></div>';
      var s = '<div class="skel-list" role="status"><span class="visually-hidden">' + (label || "讀取中…") + '</span>';
      for (var i = 0; i < (n || 2); i++) s += card;
      return s + '</div>';
    },
    // 訊息框正顯示動作結果（成功，或簽核、發放失敗）時為 true：清單空了也不要用空狀態蓋掉
    showsActionResult: function (msgEl) {
      return !msgEl.hidden && (msgEl.classList.contains("success") || msgEl.classList.contains("error") && !msgEl.classList.contains("load-error"));
    },
    // 清單讀取成功後：收起「讀取中」、空狀態與讀取錯誤（其他訊息留著）
    clearLoadMessage: function (msgEl) {
      if (["info", "empty-state", "load-error"].some(function (c) { return msgEl.classList.contains(c); })) window.Common.hideMessage(msgEl);
    },
    // 清單第一次載入：清單前面先放骨架；載入完成（成功或失敗）就拿掉
    listLoading: function (listEl, on, n) {
      var prev = listEl.previousElementSibling, has = !!prev && prev.classList.contains("skel-list");
      if (on && !has) listEl.insertAdjacentHTML("beforebegin", window.Common.skeletonList(n));
      if (!on && has) prev.remove();
      // 卡片只在清單第一次出現（骨架換成內容）時浮上來；之後重新整理、換篩選直接換內容
      if (on) listEl.classList.remove("settled");
      else if (has) setTimeout(function () { listEl.classList.add("settled"); }, 600);
    },
    copyButton: function (text, label) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.setAttribute("aria-label", label + "：" + text);
      var icon = document.createElement("span");
      icon.className = "copy-icon";
      icon.setAttribute("aria-hidden", "true");
      var word = document.createElement("span");
      word.className = "copy-word";
      word.textContent = label;
      var live = document.createElement("span");
      live.className = "visually-hidden";
      live.setAttribute("aria-live", "polite");
      btn.appendChild(icon);
      btn.appendChild(word);
      btn.appendChild(live);
      var timer = null;
      btn.addEventListener("click", function (e) {
        e.stopPropagation();   // 卡片標題本身也是按鈕：不要順便展開／收起
        window.Common.copyText(text).then(function (ok) {
          clearTimeout(timer);
          btn.classList.toggle("is-copied", ok);
          btn.classList.toggle("is-failed", !ok);
          word.textContent = ok ? "已複製" : "請長按選取";
          live.textContent = ok ? "已複製 " + text : "無法自動複製，請長按文字選取";
          timer = setTimeout(function () {
            btn.classList.remove("is-copied", "is-failed");
            word.textContent = label;
            live.textContent = "";
          }, 1600);
        });
      });
      return btn;
    },
    // 複製到剪貼簿；新版瀏覽器用 clipboard API，不支援時（部分 LINE 內建瀏覽器）退回舊方法
    copyText: function (text) {
      if (navigator.clipboard && window.isSecureContext) {
        return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallback(); });
      }
      return Promise.resolve(fallback());
      function fallback() {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
        ta.remove();
        return ok;
      }
    },
    // 「明細」展開鈕：卡片預設只顯示摘要與動作，按下才展開完整明細
    detailToggle: function (panel, id) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "detail-toggle";
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-controls", id);
      panel.id = id;
      panel.hidden = true;
      var label = document.createElement("span");
      label.textContent = "查看明細";
      btn.appendChild(label);
      var chev = document.createElement("span");
      chev.className = "chev";
      chev.setAttribute("aria-hidden", "true");
      btn.appendChild(chev);
      btn.addEventListener("click", function () {
        panel.hidden = !panel.hidden;
        btn.setAttribute("aria-expanded", String(!panel.hidden));
        label.textContent = panel.hidden ? "查看明細" : "收起明細";
      });
      return btn;
    },
    // 逐筆品項（新申請有 request_items；舊申請只有「品號/名稱」文字）
    itemRows: function (r) {
      var rows = r && (r.request_items || r.item_list);
      if (rows && rows.length) return rows.slice().sort(function (a, b) { return a.seq - b.seq; });
      return null;
    },
    // 第一筆＋另幾筆（卡片摘要用）。傳入申請單，或舊的品項文字
    itemsSummary: function (r) {
      var rows = typeof r === "object" ? this.itemRows(r) : null;
      if (rows) return rows[0].code + "　" + rows[0].name + (rows.length > 1 ? "（另 " + (rows.length - 1) + " 筆）" : "");
      var txt = typeof r === "object" ? this.textNeeds(r) : [];
      if (txt.length) return txt[0] + (txt.length > 1 ? "（另 " + (txt.length - 1) + " 項）" : "");
      var lines = String(typeof r === "object" ? r.items : r || "").split("\n").filter(function (l) { return l.trim(); });
      return (lines[0] || "") + (lines.length > 1 ? "（另 " + (lines.length - 1) + " 筆）" : "");
    },
    // 逐筆品項表：品號、品名／規格、備註；手動輸入的品號加上標示。舊申請顯示原本的文字
    itemTable: function (r) {
      var rows = this.itemRows(r);
      if (!rows && this.textNeeds(r).length) return document.createDocumentFragment();   // 只有材質證明、測試報告：沒有產品明細
      if (!rows) {
        var pre = document.createElement("pre");
        pre.className = "items-full";
        pre.textContent = r.items || "";
        return pre;
      }
      var ol = document.createElement("ol");
      ol.className = "item-table";
      ol.setAttribute("aria-label", "產品明細，共 " + rows.length + " 筆");
      rows.forEach(function (x, k) {
        var li = document.createElement("li");
        var seq = document.createElement("span");
        seq.className = "it-seq";
        seq.textContent = String(k + 1);
        var code = document.createElement("span");
        code.className = "it-code";
        code.textContent = x.code;
        if (!x.from_master) {
          var tag = document.createElement("span");
          tag.className = "item-src is-manual";
          tag.textContent = "手動輸入";
          code.appendChild(tag);
        }
        var name = document.createElement("span");
        name.className = "it-name";
        name.textContent = x.name;
        li.appendChild(seq);
        li.appendChild(code);
        li.appendChild(name);
        if (x.note) {
          var note = document.createElement("span");
          note.className = "it-note";
          note.textContent = "備註：" + x.note;
          li.appendChild(note);
        }
        ol.appendChild(li);
      });
      return ol;
    },
    // ---------- 急迫度：已等多久、離需要日期還有幾天 ----------
    // since：這一關開始等的時間（第一關＝送出、第二關＝第一關核准、發放＝第二關核准）
    // 回傳 { el: 標籤列, score: 越小越急, need: 需要日期, since }，清單用 compareUrgency 排序
    urgency: function (since, needDate) {
      var box = document.createElement("div");
      box.className = "urgency";
      var score = 3;
      var hours = since ? Math.max(0, (Date.now() - new Date(since).getTime()) / 3600000) : 0;
      var wait = hours < 1 ? "等待不到 1 小時" : hours < 24 ? "已等 " + Math.floor(hours) + " 小時" : "已等 " + Math.floor(hours / 24) + " 天";
      var w = document.createElement("span");
      w.className = "u-chip u-wait" + (hours >= 48 ? " u-late" : "");
      w.textContent = wait;
      box.appendChild(w);
      if (hours >= 48) score = 2;
      var need = needDate ? String(needDate).slice(0, 10) : "";
      if (need) {
        var days = Math.round((Date.parse(need + "T00:00:00Z") - Date.parse(this.todayTaipei() + "T00:00:00Z")) / 86400000);
        var n = document.createElement("span");
        var md = need.slice(5).replace("-", "/");
        if (days < 0) { n.className = "u-chip u-need u-over"; n.textContent = "需要日期已過 " + (-days) + " 天"; score = 0; }
        else if (days === 0) { n.className = "u-chip u-need u-over"; n.textContent = "今天就要（" + md + "）"; score = 0; }
        else if (days <= 2) { n.className = "u-chip u-need u-soon"; n.textContent = "需要日期剩 " + days + " 天（" + md + "）"; score = Math.min(score, 1); }
        else { n.className = "u-chip u-need"; n.textContent = "需要 " + md; }
        box.appendChild(n);
      }
      return { el: box, score: score, need: need || "9999-12-31", since: since || "" };
    },
    // 排序：需要日期已到或快到的最前面，再來是等超過 2 天的，其餘依等待時間（越久越前面）
    compareUrgency: function (a, b) {
      if (a.score !== b.score) return a.score - b.score;
      if (a.score <= 1 && a.need !== b.need) return a.need < b.need ? -1 : 1;
      return a.since < b.since ? -1 : a.since > b.since ? 1 : 0;
    },
    // 文字裡的 http(s) 網址變成可以點的連結（其餘一律當純文字，避免 XSS）
    linkify: function (text) {
      var frag = document.createDocumentFragment();
      String(text || "").split(/(https?:\/\/[^\s<>"'，。、）]+)/).forEach(function (part, i) {
        if (i % 2 === 1) {
          var a = document.createElement("a");
          a.href = part;
          a.textContent = part;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.className = "text-link";
          frag.appendChild(a);
        } else if (part) {
          frag.appendChild(document.createTextNode(part));
        }
      });
      return frag;
    },
    // 分頁上的待辦數字（待我簽核、文管發放、管理設定、我的申請的新進度），
    // 加總後顯示在 App 圖示角標與視窗標題，例如「(3) 圖面資料申請」
    setTabCount: function (key, n) {
      var C = window.Common;
      n = Math.max(0, Number(n) || 0);
      C._tabCounts[key] = n;
      var el = document.getElementById(key + "-count");
      if (el) { el.textContent = n ? String(n) : ""; el.hidden = !n; }
      C.refreshBadge();
    },
    _tabCounts: {},
    badgeTotal: function () {
      var t = window.Common._tabCounts;
      return Object.keys(t).reduce(function (s, k) { return s + t[k]; }, 0);
    },
    refreshBadge: function () {
      var total = window.Common.badgeTotal();
      var base = document.title.replace(/^\(\d+\) /, "");
      document.title = total ? "(" + total + ") " + base : base;
      // App 圖示角標：iPhone（加入主畫面、允許通知後）與電腦版 Chrome／Edge 支援；不支援就略過
      var nav = window.navigator;
      try {
        var p = total ? (nav.setAppBadge && nav.setAppBadge(total)) : (nav.clearAppBadge && nav.clearAppBadge());
        if (p && p.catch) p.catch(function () { /* 不支援或沒有權限 */ });
      } catch (e) { /* 不支援就算了 */ }
    },
    // 只存在這台手機上的小資料（草稿、上次選的部門）；瀏覽器不允許時就當作沒有
    store: {
      get: function (key) {
        try { var v = window.localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
      },
      set: function (key, value) {
        try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 不能存就算了 */ }
      },
      remove: function (key) {
        try { window.localStorage.removeItem(key); } catch (e) { /* 不能刪就算了 */ }
      },
    },
    STATUS_CLASS: {
      "申請主管簽核中": "s-review",
      "核發主管簽核中": "s-review",
      "待文管發放": "s-issue",
      "已發放結案": "s-done",
      "已駁回": "s-rejected",
      "已撤回": "s-withdrawn",
    },
    // 畫面上顯示的狀態名稱：資料庫的狀態值不變（SQL 與程式判斷都用原字串），只改顯示用語
    STATUS_LABEL: { "申請主管簽核中": "部門主管簽核中" },
    statusLabel: function (s) { return window.Common.STATUS_LABEL[s] || s; },
    // 只有日期的欄位（需要日期）：資料庫給 2026-12-20，畫面一律寫斜線
    dateText: function (d) { return d ? String(d).slice(0, 10).replace(/-/g, "/") : ""; },
    // 簽核、發放卡片的摘要列：申請人（部門）・資料別・格式・用途；外部用途再加一行外發對象（收合時也看得到）
    requestMeta: function (r) {
      var C = window.Common, frag = document.createDocumentFragment();
      var dept = (r.department ? r.department.name : "") + (r.department_other ? "（" + r.department_other + "）" : "");
      var p = C.el("p", "item-meta", (r.applicant ? r.applicant.display_name : "") + "（" + dept + "）・" + r.data_types.join("、") + "・");
      C.appendFormats(p, r);
      p.appendChild(document.createTextNode("・" + r.purpose + (r.purpose_other ? "（" + r.purpose_other + "）" : "")));
      frag.appendChild(p);
      if (r.is_external && r.external_note) {
        var to = C.el("p", "item-meta item-to");
        to.appendChild(C.el("span", "item-to-k", "外發對象："));
        to.appendChild(document.createTextNode(r.external_note));
        frag.appendChild(to);
      }
      return frag;
    },
    // 摘要列的需求格式：每個格式各自不斷行（「3D 原始檔」不會被拆成兩行），格式之間可以換行
    appendFormats: function (p, r) {
      r.formats.forEach(function (f, i) {
        if (i) p.appendChild(document.createTextNode("、"));
        p.appendChild(window.Common.el("span", "fmt", f === "其他" && r.format_other ? "其他（" + r.format_other + "）" : f));
      });
      return p;
    },
    // 網頁版本（取自 <script src="common.js?v=數字">），顯示在頁尾，回報問題時用來確認是不是舊版
    version: (function () {
      var s = document.querySelector('script[src*="common.js?v="]');
      var m = s && s.getAttribute("src").match(/[?&]v=(\d+)/);
      return m ? m[1] : "";
    })(),
    // 頁面放到背景（切到別的 App、手機鎖定）超過 ms 毫秒再回來時呼叫 fn，用來更新清單
    onReturn: function (fn, ms) {
      var hiddenAt = 0;
      document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
        if (hiddenAt && Date.now() - hiddenAt >= ms) fn();
        hiddenAt = 0;
      });
    },
  };
  // ---------- 外觀：跟隨系統／淺色／深色（記在這支手機，申請頁與管理看板共用） ----------
  function applyTheme(t) {
    var root = document.documentElement;
    if (t === "light" || t === "dark") root.setAttribute("data-theme", t); else root.removeAttribute("data-theme");
    var dark = t === "dark" || (t !== "light" && window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
    document.querySelectorAll('meta[name="theme-color"]').forEach(function (m) {
      // 跟隨系統時還原成兩個 media 條件各自的顏色
      m.content = t === "light" || t === "dark" ? (dark ? "#16181b" : "#ffffff") : (/dark/.test(m.media) ? "#16181b" : "#ffffff");
    });
  }
  document.querySelectorAll("[data-theme-pick]").forEach(function (box) {
    var cur;
    try { cur = localStorage.getItem("app-theme") || "auto"; } catch (e) { cur = "auto"; }
    function mark() {
      box.querySelectorAll("[data-theme-opt]").forEach(function (b) {
        var on = b.getAttribute("data-theme-opt") === cur;
        b.setAttribute("aria-checked", String(on)); b.tabIndex = on ? 0 : -1;
      });
    }
    function pick(v) {
      cur = v;
      try { if (v === "auto") localStorage.removeItem("app-theme"); else localStorage.setItem("app-theme", v); } catch (e) { /* 無痕模式存不了：這次有效 */ }
      applyTheme(v); mark();
    }
    box.addEventListener("click", function (e) { var b = e.target.closest("[data-theme-opt]"); if (b) pick(b.getAttribute("data-theme-opt")); });
    // 方向鍵在三個選項間移動（radiogroup 的慣例）
    box.addEventListener("keydown", function (e) {
      var opts = Array.prototype.slice.call(box.querySelectorAll("[data-theme-opt]")), i = opts.indexOf(document.activeElement);
      var step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (i < 0 || !step) return;
      e.preventDefault();
      var n = opts[(i + step + opts.length) % opts.length]; pick(n.getAttribute("data-theme-opt")); n.focus();
    });
    mark();
  });
  document.querySelectorAll("[data-app-version]").forEach(function (el) {
    if (window.Common.version) el.textContent = "版本 v" + window.Common.version;
  });
})();
