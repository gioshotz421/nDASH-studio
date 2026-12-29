'use strict';
// CAN page in headless Chrome: DBC import into the table, custom bit rate, apply to the mock dash.
const { spawn } = require('child_process');
const path = require('path'); const fs = require('fs'); const os = require('os');
const assert = require('assert');
const server = require('../server');
const puppeteer = require(process.env.PUPPETEER_PATH || 'puppeteer-core');
const repo = path.join(__dirname, '..', '..');
const MOCK_PORT = 8099;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DBC = [
  'BA_ "Baudrate" 125000;',
  'BO_ 1536 Eng1: 8 ECU', ' SG_ EngineSpeed : 0|16@1+ (0.25,0) [0|8000] "rpm" X', ' SG_ CoolantF : 16|16@1- (0.1,0) [-40|300] "degF" X', ' SG_ Throttle : 32|8@1+ (0.4,0) [0|100] "%" X',
  'BO_ 2566869221 Ext1: 8 ECU', ' SG_ BoostGauge : 0|16@1+ (0.01,0) [0|50] "psi" X',
].join('\n');
(async () => {
  const mock = spawn('python3', [path.join(repo, 'tools', 'webtest', 'mock_server.py'), String(MOCK_PORT)], { stdio: 'ignore' });
  let browser; const errors = [];
  try {
    await sleep(1500);
    const srv = server.create({ appDir: path.join(__dirname, '..'), wwwDir: path.join(__dirname, '..', 'dash-www'), host: '127.0.0.1', version: 'test' });
    srv.setPort(MOCK_PORT); await srv.listen();
    browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox'] });
    const page = await browser.newPage(); await page.setViewport({ width: 1300, height: 900 });
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    await page.goto(srv.url(), { waitUntil: 'load' });
    const base = srv.url().replace(/\/\?t=.*/, '');
    await page.goto(base + '/can.html', { waitUntil: 'load' });
    await page.waitForSelector('#rows [data-row]'); await sleep(800);
    const before = await page.$$eval('#rows [data-row]', (r) => r.length); console.log('rows before:', before);

    const f = path.join(os.tmpdir(), 'test.dbc'); fs.writeFileSync(f, DBC);
    await (await page.$('#dbcFile')).uploadFile(f);
    await page.waitForSelector('#dbcBox:not([hidden])');
    const rows = await page.$$eval('#dbcList .dbc-row', (r) => r.map((x) => ({ on: x.querySelector('[data-dbc-on]').checked, name: x.querySelector('[data-dbc-name]').value, note: x.querySelector('.note').textContent })));
    console.log(JSON.stringify(rows));
    assert.strictEqual(rows.length, 4); assert.ok(rows.every((r) => r.on)); ok('4 signals listed and guessed');
    assert.deepStrictEqual(rows.map((r) => r.name), ['rpm', 'coolant', 'tps', 'map']);
    assert.ok(/F converted/.test(rows[1].note) && /psi/.test(rows[3].note)); ok('names and unit conversions shown');
    // replace table, keep the bit rate offer
    await page.click('#dbcReplace');
    assert.ok(await page.$eval('#dbcBitrateRow', (e) => !e.hidden)); ok('bit rate from the file offered');
    await page.click('#dbcDo');
    await sleep(300);
    const after = await page.$$eval('#rows [data-row] .sig-name', (r) => r.map((x) => x.textContent));
    assert.deepStrictEqual(after, ['rpm', 'coolant', 'tps', 'map']); ok('table replaced with the imported rows');
    assert.strictEqual(await page.$eval('#bitrate', (e) => e.value), '125000'); ok('bit rate set to 125 kbit/s');
    await page.click('#mapApply'); await sleep(500);
    const get = async (p) => (await fetch(base + p, { headers: { Cookie: (await page.cookies()).map((c) => c.name + '=' + c.value).join('; ') } })).json();
    const map = await get('/api/can/map');
    const ent = Object.fromEntries(map.entries.map((e) => [e.signal, e]));
    assert.strictEqual(ent.rpm.factor, 0.25); assert.strictEqual(ent.map.ext, true); assert.ok(Math.abs(ent.coolant.factor - 0.1 / 1.8) < 1e-6);
    ok('table applied to the dash (rpm 0.25, boost 29-bit, coolant converted)');
    // custom bit rate
    await page.select('#bitrate', 'custom');
    assert.ok(await page.$eval('#bitrateCustom', (e) => !e.hidden));
    await page.$eval('#bitrateCustom', (e) => { e.value = ''; }); await page.type('#bitrateCustom', '83333');
    await page.click('#save'); await sleep(500);
    assert.strictEqual((await get('/api/can')).bitrate, 83333); ok('custom bit rate 83333 saved');
    await page.reload({ waitUntil: 'load' }); await sleep(900);
    assert.strictEqual(await page.$eval('#bitrate', (e) => e.value), '83333'); ok('custom rate shows after reload');
    if (errors.length) { console.log(errors.join('\n')); process.exitCode = 1; }
    console.log('CAN BROWSER TEST DONE');
  } catch (e) { console.log('FAIL', e.stack || e); if (errors.length) console.log(errors.join('\n')); process.exitCode = 1; }
  finally { try { await browser.close(); } catch (e) {} mock.kill(); process.exit(process.exitCode || 0); }
})();
let n = 0; function ok(m) { console.log('ok ' + (++n) + ' - ' + m); }
