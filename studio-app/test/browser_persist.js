'use strict';
// "Close the app, open it again": the work must come back although the port (and so the browser storage) is new.
const { spawn } = require('child_process');
const path = require('path'); const os = require('os'); const fs = require('fs');
const assert = require('assert');
const server = require('../server');
const puppeteer = require(process.env.PUPPETEER_PATH || 'puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const ok = (m) => console.log('ok ' + (++n) + ' - ' + m);
(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smstudio-'));
  let browser; const errors = [];
  const run = async (fn) => {   // one "app run": a new server on a new random port, a fresh browser profile
    const srv = server.create({ appDir: path.join(__dirname, '..'), wwwDir: path.join(__dirname, '..', 'dash-www'), host: '127.0.0.1', version: 't', dataDir });
    srv.setPort(1); await srv.listen();
    browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
    const page = await browser.newPage(); page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(srv.url(), { waitUntil: 'load' });
    await page.goto(srv.url().replace(/\/\?t=.*/, '/studio/StreetModStudio.html'), { waitUntil: 'load' }); await sleep(1200);
    const port = new URL(srv.url()).port;
    try { return await fn(page, port); } finally { await browser.close(); srv.close(); }
  };
  try {
    const p1 = await run(async (page, port) => {
      await page.evaluate(() => { doc.screens[0].name = 'My race face'; doc.screens[0].items.push(make('shift', 'rpm', 20, 400, 700, 50, { pal: 'custom', p1: '#00ffaa', p2: '#ffee00', p3: '#ff00aa', p4: '#0000ff' })); refresh(); });
      await sleep(900);               // the autosave timer
      await page.evaluate(() => { doc.screens[0].items.push(make('number', 'rpm', 5, 5, 100, 60)); refresh(); });
      await page.goto('about:blank');  // leave at once: the page must write immediately
      return port;
    });
    ok('first run edited and closed (port ' + p1 + ')');
    assert.ok(fs.existsSync(path.join(dataDir, 'studio-doc.json'))); ok('document file written to the data folder');
    const p2 = await run(async (page, port) => {
      const r = await page.evaluate(() => ({ name: doc.screens[0].name, shift: doc.screens[0].items.filter((i) => i.type === 'shift').map((i) => [i.pal, i.p1, i.p4]), n: doc.screens[0].items.length }));
      assert.strictEqual(r.name, 'My race face'); assert.ok(r.shift.some((x) => x[0] === 'custom' && x[1] === '#00ffaa' && x[2] === '#0000ff'));
      return port;
    });
    assert.notStrictEqual(p1, p2); ok('second run (new port ' + p2 + ') shows the saved work, including the shift colors');
    const last = await run(async (page) => page.evaluate(() => doc.screens[0].items.length));
    assert.ok(last >= 2); ok('the edit made right before closing was kept (' + last + ' items)');
    if (errors.length) { console.log(errors.join('\n')); process.exitCode = 1; }
    console.log('PERSIST TEST DONE');
  } catch (e) { console.log('FAIL', e.stack || e); process.exitCode = 1; }
  finally { process.exit(process.exitCode || 0); }
})();
