/* 評估表各題的逐項備註（115.12）：基本資料以外的單選、複選題選了就出現備註欄；
   備註印在評估表 PDF 該選項後面，並接在產生計畫該段文字最後；一行的補充說明改成多行輸入框 */
const { chromium } = require('playwright');
const path = require('path');
const H = require('./helpers.js');
const FILE = 'file://' + path.join(__dirname, '../dist/照顧計畫產生器/照顧計畫產生器.html');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = []; let failed = 0;
  page.on('pageerror', e => errors.push(e.message));
  function ok(c, m) { if (!c) { failed++; console.log('FAIL  ' + m); } else console.log('ok    ' + m); }
  await page.goto(FILE); await H.enter(page);
  await page.click('.mode b:text-is("撰寫計畫")');

  /* 基本資料不加備註 */
  await page.click('[data-fid="gender"] >> text=女');
  await page.click('[data-fid="cms"] >> text=4');
  ok(await page.locator('input[aria-label="性別 備註"]').count() === 0 && await page.locator('input[aria-label="CMS等級 備註"]').count() === 0, '性別、CMS等級等基本資料沒有備註欄');

  /* 單選題：選了才出現備註欄 */
  await page.click('.rail a[data-sec="phys"]');
  ok(await page.locator('input[aria-label="步態 備註"]').count() === 0, '步態未選時沒有備註欄');
  await page.click('[data-fid="gait"] >> text=不穩需攙扶');
  ok(await page.locator('input[aria-label="步態 備註"]').count() === 1, '選了步態後出現備註欄');
  await page.fill('input[aria-label="步態 備註"]', '平時使用四腳拐');
  ok(await page.evaluate(() => APP._S.rec.f.gait__note) === '平時使用四腳拐', '單選備註存在 gait__note');
  ok(await page.locator('input[aria-label="回診狀況 備註"], [data-fid="followUnit"] input').count() === 0, '「週／月」這種小單位選項沒有備註欄');
  /* 複選題 */
  await page.click('[data-fid="med"] >> text=協助磨粉');
  ok(await page.locator('input[aria-label="協助磨粉 備註"]').count() === 1, '複選題每個勾選項都有備註欄');
  await page.fill('input[aria-label="協助磨粉 備註"]', '早晚各一次');
  /* 疾病史維持原寫法：寫在病名後面，不重複出現在段落最後 */
  await page.click('[data-fid="dx"] >> text=高血壓');
  await page.fill('input[aria-label="高血壓 備註"]', '口服藥物控制');

  let phys = await page.evaluate(() => NAR.phys(APP._S.rec.f));
  const last = phys[phys.length - 1];
  ok(/（協助磨粉：早晚各一次；步態：平時使用四腳拐）$/.test(last), '生理面向最後接上備註：' + last.slice(-40));
  ok(phys.join('').includes('高血壓(口服藥物控制)') && !phys.join('').includes('高血壓：'), '疾病史備註維持寫在病名後面');
  const d = await page.locator('.draftbody').innerText();
  ok(d.includes('步態：平時使用四腳拐'), '畫面草稿也看得到備註');

  /* 其他段：心理（單選）、生活作息（複選） */
  await page.click('.rail a[data-sec="psych"]');
  await page.click('[data-fid="motive"] >> text=普通');
  await page.fill('input[aria-label="接受服務/復能動機 備註"]', '家屬鼓勵後願意嘗試');
  ok((await page.evaluate(() => NAR.psych(APP._S.rec.f))).endsWith('（接受服務/復能動機：家屬鼓勵後願意嘗試）'), '心理面向最後接上備註');
  await page.click('.rail a[data-sec="routine"]');
  await page.click('[data-fid="daytime"] >> text=看電視');
  await page.fill('input[aria-label="看電視 備註"]', '每天下午');
  ok((await page.evaluate(() => NAR.routine(APP._S.rec.f))).includes('（看電視：每天下午）'), '生活作息最後接上備註');
  /* 取消勾選後備註不出現在文字 */
  await page.click('[data-fid="daytime"] >> text=看電視');
  ok(!(await page.evaluate(() => NAR.routine(APP._S.rec.f))).includes('看電視：'), '取消勾選後不寫出該備註');
  /* 計畫目標全文 */
  const goal = await page.evaluate(() => NAR.goalText(APP._S.rec.f, APP._S.st));
  ok(goal.includes('步態：平時使用四腳拐') && goal.includes('接受服務/復能動機：家屬鼓勵後願意嘗試'), '產生計畫的計畫目標含各段備註');

  /* 評估表 PDF：備註印在選項後面 */
  const html = await page.evaluate(() => APP._formHtml(APP._S.rec));
  ok(html.includes('不穩需攙扶（平時使用四腳拐）') && html.includes('協助磨粉（早晚各一次）') && html.includes('普通（家屬鼓勵後願意嘗試）'), '評估表 PDF 在選項後面印出備註');

  /* 一行的補充說明改成多行 */
  await page.click('.rail a[data-sec="phys"]');
  const ta = page.locator('textarea[aria-label="藥物名稱／特殊處置"]');
  ok(await ta.count() === 1 && await ta.getAttribute('rows') === '3', '藥物名稱／特殊處置改成 3 行的輸入框');
  ok(await page.locator('input[aria-label="藥物名稱／特殊處置"]').count() === 0, '不再是一行的輸入框');
  await ta.fill('第一行\n第二行');
  ok(await page.evaluate(() => APP._S.rec.f.medNote) === '第一行\n第二行', '多行內容可以存');

  /* 手機寬度 */
  await page.setViewportSize({ width: 390, height: 844 });
  for (const sec of ['phys', 'psych', 'routine']) {
    await page.click('.rail a[data-sec="' + sec + '"]');
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok(over <= 1, 'iPhone 寬度「' + sec + '」不橫向溢出');
  }
  ok(!errors.length, 'no page errors ' + errors.join(' | '));
  await browser.close();
  console.log(failed ? failed + ' FAILED' : 'ALL PASSED'); process.exit(failed ? 1 : 0);
})();
