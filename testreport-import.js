// 測試報告匯入：把 PowerShell 匯出的 PDF 清單（FullName, Name, LastWriteTime, Length）整理成測試報告資料
// 從資料夾與檔名讀出：試驗日期、架體（施工架／支撐架）、管徑、尺寸（長×寬）、高度、材質、樣式、語言、發票章。
// - 同一天、同規格、同一份（-1、-2）的中文版、英文版、發票章版合成一筆報告，底下列出各個檔案。
// - 只收試驗日期在近 N 年內的；檔名有「不提供」「NG」的不收；資料夾寫「僅提供給」的收進來但先停用。
// - 「Material Certificate」（材質證明，不是架子試驗）不收。
// 申請頁與測試都會用到：瀏覽器是 window.TestReportImport，Node 是 module.exports。
(function (root) {
  "use strict";

  function num(s) { return Math.round(parseFloat(s) * 1000) / 1000; }
  function fmt(n) { return String(n); }
  function toMeter(n) { return n > 20 ? num(n / 1000) : num(n); }   // 1829 → 1.829
  function pad(n) { return String(n).padStart(2, "0"); }

  // 日期：2025.06.20、2025.6.2、(20190614)、民國 100.03.15
  function findDate(text) {
    var m = /(?:^|[^\d])((?:19|20)\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})(?!\d)/.exec(text);
    if (m) return m[1] + "-" + pad(m[2]) + "-" + pad(m[3]);
    m = /(?:^|[^\d])((?:19|20)\d{2})(\d{2})(\d{2})(?!\d)/.exec(text);
    if (m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) return m[1] + "-" + m[2] + "-" + m[3];
    m = /(?:^|[^\d])(\d{2,3})\.(\d{2})\.(\d{2})(?!\d)/.exec(text);
    if (m && +m[1] >= 80 && +m[1] <= 130) return (+m[1] + 1911) + "-" + m[2] + "-" + m[3];
    return null;
  }

  // 尺寸：1.8x1.8m、1.5mx1.5m、1.8 x 1.2xH5.0m、1829x1200、長：1.8m寬：1.2m高：5.0m
  function findSizes(text) {
    var sizes = [], height = null, m;
    var t = text.replace(/φ\s*\d+(?:\.\d+)?/g, " ").replace(/Ø\s*\d+(?:\.\d+)?/g, " ");
    var re1 = /長\s*[:：]\s*(\d+(?:\.\d+)?)\s*m?\s*寬\s*[:：]\s*(\d+(?:\.\d+)?)\s*m?(?:\s*高\s*[:：]\s*(\d+(?:\.\d+)?)\s*m?)?/g;
    while ((m = re1.exec(t))) { add(m[1], m[2]); if (m[3]) height = num(m[3]); }
    var re2 = /(\d+(?:\.\d+)?)\s*m?\s*[xX×]\s*(\d+(?:\.\d+)?)\s*m?(?:\s*[xX×]\s*H?\s*(\d+(?:\.\d+)?)\s*m)?/g;
    while ((m = re2.exec(t))) {
      var a = parseFloat(m[1]), b = parseFloat(m[2]);
      if (!(a > 0 && b > 0)) continue;
      if (a < 0.3 && b < 0.3) continue;
      if ((a >= 20 && a < 300) || (b >= 20 && b < 300)) continue;   // 48.6 x 2.3t 這類管徑×厚度
      add(m[1], m[2]);
      if (m[3]) height = toMeter(parseFloat(m[3]));
    }
    var hm = /高\s*[:：]?\s*(\d+(?:\.\d+)?)\s*m/.exec(t) || /\bH\s*(\d+(?:\.\d+)?)\s*m/i.exec(t);
    if (!height && hm) height = num(hm[1]);
    function add(x, y) {
      var a = toMeter(parseFloat(x)), b = toMeter(parseFloat(y));
      if (a > 6 || b > 6) return;
      var s = fmt(Math.max(a, b)) + "×" + fmt(Math.min(a, b));   // 大的在前：1.5x1.8 與 1.8x1.5 視為同一種
      if (sizes.indexOf(s) === -1) sizes.push(s);
    }
    return { sizes: sizes, height: height };
  }

  function findDia(text, category) {
    var m = /(?:φ|Ø)\s*(48\.6|48\.4|60\.2|60)/.exec(text) || /(48\.6|48\.4|60\.2)(?!\d)/.exec(text);
    if (m) return m[1] === "60" ? 60.2 : m[1] === "48.4" ? 48.6 : num(m[1]);   // 48.4 是特殊用途，一般標 48.6
    if (/(?:^|[^\d.])60\s*(?:mm)?\s*(?:圓盤|Ring)/.test(text)) return 60.2;
    if (/(?:^|[^\d.])48\s*(?:圓盤|Ring)/.test(text)) return 48.6;
    return category === "施工架" ? 48.6 : null;
  }

  function findMaterial(text) {
    var m = /主架\s*(STK\s*\d{3})/i.exec(text) || /(STK\s*\d{3}|SM\s*\d{3}[A-C]?|SGH\s*\d{3}|SS\s*\d{3})/i.exec(text);
    return m ? m[1].replace(/\s+/g, "").toUpperCase() : null;
  }

  var VARIANTS = [
    ["新式交叉扶手", /新式交叉扶手|新款交叉扶手/], ["舊款交叉扶手", /舊款交叉扶手/],
    ["交叉扶手", /交叉扶手/], ["交叉拉桿", /交叉拉桿/], ["有補強", /有補強/],
    ["無斜桿", /無斜桿/], ["有斜桿", /有斜桿/], ["力固", /力固/], ["輕型", /輕型/], ["搭架品", /搭架品/],
    ["標準架", /標準架|標準支撐架/], ["三跨×二跨", /三跨\s*[xX×]\s*二跨/], ["成川製鋼管", /成川/],
    ["配置圖", /測試配置/],
  ];
  function findVariants(text) {
    var out = [];
    VARIANTS.forEach(function (v) {
      if (!v[1].test(text)) return;
      if (v[0] === "交叉扶手" && (out.indexOf("新式交叉扶手") !== -1 || out.indexOf("舊款交叉扶手") !== -1)) return;
      out.push(v[0]);
    });
    var y = /(20\d{2})年生產材料/.exec(text);
    if (y) out.push(y[1] + " 年生產材料");
    return out;
  }

  function fileLabel(name) {
    var lang = /英文|English/i.test(name) ? "英文" : /中文/.test(name) ? "中文" : "報告";
    var stamp = /發票章/.test(name) ? "（發票章）" : "";
    return lang + stamp;
  }
  // 同一天同規格的第幾份：-1-中文、中文-1、)-2、-1(中文版)；不含日期裡的 -
  function partNo(name) {
    var n = name.replace(/\.pdf$/i, "").replace(/\(\d{8}\)/g, "");
    var m = /(?:^|[^\d.])[-－]\s*(\d)(?!\d)(?=\s*(?:[(（\-－]|中文|英文|\.|$))/.exec(n);
    return m ? +m[1] : null;
  }

  function category(rel) {
    if (/支撐架|標準架/.test(rel.split("\\")[0])) return "支撐架";
    if (/施工架/.test(rel.split("\\")[0])) return "施工架";
    if (/支撐架/.test(rel)) return "支撐架";
    if (/施工架/.test(rel)) return "施工架";
    return "其他";
  }

  // 解析一個檔案。rel：相對於報告資料夾的路徑（用 \ 分隔）
  function parseFile(rel) {
    var parts = rel.split("\\");
    var name = parts[parts.length - 1];
    var folders = parts.slice(0, -1);
    var all = rel;
    var skip = null;
    if (/Material Certificate/i.test(all)) skip = "材質證明（不是架子試驗）";
    else if (/(^|[\s\\])NG(?![A-Za-z])|不提供/.test(name)) skip = "標示不提供";
    // 試驗日期：以報告資料夾（最外層有日期的資料夾）為準；資料夾沒有日期才看檔名
    var date = null;
    for (var i = 0; !date && i < folders.length; i++) date = findDate(folders[i]);
    if (!date) date = findDate(name);
    var cat = category(rel);
    var leaf = folders.slice(1).join(" ") + " " + name;   // 第一層是架體資料夾（例如「圓盤系統施工架48.6」），不拿來判斷管徑
    var sz = findSizes(name);
    if (!sz.sizes.length) sz = findSizes(leaf);
    var dia = findDia(name, null) || findDia(leaf, cat);
    var restricted = /僅提供給\s*([^\d\\]+?)(?=\d|\\|$)/.exec(all);
    return {
      rel: rel, name: name, date: date, category: cat, kind: /Materials Testing/i.test(all) ? "材料試驗" : "架體試驗",
      dia: dia, sizes: sz.sizes, height: sz.height, material: findMaterial(name) || findMaterial(leaf),
      variants: findVariants(leaf), label: fileLabel(name), part: partNo(name),
      restricted: restricted ? "僅提供給" + restricted[1].trim() : null, skip: skip,
    };
  }

  function specKey(f) {
    return [f.category, f.kind, f.dia || "", f.sizes.slice().sort().join("+"), f.material || "", f.variants.slice().sort().join("+")].join("|");
  }

  function reportName(r) {
    var s = (r.dia ? "φ" + fmt(r.dia) + " " : "") + "圓盤系統" + r.category;
    if (r.sizes.length) s += " " + r.sizes.join("＋") + "m";
    if (r.height) s += " H" + fmt(r.height) + "m";
    if (r.material) s += "（" + r.material + "）";
    if (r.variants.length) s += " " + r.variants.join("・");
    if (r.part) s += " 第" + r.part + "份";
    return s;
  }

  // rows：[{FullName, Name, LastWriteTime, Length}]；base：報告資料夾的完整路徑；years：只收近幾年；today：yyyy-mm-dd
  function build(rows, base, years, today) {
    var b = String(base || "").replace(/[\\/]+$/, "");
    var cutoff = (+today.slice(0, 4) - years) + today.slice(4);
    var skipped = { outside: 0, old: 0, nodate: 0, excluded: 0, notpdf: 0 };
    var skippedFiles = [];
    var groups = {};
    rows.forEach(function (row) {
      var full = String(row.FullName || row.fullname || "").trim();
      if (!/\.pdf$/i.test(full)) { skipped.notpdf++; return; }
      if (b && full.toLowerCase().indexOf(b.toLowerCase() + "\\") !== 0) { skipped.outside++; return; }
      var rel = b ? full.slice(b.length + 1) : full;
      var f = parseFile(rel);
      if (f.skip) { skipped.excluded++; skippedFiles.push({ rel: rel, why: f.skip }); return; }
      if (!f.date) { skipped.nodate++; skippedFiles.push({ rel: rel, why: "找不到日期" }); return; }
      if (f.date < cutoff) { skipped.old++; return; }
      if (f.date > today) { skipped.nodate++; skippedFiles.push({ rel: rel, why: "日期在未來" }); return; }
      var key = f.date + "|" + specKey(f) + "|" + (f.part || "");
      var g = groups[key];
      if (!g) {
        g = groups[key] = {
          source_key: key, category: f.category, kind: f.kind, test_date: f.date, dia: f.dia, sizes: f.sizes, height: f.height,
          material: f.material, variants: f.variants, part: f.part, restricted: f.restricted, files: [], spec_key: specKey(f),
        };
      }
      if (!g.height && f.height) g.height = f.height;
      if (!g.restricted && f.restricted) g.restricted = f.restricted;
      var label = f.label, n = 2;
      while (g.files.some(function (x) { return x.label === label; })) label = f.label + " " + (n++);
      g.files.push({ label: label, rel_path: rel });
    });
    var order = { "中文": 1, "中文（發票章）": 2, "英文": 3, "英文（發票章）": 4, "報告": 5, "報告（發票章）": 6 };
    var reports = Object.keys(groups).map(function (k) {
      var g = groups[k];
      g.files.sort(function (a, c) { return (order[a.label] || 9) - (order[c.label] || 9) || (a.label < c.label ? -1 : 1); });
      g.name = reportName(g);
      return g;
    }).sort(function (a, c) { return a.test_date < c.test_date ? 1 : a.test_date > c.test_date ? -1 : a.name < c.name ? -1 : 1; });
    return { reports: reports, skipped: skipped, skippedFiles: skippedFiles, cutoff: cutoff };
  }

  var api = { parseFile: parseFile, build: build, findDate: findDate, findSizes: findSizes, findDia: findDia, findMaterial: findMaterial, reportName: reportName };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TestReportImport = api;
})(this);
