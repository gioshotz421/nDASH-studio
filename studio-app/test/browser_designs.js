'use strict';
const path = require('path'); const os = require('os'); const fs = require('fs'); const assert = require('assert');
const server = require('../server');
const puppeteer = require(process.env.PUPPETEER_PATH || 'puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const ok = (m) => console.log('ok ' + (++n) + ' - ' + m);
(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smdes-')); const errors = [];
  const run = async (fn) => {
    const srv = server.create({ appDir: path.join(__dirname, '..'), wwwDir: path.join(__dirname, '..', 'dash-www'), host: '127.0.0.1', version: 't', dataDir });
    srv.setPort(1); await srv.listen();
    const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
    const page = await browser.newPage(); page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Renamed' : undefined));
    await page.goto(srv.url(), { waitUntil: 'load' });
    await page.goto(srv.url().replace(/\/\?t=.*/, '/studio/StreetModStudio.html'), { waitUntil: 'load' }); await sleep(1200);
    try { return await fn(page); } finally { await browser.close(); srv.close(); }
  };
  await run(async (page) => {
    await page.click('#mydesigns'); await page.type('#dname', 'Race day'); await page.click('#dsave'); await sleep(600);
    assert.strictEqual(await page.$$eval('#dlist li', (l) => l.length), 1); ok('design saved and listed');
    await page.evaluate(() => { doc.screens[0].name = 'Changed'; persist(); designBar(); });
    assert.ok(await page.evaluate(() => designDirty())); ok('unsaved changes are noticed');
    await page.click('#dsave'); await sleep(500);
    assert.ok(!(await page.evaluate(() => designDirty()))); ok('saving again overwrites the same design (still 1)');
    assert.strictEqual(await page.$$eval('#dlist li', (l) => l.length), 1);
    await page.click('#dlist [data-a="dup"]'); await sleep(500);
    assert.strictEqual(await page.$$eval('#dlist li', (l) => l.length), 2); ok('duplicate');
    await page.evaluate(() => { doc.screens[0].name = 'Other'; });
    await page.click('#dlist li:not(.cur) [data-a="open"]'); await sleep(600);
    assert.strictEqual(await page.evaluate(() => doc.screens[0].name), 'Changed'); ok('open loads the saved copy (asks first when dirty)');
    await page.click('#mydesigns'); await sleep(500); await page.click('#dlist li [data-a="ren"]'); await sleep(500);
    assert.ok((await page.$$eval('#dlist .nm', (l) => l.map((x) => x.textContent))).some((t) => t.startsWith('Renamed'))); ok('rename');
    await page.click('#dlist li:not(.cur) [data-a="del"]'); await sleep(500);
    assert.strictEqual(await page.$$eval('#dlist li', (l) => l.length), 1); ok('delete');
    await page.evaluate(() => { doc.screens[0].name = 'Unsaved at close'; persist(); });
    await sleep(900);
  });
  await run(async (page) => {
    assert.strictEqual(await page.evaluate(() => doc.screens[0].name), 'Unsaved at close');
    assert.ok(await page.evaluate(() => designDirty())); ok('after restart the open design still shows as having unsaved changes');
    await page.click('#mydesigns'); await sleep(400);
    assert.strictEqual(await page.$$eval('#dlist li', (l) => l.length), 1); ok('designs survive a restart');
  });
  assert.deepStrictEqual(errors, []); ok('no page errors');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
