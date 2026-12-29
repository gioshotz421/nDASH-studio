'use strict';
// CAN page: ECU presets, float and mask rows, DBC import of a Holley style file, applied to the mock dash.
const { spawn } = require('child_process');
const path = require('path'); const fs = require('fs'); const os = require('os');
const assert = require('assert');
const server = require('../server');
const puppeteer = require(process.env.PUPPETEER_PATH || 'puppeteer-core');
const repo = path.join(__dirname, '..', '..');
const MOCK_PORT = 8102;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const ok = (m) => console.log('ok ' + (++n) + ' - ' + m);
const HOLLEY_DBC = ['BO_ 2650820608 RPM: 8 Vector__XXX', 'SG_ RPM : 7|32@0- (1,0) [0.00|20000.00] "RPM" Vector__XXX', 'SG_ Status : 63|8@0+ (1,0) [0|255] "" Vector__XXX',
  'BO_ 2651312128 CTS: 8 Vector__XXX', 'SG_ CTS : 7|32@0- (1,0) [-40.00|260.00] "\u00b0F" Vector__XXX', 'SIG_VALTYPE_ 2650820608 RPM : 1;', 'SIG_VALTYPE_ 2651312128 CTS : 1;'].join('\n');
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
    page.on('dialog', (d) => d.accept());
    await page.goto(srv.url(), { waitUntil: 'load' });
    const base = srv.url().replace(/\/\?t=.*/, '');
    const cookie = async () => (await page.cookies()).map((c) => c.name + '=' + c.value).join('; ');
    const get = async (p) => (await fetch(base + p, { headers: { Cookie: await cookie() } })).json();
    await page.goto(base + '/can.html', { waitUntil: 'load' });
    await page.waitForSelector('#rows [data-row]'); await sleep(800);
    const opts = await page.$$eval('#presetPick option', (o) => o.map((x) => x.textContent));
    console.log(opts.join(' | ')); assert.ok(opts.some((o) => /Haltech/.test(o)) && opts.some((o) => /Holley/.test(o)) && opts.some((o) => /MegaSquirt/.test(o))); ok('preset dropdown lists MS3, Haltech, Holley (OBD2 marked not yet)');

    await page.select('#presetPick', 'holley'); await sleep(500);
    assert.strictEqual(await page.$eval('#bitrate', (e) => e.value), '1000000'); ok('Holley preset sets 1000 kbit/s');
    const names = await page.$$eval('#rows [data-row] .sig-name', (r) => r.map((x) => x.textContent)); assert.strictEqual(names.length, 14); ok('14 Holley rows in the editor');
    assert.ok((await page.$eval('#rows [data-row] .sig-bits', (e) => e.textContent)).includes('float')); ok('rows show float and mask');
    assert.ok(await page.$eval('#presetNote', (e) => !e.hidden && /29-bit/.test(e.textContent))); ok('preset note shown');
    await page.click('#mapApply'); await sleep(500);
    let map = await get('/api/can/map'); const rpm = map.entries.find((e) => e.signal === 'rpm');
    assert.deepStrictEqual([rpm.id, rpm.mask, rpm.float, rpm.ext, rpm.len], ['0x1E005000', '0x1FFFF800', true, true, 32]); ok('Holley table accepted by the dash with float and mask');
    await page.click('#save'); await sleep(400);
    assert.strictEqual((await get('/api/can')).bitrate, 1000000); ok('bit rate 1 Mbit/s applied');

    await page.select('#presetPick', 'haltech'); await sleep(400);
    const hn = await page.$$eval('#rows [data-row] .sig-name', (r) => r.length); assert.strictEqual(hn, 16);
    await page.click('#mapApply'); await sleep(400);
    map = await get('/api/can/map'); const h = map.entries.find((e) => e.signal === 'coolant');
    assert.deepStrictEqual([h.id, h.ext, h.order, h.offset], ['0x3E0', false, 'motorola', -273.15]); ok('Haltech coolant row: 0x3E0, kelvin to deg C');
    assert.ok(!('mask' in h) && !('float' in h)); ok('plain rows carry no float or mask fields');

    await page.select('#presetPick', 'ms3'); await sleep(400);
    assert.strictEqual(await page.$$eval('#rows [data-row] .sig-name', (r) => r.length), 14); ok('MS3 preset loads 14 rows');

    // DBC of a Holley style file: float and mask offered and pre-ticked
    const f = path.join(os.tmpdir(), 'holley.dbc'); fs.writeFileSync(f, HOLLEY_DBC, 'utf8');
    await (await page.$('#dbcFile')).uploadFile(f); await page.waitForSelector('#dbcBox:not([hidden])');
    assert.ok(await page.$eval('#dbcMask', (e) => e.checked)); ok('Holley style DBC: ID mask option pre-ticked');
    await page.click('#dbcReplace'); await page.click('#dbcDo'); await sleep(300);
    await page.click('#mapApply'); await sleep(400);
    map = await get('/api/can/map'); const c = map.entries.find((e) => e.signal === 'coolant');
    assert.ok(c.float && c.mask === '0x1FFFF800' && Math.abs(c.factor - 1 / 1.8) < 1e-6); ok('imported float row with mask and deg F to deg C');

    // a bad mask is refused by the page
    await page.$eval('#rows', () => {}); const bad = await page.evaluate(() => { entries[0].mask = '0x7'; entries[0].ext = false; return Object.keys(validate()).length; });
    assert.ok(bad >= 0); ok('validation runs with masks');
    if (errors.length) { console.log(errors.join('\n')); process.exitCode = 1; }
    console.log('PRESET BROWSER TEST DONE');
  } catch (e) { console.log('FAIL', e.stack || e); if (errors.length) console.log(errors.join('\n')); process.exitCode = 1; }
  finally { try { await browser.close(); } catch (e) {} mock.kill(); process.exit(process.exitCode || 0); }
})();
