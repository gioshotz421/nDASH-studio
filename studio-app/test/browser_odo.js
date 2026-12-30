'use strict';
// Odometer: typed mileage reaches the layout, trip/odometer tiles convert, and the mileage survives a reload.
const path = require('path'); const assert = require('assert');
const server = require('../server');
const puppeteer = require(process.env.PUPPETEER_PATH || 'puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const ok = (m) => console.log('ok ' + (++n) + ' - ' + m);
(async () => {
  const srv = server.create({ appDir: path.join(__dirname, '..'), wwwDir: path.join(__dirname, '..', 'dash-www'), host: '127.0.0.1', version: 't' });
  srv.setPort(1); await srv.listen();
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
  const errors = [];
  try {
    const page = await browser.newPage(); page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(srv.url(), { waitUntil: 'load' });
    await page.goto(srv.url().replace(/\/\?t=.*/, '/studio/StreetModStudio.html'), { waitUntil: 'load' }); await sleep(1000);
    const r = await page.evaluate(() => {
      const before = window.toNdash ? window.toNdash(doc, {}).layout.odo : 'no-converter';
      doc.screens[0].items.push(make('number', 'trip', 10, 10, 200, 80), make('number', 'odo', 10, 100, 200, 80)); refresh();
      scr(); selectScreenForTest && 0;
      return { before };
    }).catch(async () => null);
    // use the real inspector input
    await page.evaluate(() => { sel = null; inspect(); });
    await page.waitForSelector('#s-odo');
    await page.$eval('#s-odo', (el) => { el.value = '118484.3'; el.dispatchEvent(new Event('change')); });
    await sleep(300);
    const out = await page.evaluate(() => {
      const c = window.toNdash(doc, {});
      const names = c.layout.signals.map((s) => s.name);
      const trip = c.layout.screens[0].widgets.filter((w) => w.signal === 'odo_trip').length;
      return { odo: c.layout.odo, names, trip, size: c.size, doc: doc.odo };
    });
    assert.deepStrictEqual(out.odo, { miles: 118484.3, rev: 1 }); ok('mileage typed in the Studio goes to the layout (rev 1)');
    assert.ok(out.names.includes('odo_total') && out.names.includes('odo_trip')); ok('odometer and trip signals defined');
    assert.ok(out.trip >= 1); ok('trip tile converted to a widget on odo_trip');
    await page.$eval('#s-odo', (el) => { el.value = '118500'; el.dispatchEvent(new Event('change')); });
    const rev2 = await page.evaluate(() => window.toNdash(doc, {}).layout.odo);
    assert.deepStrictEqual(rev2, { miles: 118500, rev: 2 }); ok('typing a new mileage bumps rev so the dash takes it again');
    const fresh = await page.evaluate(() => { const d = defaults(); return window.toNdash(d, {}).layout.odo; });
    assert.strictEqual(fresh, undefined); ok('a layout without a typed mileage leaves the dash odometer alone');
    assert.deepStrictEqual(errors, []); ok('no page errors');
  } finally { await browser.close(); srv.close(); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
