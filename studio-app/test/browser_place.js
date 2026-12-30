'use strict';
const path = require('path'); const fs = require('fs'); const os = require('os'); const assert = require('assert');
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
    await page.setViewport({ width: 1400, height: 1000 });
    await page.goto(srv.url(), { waitUntil: 'load' });
    await page.goto(srv.url().replace(/\/\?t=.*/, '/studio/StreetModStudio.html'), { waitUntil: 'load' }); await sleep(1000);
    // a wide test picture: red left half, blue right half, 900 x 300
    const dataUrl = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 300; const x = c.getContext('2d'); x.fillStyle = '#ff0000'; x.fillRect(0, 0, 450, 300); x.fillStyle = '#0000ff'; x.fillRect(450, 0, 450, 300); return c.toDataURL('image/png'); });
    const f = path.join(os.tmpdir(), 'wide.png'); fs.writeFileSync(f, Buffer.from(dataUrl.split(',')[1], 'base64'));
    await page.evaluate(() => { sel = null; inspect(); });
    await page.click('#s-analog'); await sleep(300);
    await page.evaluate(() => { sel = scr().items.find((i) => i.type === 'analog').id; inspect(); });
    await (await page.$('#face-file')).uploadFile(f); await sleep(700);
    assert.ok(await page.$eval('#sk-place', (e) => !e.hidden)); assert.ok(await page.$eval('#sk-use', (e) => e.disabled)); ok('imported image opens the placement bar');
    const box = await (await page.$('#sk-ov')).boundingBox();
    const centerCol = () => page.evaluate(() => { const d = document.getElementById('sk-ov').getContext('2d').getImageData(240, 240, 1, 1).data; return [d[0], d[2]]; });
    let c = await centerCol(); assert.ok(c[0] > 200 || c[1] > 200); ok('image is shown filling the circle');
    // drag the image left by 200 px (canvas units ~ 200*box.width/480) -> center moves into the blue half
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 - 150, box.y + box.height / 2, { steps: 5 }); await page.mouse.up();
    const pos = await page.evaluate(() => [Math.round(LY.x), Math.round(LY.s0 * 100) / 100]);
    assert.ok(pos[0] < 140); ok('dragging moves the image (x now ' + pos[0] + ')');
    await page.evaluate(() => { const z = document.getElementById('sk-zoom'); z.value = 300; z.dispatchEvent(new Event('input')); });
    assert.ok(await page.evaluate(() => Math.abs(LY.s / LY.s0 - 3) < .01)); ok('zoom slider zooms to 300%');
    await page.click('#sk-fit'); assert.ok(await page.evaluate(() => Math.abs(LY.s - 480 / 900) < .001 && LY.x == 240)); ok('Fit whole image shows the whole picture centered');
    await page.click('#sk-cover'); await page.click('#sk-ok'); await sleep(200);
    assert.ok(await page.$eval('#sk-place', (e) => e.hidden)); assert.ok(await page.$eval('#sk-use', (e) => !e.disabled)); ok('Place image commits it and re-enables Use');
    const px = await page.evaluate(() => { const d = document.getElementById('sk-cv').getContext('2d').getImageData(100, 240, 1, 1).data; const e = document.getElementById('sk-cv').getContext('2d').getImageData(380, 240, 1, 1).data; return [d[0], e[2]]; });
    assert.ok(px[0] > 200 && px[1] > 200); ok('image landed on the pad (red left, blue right)');
    await page.click('#sk-use'); await sleep(200);
    assert.ok(await page.evaluate(() => scr().items.find((i) => i.type === 'analog').face.length > 1000)); ok('used as the gauge face');
    assert.deepStrictEqual(errors, []); ok('no page errors');
  } finally { await browser.close(); srv.close(); }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
