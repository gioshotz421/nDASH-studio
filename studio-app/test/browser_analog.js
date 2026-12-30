'use strict';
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
    await page.evaluate(() => { sel = null; inspect(); });
    await page.click('#s-analog'); await sleep(300);
    const r = await page.evaluate(() => {
      const it = scr().items.filter((i) => i.type === 'analog');
      const c = window.toNdash(doc, {});
      const dials = c.layout.screens[cur].widgets.filter((w) => w.type === 'dial');
      return { analog: it.length, dials: dials.map((d) => ({ s: d.signal, ticks: d.ticks, every: d.major_every, div: d.label_div, bg: d.bg_color, needle: d.needle_color })), warns: c.warnings, svg: document.querySelectorAll('.w svg line').length };
    });
    assert.strictEqual(r.analog, 2); ok('button adds the two analog gauges');
    const sp = r.dials.find((d) => d.s === 'speed'), rp = r.dials.find((d) => d.s === 'rpm');
    assert.ok(sp && rp); ok('both convert to dash dials');
    assert.deepStrictEqual([rp.ticks, rp.every, rp.div], [15, 2, 1000]); ok('tach: tick every 500 rpm, label every 1000');
    assert.deepStrictEqual([sp.ticks, sp.every, sp.div], [17, 2, 1]); ok('speedo: tick every 10 mph, label every 20');
    assert.strictEqual(sp.bg, '#efece3'); assert.strictEqual(sp.needle, '#e8590c'); ok('face and needle colors carried over');
    assert.ok(r.svg > 30); ok('the preview draws tick marks (' + r.svg + ' lines)');
    await page.evaluate(() => { sel = scr().items.find((i) => i.type === 'analog').id; inspect(); });
    await page.$eval('[data-k="fill"]', (el) => { el.value = '#112233'; el.dispatchEvent(new Event('change')); });
    const f = await page.evaluate(() => scr().items.find((i) => i.type === 'analog').fill);
    assert.strictEqual(f, '#112233'); ok('face color is editable');
    console.log('warnings:', JSON.stringify(r.warns));
    assert.deepStrictEqual(errors, []); ok('no page errors');
  } finally { await browser.close(); srv.close(); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
