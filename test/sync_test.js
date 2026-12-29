/* 兩台裝置同時使用、離線、雲端拒絕寫入、讀取失敗：資料不能不見，畫面要照實說明（模擬 Firebase） */
const { chromium } = require('playwright');
const path = require('path');
const H = require('./helpers.js');
const FILE = 'file://' + path.join(__dirname, '../dist/照顧計畫產生器/照顧計畫產生器.html');

(async () => {
  const browser = await chromium.launch(); let failed = 0;
  const ok = (c, m) => { if (!c) failed++; console.log((c ? 'ok    ' : 'FAIL  ') + m); };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const errs = [];
  /* 同一個 context 的兩個分頁＝兩台裝置（共用模擬雲端，各自有自己的記憶體） */
  async function device(ctx, init) {
    const p = await ctx.newPage(); p.on('pageerror', e => errs.push(e.message));
    p.on('dialog', d => d.accept().catch(() => { }));
    if (init) await p.addInitScript(init);
    await p.goto(FILE); return p;
  }
  const enter = async (ctx, init) => { const p = await device(ctx, init); await H.enter(p); return p; };
  const toHome = async p => { await p.evaluate(() => [...document.querySelectorAll('.top button')].find(b => /返回首頁/.test(b.textContent)).click()); await p.waitForSelector('.homewrap'); };
  const open = (p, id) => p.evaluate(id => APP._open(APP._norm(CLOUD.recOf(id))), id);
  const type = async (p, label, v) => { const i = p.locator('.pane input[aria-label="' + label + '"]').first(); await i.fill(v); };
  /* 雲端實際存的內容（解密後） */
  const cloud = p => p.evaluate(async () => {
    const d = __FAKE_DUMP__().docs, o = {}, u8 = b => new Uint8Array(b.__b);
    for (const k of Object.keys(d).filter(k => /^users\/[^/]+\/(cases|meta)\//.test(k))) o[k.split('/').slice(2).join('/')] = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u8(d[k].iv) }, CLOUD._T.key, u8(d[k].ct))));
    return o;
  });
  const casesOf = async p => { const c = await cloud(p); return Object.keys(c).filter(k => k.startsWith('cases/')).map(k => c[k]); };
  const seed = async (p, id, f) => {
    await p.evaluate(([id, f]) => { APP._open(APP._norm({ id: id, saved: false, createdAt: 1, updatedAt: 1, changes: [], f: Object.assign({ visitDate: '2026-12-01', name: '測試甲', caseId: '001' }, f) })); }, [id, f || {}]);
    await p.click('.top button:text-is("儲存")'); await wait(400); await toHome(p); await wait(1100);
  };
  const text = (p, sel) => p.locator(sel).allInnerTexts().then(a => a.join(' '));

  async function twoDevices() {
    /* 1 只看不改 */
    const ctx = await browser.newContext(); const a = await enter(ctx); await seed(a, 'c1'); const b = await enter(ctx);
    await open(b, 'c1'); await open(a, 'c1');
    await type(a, '居住地址', '甲新填的地址'); await wait(1700);
    ok(await b.evaluate(() => APP._S.rec.f.address) === '甲新填的地址', '乙開著同一筆沒有修改：畫面自動換成甲剛存的內容');
    await toHome(b); await wait(1300);
    let c = await casesOf(a);
    ok(c.length === 1 && c[0].f.address === '甲新填的地址', '乙只看不改就返回：不會蓋掉甲剛存的內容');
    /* 2 甲刪除後，乙返回不會復活 */
    await open(b, 'c1'); await toHome(a);
    await (await H.openCase(a, '測試甲')).locator('.crow >> text=刪除').click(); await a.click('.dialog footer >> text=刪除'); await wait(1300);
    ok(/尚未儲存/.test(await text(b, '.savestate')) && /已在另一台裝置刪除/.test(await text(b, '.dialog')), '甲刪除時乙正開著：提醒已被刪除');
    await b.keyboard.press('Escape'); await toHome(b); await wait(1300);
    ok((await casesOf(a)).length === 0, '乙返回首頁：刪掉的紀錄不會又出現');
    await ctx.close();
  }
  async function bothEdit() {
    /* 3 乙離線家訪填寫，同時甲在公司改別格；乙恢復連線 → 兩份都在 */
    const ctx = await browser.newContext(); const a = await enter(ctx); await seed(a, 'c1'); const b = await enter(ctx);
    await open(b, 'c1'); await b.evaluate(() => __FAKE_NET__(false)); await type(b, '聯絡電話', '02-22223333'); await wait(1700);
    await open(a, 'c1'); await type(a, '居住地址', '甲改的地址'); await wait(1700);
    await b.evaluate(() => __FAKE_NET__(true)); await wait(2500);
    let c = await casesOf(a);
    ok(c.some(r => r.f.address === '甲改的地址') && c.some(r => r.f.phone === '02-22223333'), '一台離線、一台連線都改過：兩份內容都還在（共 ' + c.length + ' 筆）');
    ok(c.length === 2, '只多出一筆，沒有重複建立');
    ok(/另一台裝置/.test(await text(a, '.dialog')), '有跳出說明，告訴使用者另存了一筆');
    await a.keyboard.press('Escape'); await b.keyboard.press('Escape'); await toHome(a); await toHome(b);
    await (await H.openCase(a, '測試甲')).locator('.crow').first().waitFor();
    ok(/兩台裝置都改過/.test(await text(a, '.cgroup')), '清單上標示哪一筆是兩台裝置都改過、需要比對');
    /* 4 同一秒打字 */
    await seed(a, 'c2', { name: '測試乙', caseId: '002' }); await open(a, 'c2'); await open(b, 'c2');
    await Promise.all([type(a, '居住地址', '甲同時改'), type(b, '聯絡電話', '02-99998888')]); await wait(3000);
    c = (await casesOf(a)).filter(r => r.f.name === '測試乙');
    ok(c.some(r => r.f.address === '甲同時改') && c.some(r => r.f.phone === '02-99998888'), '兩台同一秒修改：兩份內容都還在');
    /* 5 輪流修改（正常使用）不會多出紀錄 */
    await a.keyboard.press('Escape'); await b.keyboard.press('Escape'); await toHome(a); await toHome(b);
    await seed(a, 'c3', { name: '測試丙', caseId: '003' }); await open(a, 'c3'); await type(a, '居住地址', '第一次'); await wait(1700); await toHome(a);
    await open(b, 'c3'); await type(b, '聯絡電話', '02-1'); await wait(1700); await toHome(b); await open(a, 'c3'); await type(a, '居住地址', '第三次'); await wait(1700);
    c = (await casesOf(a)).filter(r => r.f.name === '測試丙');
    ok(c.length === 1 && c[0].f.address === '第三次' && c[0].f.phone === '02-1', '兩台輪流修改：只有一筆，內容都保留');
    await ctx.close();
  }
  async function saveStatus() {
    const ctx = await browser.newContext(); const a = await enter(ctx); await seed(a, 'c1'); await open(a, 'c1');
    /* 6 雲端拒絕寫入 */
    await a.evaluate(() => { window.__FAKE_DENY__ = '/cases/'; }); await type(a, '居住地址', '存不進去'); await a.click('.top button:text-is("儲存")'); await wait(900);
    let toast = await text(a, '.toast'), st = await text(a, '.savestate');
    ok(!/已儲存到雲端/.test(toast) && /失敗|沒有存/.test(toast), '雲端拒絕時按儲存：明確說沒有存成功（' + toast + '）');
    ok(!/已自動儲存到雲端/.test(st) && /沒有存/.test(st), '編輯畫面狀態顯示沒有存進雲端（' + st + '）');
    await toHome(a); await wait(300); ok(/沒有存/.test(await text(a, '.syncbadge')), '首頁狀態也顯示沒有存進雲端（' + await text(a, '.syncbadge') + '）');
    await open(a, 'c1'); await a.setViewportSize({ width: 390, height: 844 }); ok(await a.locator('.savestate').isVisible(), '手機寬度也看得到「沒有存進雲端」'); await a.setViewportSize({ width: 1280, height: 720 });
    await a.evaluate(() => { window.__FAKE_DENY__ = ''; }); ok(await a.evaluate(() => APP._S.rec.f.address) === '存不進去', '剛才沒存進去的內容還在畫面上');
    await a.click('.top button:text-is("儲存")'); await wait(900);
    ok(/已儲存到雲端/.test(await text(a, '.toast')) && /已自動儲存到雲端/.test(await text(a, '.savestate')) && (await casesOf(a))[0].f.address === '存不進去', '恢復後再按一次儲存：真的存進雲端才顯示已儲存');
    /* 7 離線 */
    await wait(300); await a.evaluate(() => __FAKE_NET__(false)); await type(a, '居住地址', '離線寫的'); await a.click('.top button:text-is("儲存")'); await wait(900);
    toast = await text(a, '.toast'); st = await text(a, '.savestate');
    ok(/連上網路後/.test(toast) && !/已儲存到雲端/.test(toast), '離線按儲存：說明連上網路後才會上傳（' + toast + '）');
    ok(/離線/.test(st) && !/已自動儲存到雲端/.test(st), '離線時狀態顯示離線待上傳（' + st + '）');
    await a.evaluate(() => __FAKE_NET__(true)); await wait(600);
    ok(/已自動儲存到雲端/.test(await text(a, '.savestate')) && (await casesOf(a))[0].f.address === '離線寫的', '恢復連線：上傳完成後狀態才變成已儲存到雲端');
    /* 8 新個案第一次存就被拒絕：內容不能從畫面上消失 */
    await toHome(a); await a.evaluate(() => { window.__FAKE_DENY__ = '/cases/'; APP._open(APP._norm({ id: 'n1', saved: false, createdAt: 1, updatedAt: 1, changes: [], f: { visitDate: '2026-12-01', name: '新個案' } })); });
    await a.click('.top button:text-is("儲存")'); await wait(1200);
    ok(await a.locator('.dialog').count() === 0 && /沒有存/.test(await text(a, '.savestate')), '新個案第一次存就被拒絕：不會誤說被別台刪除');
    await a.evaluate(() => { window.__FAKE_DENY__ = ''; }); await a.click('.top button:text-is("儲存")'); await wait(900);
    ok((await casesOf(a)).some(r => r.f.name === '新個案'), '恢復後再按儲存：新個案內容完整存進雲端');
    await ctx.close();
  }
  async function sameBrowser() {
    /* 9 同一台電腦開兩個分頁：另一個分頁的修改會被標成「尚未送出」，也要收得到 */
    const ctx = await browser.newContext(); const a = await enter(ctx, 'window.__FAKE_SAME_BROWSER__ = true;'); await seed(a, 'c1'); const b = await enter(ctx, 'window.__FAKE_SAME_BROWSER__ = true;');
    await open(a, 'c1'); await open(b, 'c1'); await type(a, '居住地址', '分頁一改的'); await wait(1700); await type(b, '聯絡電話', '02-5'); await wait(1700);
    const c = await casesOf(a); ok(c.length === 1 && c[0].f.address === '分頁一改的' && c[0].f.phone === '02-5', '同一台電腦兩個分頁先後修改：內容都保留、只有一筆');
    await ctx.close();
  }
  async function readFail() {
    const ctx = await browser.newContext(); const a = await enter(ctx); await seed(a, 'c1');
    await a.evaluate(() => { APP._S.st.vendors = ['我自己建的單位']; CLOUD.store({ st: 'S', idx: 'I', rec: 'R.' }).set('S', APP._S.st); }); await wait(1300);
    for (const [k, nm] of [['meta/settings', '設定'], ['/cases', '個案']]) {
      const b = await device(ctx, 'window.__FAKE_FAIL_READ__ = ' + JSON.stringify(k) + ';');
      await b.waitForSelector('.lg-panel, .homewrap, .loadfail'); if (await b.locator('.lg-panel').count()) { await H.addTester(b, H.TESTERS.a); await b.fill('input[aria-label="帳號"]', H.TESTERS.a.u); await b.fill('input[aria-label="密碼"]', H.TESTERS.a.p); await b.click('.lg-btn'); }
      await wait(2600);
      const body = await b.locator('#app').innerText();
      ok(/讀取失敗/.test(body) && /重新載入/.test(body) && !/還沒有個案/.test(body), nm + '讀取失敗：停下來說明並提供重新載入');
      await b.close();
    }
    await wait(900); const c = await cloud(a);
    ok(c['meta/settings'].vendors.length === 1 && c['meta/settings'].vendors[0] === '我自己建的單位', '讀取失敗後，雲端原本的設定沒有被預設值蓋掉');
    /* 離線且這台還沒載入過個案 */
    const d = await enter(ctx, 'window.__FAKE_CACHE_ONLY__ = true;'); await d.evaluate(() => { CLOUD._T.mem = {}; APP._S.idx = []; }); await open(a, 'c1');
    await d.evaluate(() => { APP._open(APP._new()); }); await toHome(d);
    ok(/還沒從雲端載入/.test(await text(d, '.emptynote')), '離線、個案還沒載入：不會說「還沒有個案」');
    await ctx.close();
  }
  async function slashText() {
    const p = await browser.newPage(); await p.goto(FILE); await H.enter(p);
    const r = await p.evaluate(() => { const f = x => Object.assign({ visitDate: '2026-12-01', name: '測試', cmName: '個管' }, x); return {
      urine: NAR.phys(f({ urine: ['__other'], urine__other: '12/5換尿管' })).join(''), tex: NAR.phys(f({ texture: ['__other'], texture__other: '1/2碗稀飯' })).join(''),
      aids: NAR.home(f({ aidsHave: ['__other'], aidsHave__other: '輪椅(2024/5購入)' })), dx: NAR.phys(f({ dx: ['__other'], dxOther: 'B/C型肝炎、痛風' })).join(''), two: NAR.home(f({ aidsHave: ['__other'], aidsHave__other: '輪椅、便盆椅' })) }; });
    ok(r.urine.includes('12/5換尿管'), '其他欄的日期「12/5換尿管」照原樣寫出'); ok(r.tex.includes('1/2碗稀飯'), '「1/2碗稀飯」照原樣寫出');
    ok(r.aids.includes('輪椅(2024/5購入)'), '「輪椅(2024/5購入)」照原樣寫出'); ok(r.dx.includes('B/C型肝炎') && r.dx.includes('痛風'), '疾病其他「B/C型肝炎、痛風」：斜線保留、頓號仍分成兩項');
    ok(r.two.includes('輪椅及便盆椅'), '用頓號分隔的兩項仍寫成「輪椅及便盆椅」'); await p.close();
  }
  const guard = (n, f) => f().catch(e => { failed++; console.log('FAIL  ' + n + ' 中斷：' + e.message.split('\n')[0]); });
  await Promise.all([guard('兩台裝置', twoDevices), guard('同時修改', bothEdit), guard('儲存狀態', saveStatus), guard('讀取失敗', readFail), guard('同一台兩個分頁', sameBrowser), guard('斜線', slashText)]);
  ok(!errs.length, 'no page errors ' + errs.join(' | '));
  await browser.close(); console.log(failed ? failed + ' FAILED' : 'ALL PASSED'); process.exit(failed ? 1 : 0);
})();
