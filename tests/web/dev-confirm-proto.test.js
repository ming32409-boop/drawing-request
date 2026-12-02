// 開發確認原型（prototype/dev-confirm）的端對端測試
// - 不需要資料庫：Playwright 直接從磁碟回應網頁檔案。
// - pdf.js 從 tests/node_modules/pdfjs-dist 提供（npm install 會裝）；沒有的話略過「上傳 PDF」那一段。
// 執行：cd tests && node web/dev-confirm-proto.test.js
// 想看截圖：SHOTS=/某個資料夾 node web/dev-confirm-proto.test.js
"use strict";
const { chromium, devices } = require("playwright");
const fs = require("fs"), path = require("path"), os = require("os");

const ROOT = path.resolve(__dirname, "../..");
const SHOTS = process.env.SHOTS || "";
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
let PDFJS = null;
try { PDFJS = path.dirname(require.resolve("pdfjs-dist/build/pdf.min.js")); } catch (e) { /* 沒裝就略過 */ }

let passed = 0;
function ok(cond, msg) {
  if (!cond) throw new Error("失敗：" + msg);
  passed++; console.log("  ✓ " + msg);
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices["iPhone 13"], deviceScaleFactor: 1, acceptDownloads: true });
  await ctx.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === "cdn.jsdelivr.net" && PDFJS) {
      return route.fulfill({ body: fs.readFileSync(path.join(PDFJS, path.basename(u.pathname))), contentType: "application/javascript" });
    }
    if (u.hostname === "proto.test") {
      let p = path.join(ROOT, decodeURIComponent(u.pathname));
      if (p.endsWith("/")) p += "index.html";
      if (!p.startsWith(ROOT) || !fs.existsSync(p)) return route.fulfill({ status: 404, body: "not found" });
      return route.fulfill({ body: fs.readFileSync(p), contentType: TYPES[path.extname(p)] || "application/octet-stream" });
    }
    return route.abort();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let n = 0;
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, String(++n).padStart(2, "0") + "-" + name + ".png"), fullPage: true }); };
  const as = async (who) => { await page.selectOption("#who", who); await page.waitForTimeout(250); };
  // 等狀態變成預期值（畫面是非同步重畫的），最多 5 秒
  const isStatus = (want) => page.waitForFunction((w) => {
    const b = document.querySelector(".page-head .badge"); return b && b.textContent.trim() === w;
  }, want, { timeout: 5000 }).then(() => true, () => false);
  async function sign() {
    await page.waitForSelector(".sig-ov canvas");
    await page.waitForTimeout(150);
    const b = await page.locator(".sig-ov canvas").boundingBox();
    const y = b.y + b.height * 0.55;
    await page.mouse.move(b.x + b.width * 0.2, y); await page.mouse.down();
    for (let i = 0; i <= 24; i++) await page.mouse.move(b.x + b.width * (0.2 + i * 0.025), y - Math.sin(i / 2) * 35, { steps: 2 });
    await page.mouse.up();
    await page.click(".sig-ov [data-ok]");
    await page.waitForSelector(".sig-ov", { state: "detached" });
    await page.waitForSelector(".p-steps");
  }

  console.log("開發確認原型");
  await page.goto("https://proto.test/prototype/dev-confirm/");
  await page.waitForSelector(".p-card");
  await page.click('[data-f="all"]');
  ok(await page.locator(".p-card").count() === 2, "第一次開啟有 2 筆示範開發案");
  await shot("dev-list");

  // 開發建案
  await page.click("#btn-new");
  await page.click("#f-go");
  ok(await page.locator(".p-err").count() === 3, "建案：圖面、業務、樣品名稱沒填會提示");
  await page.click("#f-sample");
  await page.waitForSelector("#f-place:not([hidden])");
  ok(await page.locator(".p-err").count() === 1, "載入圖面後，圖面與自動帶入的樣品名稱錯誤提示消失");
  await page.selectOption("#f-sales", "s1");
  await page.fill("#f-name", "(輕)輔助桿 φ48.6×2.5×0.25m（測試）");
  await page.fill("#f-func", "輕型輔助桿 0.25m，要插銷孔。");
  await shot("create");
  await page.click("#f-go");
  await page.waitForSelector(".sig-ov");
  ok(await page.locator(".sig-ov [data-ok]").isDisabled(), "簽名板沒有簽名時不能按完成");
  await sign();
  ok(await isStatus("待業務確認"), "建案後狀態是「待業務確認」");
  const hash = await page.locator('.p-meta [title^="圖面指紋"]').innerText();
  ok(/^指紋 [0-9a-f]{8}$/.test(hash), "顯示圖面指紋（SHA-256 前 8 碼）");

  // 業務只看得到自己的
  await as("s2");
  ok(await page.locator(".p-sec").first().locator(".p-card").count() === 0, "業二的業務看不到業一的待確認案件");
  await as("s1");
  await page.locator(".p-sec").first().locator(".p-card").first().click();
  // 機密圖面管制通知：同意前看不到圖面、不能填表
  await page.waitForSelector(".ack-backdrop");
  ok(await page.locator(".ack-title").innerText() === "機密圖面管制通知", "業務打開時先出現機密圖面管制通知");
  ok(await page.locator(".p-preview").count() === 0 && await page.locator("#s-sign").count() === 0, "同意前看不到圖面、也不能填表");
  ok(await page.locator("#ack-go").isDisabled(), "沒勾同意不能按「確認並繼續」");
  await shot("ack");
  await page.click(".ack-back");
  await page.locator(".p-sec").first().locator(".p-card").first().click();
  await page.waitForSelector(".ack-backdrop");
  ok(true, "按返回清單後再打開，仍要先同意");
  await page.click(".ack-check:not(.ack-cancel)");
  await page.click("#ack-go");
  await page.waitForSelector("#s-sign");
  ok(await page.locator(".p-preview, .p-loading").count() === 1, "同意後顯示圖面與資料欄");
  await page.click('[data-tab="log"]');
  ok(await page.locator(".p-log").first().innerText().then((t) => t.includes("同意機密聲明")), "同意時間寫進簽核紀錄");
  await page.click('[data-tab="drawing"]');
  await as("dev1"); await as("s1");
  await page.locator(".p-sec").first().locator(".p-card").first().click();
  await page.waitForSelector("#s-sign");
  ok(await page.locator(".ack-backdrop").count() === 0, "同一個開發案同意過就不再出現");
  await page.click("#s-sign");
  ok(await page.locator(".p-err").count() === 3, "業務：客戶名稱、預計使用時間、確認勾選沒填會提示");
  await page.fill("#s-customer", "大明營造（示範）");
  await page.fill("#s-use", "2026-12-31");
  await page.check("#s-ok");
  await shot("sales");
  await page.click("#s-sign");
  await page.waitForSelector(".sig-ov canvas");
  await page.waitForTimeout(150);
  const b = await page.locator(".sig-ov canvas").boundingBox();
  await page.mouse.move(b.x + 80, b.y + 100); await page.mouse.down(); await page.mouse.move(b.x + 220, b.y + 140, { steps: 8 }); await page.mouse.up();
  await page.click(".sig-ov [data-ok]");
  await page.waitForSelector(".sheet");
  ok((await page.locator(".sheet #q-sup").inputValue()) === "m1", "業一的業務預設主管是業一經理");
  await page.click(".sheet .primary"); // 當面簽
  await page.waitForSelector("#m-sign");
  ok(await page.locator(".p-callout.info").innerText().then((t) => t.includes("周建國")), "當面簽：畫面提示把手機交給主管");
  await page.click("#m-sign");
  ok(await page.locator(".p-err").count() === 2, "主管：開發與否、確認勾選沒填會提示");
  await page.check('input[value="否決"]');
  ok(await page.locator("#m-reason-wrap").isVisible(), "選否決時出現否決原因");
  await page.check('input[value="同意開發"]');
  ok(!(await page.locator("#m-reason-wrap").isVisible()), "改選同意開發時隱藏否決原因");
  await page.check("#m-chair");
  await page.check("#m-ok");
  await page.click("#m-sign");
  await sign();
  ok(await isStatus("待董事長批示"), "主管勾「需董事長批示」後送董事長");

  await as("ch");
  await page.locator(".p-card").first().click();
  await page.fill("#c-note", "同意，先做 20 支樣品。");
  await page.click("#c-sign");
  await sign();
  ok(await isStatus("已簽認"), "董事長批示後結案為「已簽認」");
  await page.waitForSelector(".p-preview img");
  await shot("done-form");

  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#d-pdf")]);
  const pdfPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "devproto-")), "signed.pdf");
  await dl.saveAs(pdfPath);
  const pdf = fs.readFileSync(pdfPath);
  ok(pdf.slice(0, 5).toString() === "%PDF-", "下載的是 PDF");
  ok((pdf.toString("latin1").match(/\/Type \/Page /g) || []).length === 3, "已簽認 PDF 有 3 頁（紀錄表、圖面、簽核紀錄）");

  // 退回修改 → 改版
  await as("dev1");
  await page.click("#btn-new");
  if (PDFJS) {
    await page.setInputFiles("#f-file", pdfPath);
    await page.waitForSelector("#f-place:not([hidden])", { timeout: 20000 });
    ok(true, "可以上傳 PDF 當圖面（pdf.js 取第 1 頁）");
  } else {
    console.log("  - 略過上傳 PDF（沒有安裝 pdfjs-dist）");
    await page.click("#f-sample");
    await page.waitForSelector("#f-place:not([hidden])");
  }
  await page.selectOption("#f-sales", "s2");
  await page.fill("#f-name", "退回測試");
  await page.check("#f-grid");
  await page.click("#f-go"); await sign();
  await as("s2");
  await page.locator(".p-sec").first().locator(".p-card").first().click();
  await page.click(".ack-check:not(.ack-cancel)");
  await page.click("#ack-go");
  await page.click("#s-return");
  await page.click('.sheet .primary');
  ok(await page.locator("#r-note.invalid").count() === 1, "退回時一定要寫原因");
  await page.click('.sheet [data-q="孔位需要調整"]');
  await page.click(".sheet .primary");
  await page.waitForSelector(".p-callout.warn");
  ok(await isStatus("退回修改"), "業務退回後狀態是「退回修改」");
  await as("dev1");
  ok(await page.locator(".p-sec-title").first().innerText().then((t) => t.includes("業務退回")), "開發清單最上面列出被退回的案件");
  await page.locator(".p-sec .p-card").first().click();
  await page.click("#d-rev");
  await page.click("#f-go");
  ok(await page.locator(".p-err").count() === 2, "改版：圖面、修改說明沒填會提示");
  await page.setInputFiles("#f-file", path.join(ROOT, "prototype/dev-confirm/sample-drawing.svg"));
  await page.waitForSelector("#f-place:not([hidden])");
  await page.fill("#f-revnote", "插銷孔下移 10mm");
  await page.click("#f-go"); await sign();
  ok(await isStatus("待業務確認"), "改版後重新送業務確認");
  ok(await page.locator(".p-meta").innerText().then((t) => t.includes("版次 2")), "版次變成 2");
  await page.click('[data-tab="log"]');
  ok(await page.locator(".p-void").count() === 1, "舊版的設計簽名列為作廢（業務是退回、沒有簽）");
  await shot("rev2-log");

  // 取消此開發（從機密聲明直接取消）
  await as("s2");
  await page.locator(".p-sec").first().locator(".p-card").first().click();
  await page.waitForSelector("#s-sign");
  ok(await page.locator("#s-cancel").count() === 1, "業務填表畫面有「取消此開發」");
  await as("dev1");
  await page.click("#btn-new");
  await page.click("#f-sample");
  await page.waitForSelector("#f-place:not([hidden])");
  await page.selectOption("#f-sales", "s3");
  await page.fill("#f-name", "取消測試");
  await page.click("#f-go"); await sign();
  await as("s3");
  await page.locator(".p-sec").first().locator(".p-card").first().click();
  await page.waitForSelector(".ack-backdrop");
  ok(await page.locator("#ack-cancel").count() === 1, "機密聲明多一個「取消此開發」選項");
  await page.click(".ack-cancel");
  ok(await page.locator("#ack-go").innerText() === "取消此開發" && !(await page.locator("#ack-go").isDisabled()), "勾取消後按鈕變成「取消此開發」");
  await shot("ack-cancel");
  await page.click("#ack-go");
  await page.waitForSelector(".sheet #x-note");
  await page.click(".sheet .danger-solid");
  ok(await page.locator("#x-note.invalid").count() === 1, "取消一定要寫原因");
  await page.click('.sheet [data-q="客戶不需要了"]');
  await page.click(".sheet .danger-solid");
  await page.waitForSelector(".sig-ov");
  ok(true, "取消要手寫簽名");
  await sign();
  ok(await isStatus("業務取消"), "取消後狀態是「業務取消」");
  ok(await page.locator(".p-log").first().innerText().then((t) => t.includes("業務取消") && t.includes("客戶不需要了")), "取消原因寫進簽核紀錄");
  const [dl2] = await Promise.all([page.waitForEvent("download"), page.click("#d-pdf")]);
  const p2 = path.join(path.dirname(pdfPath), "cancel.pdf"); await dl2.saveAs(p2);
  ok((fs.readFileSync(p2).toString("latin1").match(/\/Type \/Page /g) || []).length === 3, "取消的案子也能下載 3 頁 PDF 留存");
  await as("dev1");
  await page.click('[data-f="open"]');
  ok(await page.locator(".p-card").filter({ hasText: "取消測試" }).count() === 0, "開發的「進行中」不再列出已取消的案子");
  await page.click('[data-f="closed"]');
  ok(await page.locator(".p-card").filter({ hasText: "取消測試" }).count() === 1, "「已結案」列出已取消的案子");

  // 浮水印
  ok(await page.evaluate(() => fetch("logo.png").then((r) => r.ok)), "浮水印用的公司 LOGO 檔存在");

  // 開發取消：只有開發看得到，業務只看到「已結案」
  await page.click("#btn-new");
  await page.click("#f-sample");
  await page.waitForSelector("#f-place:not([hidden])");
  await page.selectOption("#f-sales", "s1");
  await page.fill("#f-name", "插銷座測試");
  await page.click("#f-go"); await sign();
  ok(await page.locator("#d-cancel").count() === 1, "開發在進行中的案件看得到「取消此開發案」");
  await as("s1");
  await page.locator(".p-card").filter({ hasText: "插銷座測試" }).first().click();
  await page.waitForSelector(".ack-backdrop");
  await page.click(".ack-check:not(.ack-cancel)"); await page.click("#ack-go");
  await page.waitForSelector("#s-sign");
  ok(await page.locator("#d-cancel").count() === 0, "業務看不到開發的取消選項");
  await as("dev1");
  await page.click('[data-f="open"]');
  await page.locator(".p-card").filter({ hasText: "插銷座測試" }).first().click();
  await page.click("#d-cancel");
  await page.click(".sheet .danger-solid");
  ok(await page.locator("#dx-note.invalid").count() === 1, "開發取消一定要寫原因");
  await page.click('.sheet [data-q="業務口頭表示不做了"]');
  await page.click(".sheet .danger-solid");
  await sign();
  ok(await isStatus("開發取消"), "開發看到狀態「開發取消」");
  ok(await page.locator(".p-log").first().innerText().then((t) => t.includes("開發取消")), "開發的簽核紀錄有取消原因");
  ok(await page.locator("#d-pdf").count() === 1, "開發可以下載取消的 PDF 留存");
  await as("s1");
  const dcCard = page.locator(".p-card").filter({ hasText: "插銷座測試" }).first();
  ok(await dcCard.locator(".badge").innerText() === "已結案", "業務清單顯示「已結案」");
  await dcCard.click();
  ok(await isStatus("已結案"), "業務明細顯示「已結案」");
  await page.click('[data-tab="log"]');
  const body = await page.locator("#app").innerText();
  ok(!body.includes("開發取消") && !body.includes("業務口頭表示不做了"), "業務看不到「開發取消」與取消原因");
  ok(await page.locator("#d-pdf").count() === 0, "業務不能下載開發取消的 PDF");
  await shot("devcancel-sales-view");

  ok(errors.length === 0, "頁面沒有 JavaScript 錯誤" + (errors.length ? "：" + errors.join("; ") : ""));
  await browser.close();
  console.log("通過 " + passed + " 項");
})().catch((e) => { console.error(e.message || e); process.exit(1); });
