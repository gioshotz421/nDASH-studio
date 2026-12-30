'use strict';
// Opens StreetModStudio in headless Chrome against the app server and the mock dash, and sends a face with a computer font and a picture.
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const server = require('../server');
const puppeteer = require(process.env.PUPPETEER_PATH || 'puppeteer-core');
const repo = path.join(__dirname, '..', '..');
const MOCK_PORT = 8098;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAGElEQVQYV2P8z8Dwn4EIwDiqkL4KGEEKAM6gA/XOWJKAAAAAAElFTkSuQmCC';
(async () => {
  const mock = spawn('python3', [path.join(repo, 'tools', 'webtest', 'mock_server.py'), String(MOCK_PORT)], { stdio: 'ignore' });
  let browser, srv;
  const errors = [];
  try {
    await sleep(1500);
    srv = server.create({ appDir: path.join(__dirname, '..'), wwwDir: path.join(__dirname, '..', 'dash-www'), host: '127.0.0.1', version: 'test', dataDir: require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'smst-')) });
    srv.setPort(MOCK_PORT);
    await srv.listen();
    browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('favicon.ico')) errors.push('http ' + r.status() + ' ' + r.url()); });
    await page.goto(srv.url(), { waitUntil: 'load' });
    await page.goto(srv.url().replace(/\/\?t=.*/, '/studio/StreetModStudio.html'), { waitUntil: 'load' });
    assert.strictEqual(await page.title(), 'StreetModStudio'); console.log('ok title');
    await sleep(800);
    assert.ok(await page.$eval('#senddash', (b) => !b.hidden), 'send button visible'); console.log('ok send button shown in the app');
    const nfonts = await page.evaluate(() => APP.fonts.length); console.log('fonts listed:', nfonts); assert.ok(nfonts > 0);
    // pick a font and add a picture
    const res = await page.evaluate(async (png) => {
      const f = APP.fonts.find((x) => /sans/i.test(x.name)) || APP.fonts[0];
      await loadFace(f.name);
      const n = doc.screens[0].items.find((i) => i.type === 'number');
      n.font = f.name;
      const p = make('picture', null, 20, 20, 80, 60, {});
      p.src = 'data:image/png;base64,' + png; p.imgName = 't.png';
      doc.screens[0].items.push(p);
      refresh();
      return { font: f.name, picId: p.id };
    }, PNG);
    console.log('using', res.font);
    await page.evaluate(() => { sendToDash(); });
    await page.waitForFunction(() => !document.getElementById('sendclose').hidden, { timeout: 60000 });
    const log = await page.$$eval('#sendlog li', (l) => l.map((x) => x.className + ' | ' + x.textContent));
    console.log(log.join('\n'));
    assert.ok(log.some((l) => l.startsWith('ok | Faces sent')), 'faces sent');
    assert.ok(!log.some((l) => l.startsWith('bad')), 'no failures');
    const base = srv.url().replace(/\/\?t=.*/, '');
    const cookie = (await page.cookies()).map((c) => c.name + '=' + c.value).join('; ');
    const m = await (await fetch(base + '/api/media', { headers: { Cookie: cookie } })).json();
    console.log('media on dash:', JSON.stringify(m).slice(0, 300));
    const lay = await (await fetch(base + '/api/layout', { headers: { Cookie: cookie } })).text();
    assert.ok(/img:smp_/.test(lay), 'layout references the picture'); assert.ok(/sm_/.test(lay), 'layout references a computer font');
    console.log('ok layout has picture and font; size', lay.length);
    if (errors.length) { console.log(errors.join('\n')); process.exitCode = 1; }
    console.log('BROWSER TEST DONE');
  } catch (e) { console.log('FAIL', e.stack || e); if (errors.length) console.log(errors.join('\n')); process.exitCode = 1; }
  finally { try { await browser.close(); } catch (e) {} mock.kill(); process.exit(process.exitCode || 0); }
})();
