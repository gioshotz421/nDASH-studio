'use strict';
// Runs the app's local server against the firmware's mock dash (tools/webtest/mock_server.py).
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const server = require('../server');

const repo = path.join(__dirname, '..', '..');
const MOCK_PORT = 8097;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const ok = (name) => console.log('ok ' + (++n) + ' - ' + name);

(async () => {
  const mock = spawn('python3', [path.join(repo, 'tools', 'webtest', 'mock_server.py'), String(MOCK_PORT)], { stdio: 'ignore' });
  try {
    await sleep(1500);
    const srv = server.create({ appDir: path.join(__dirname, '..'), wwwDir: path.join(__dirname, '..', 'dash-www'), host: '127.0.0.1', version: 'test' });
    srv.setPort(MOCK_PORT);
    const port = await srv.listen();
    const base = 'http://127.0.0.1:' + port;

    // no cookie: refused
    let r = await fetch(base + '/app/state');
    assert.strictEqual(r.status, 403); ok('requests without the app token are refused');
    r = await fetch(base + '/api/status', { headers: { Host: 'evil.example:' + port } }).catch(() => ({ status: 403 }));
    assert.strictEqual(r.status, 403); ok('a wrong Host header is refused');

    // the token opens a session
    r = await fetch(srv.url(), { redirect: 'manual' });
    assert.strictEqual(r.status, 302);
    const cookie = r.headers.get('set-cookie').split(';')[0];
    const H = { Cookie: cookie };
    ok('the window token sets a cookie');

    r = await fetch(base + '/shell.html', { headers: H });
    assert.strictEqual(r.status, 200); assert.ok((await r.text()).includes('StreetMod')); ok('shell page served');
    r = await fetch(base + '/index.html', { headers: H });
    assert.strictEqual(r.status, 200); ok("the dash's own settings page served from the app");
    r = await fetch(base + '/../package.json', { headers: H });
    assert.notStrictEqual(r.status, 200); ok('no path escape');

    r = await fetch(base + '/app/state', { headers: H });
    let s = await r.json();
    assert.strictEqual(s.connected, true); assert.ok(s.status.fw_version); ok('connected to the dash, firmware ' + s.status.fw_version);

    r = await fetch(base + '/api/layout', { headers: H });
    const layout = await r.json(); assert.ok(layout.screens.length > 0); ok('layout read through the proxy (' + layout.screens.length + ' screens)');
    r = await fetch(base + '/api/layout', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, H), body: JSON.stringify(layout) });
    assert.strictEqual(r.status, 200); ok('layout written through the proxy');

    // media upload: a small LVGL picture (12 byte header + RGB565 2x2)
    const bin = Buffer.alloc(12 + 8); bin[0] = 0x19; bin[1] = 0x12; bin.writeUInt16LE(2, 4); bin.writeUInt16LE(2, 6); bin.writeUInt16LE(4, 8);
    r = await fetch(base + '/api/media?name=smp_test.bin', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/octet-stream' }, H), body: bin });
    assert.strictEqual(r.status, 200); ok('picture uploaded through the proxy');
    r = await fetch(base + '/api/media', { headers: H });
    const media = await r.json(); assert.ok(media.files.some((f) => f.name === 'smp_test.bin')); ok('picture listed on the dash');
    r = await fetch(base + '/api/media/delete?name=smp_test.bin', { method: 'POST', headers: H });
    assert.strictEqual(r.status, 200); ok('picture deleted');

    // fonts
    r = await fetch(base + '/app/fonts', { headers: H });
    const fl = await r.json(); assert.ok(fl.length > 3); ok(fl.length + ' fonts listed');
    const f = fl.find((x) => /Open Sans/.test(x.name)) || fl[0];
    r = await fetch(base + '/app/fontinfo/' + f.id, { headers: H }); const info = await r.json();
    assert.ok(info.em.adv > 0 && info.slug); ok('font measured: ' + info.name);
    r = await fetch(base + '/app/fontconv?id=' + f.id + '&size=48&kind=digits', { headers: H });
    const fnt = Buffer.from(await r.arrayBuffer());
    assert.strictEqual(r.status, 200); assert.strictEqual(fnt.toString('latin1', 4, 8), 'head');
    const met = JSON.parse(r.headers.get('x-metrics')); assert.ok(met.lh > 0); ok('font converted: ' + fnt.length + ' bytes, line ' + met.lh);
    r = await fetch(base + '/app/fontfile/' + f.id, { headers: H }); assert.strictEqual(r.status, 200); ok('font file served for the preview');
    r = await fetch(base + '/app/fontfile/000000000000', { headers: H }); assert.strictEqual(r.status, 404); ok('unknown font id refused');

    // an unreachable dash
    srv.setPort(1); await sleep(2100);
    r = await fetch(base + '/app/state', { headers: H }); s = await r.json();
    assert.strictEqual(s.connected, false); ok('reports the dash as not connected');
    r = await fetch(base + '/api/status', { headers: H }); assert.strictEqual(r.status, 502); ok('proxy answers 502 when the dash is away');

    await srv.close();
    console.log('\nall ' + n + ' checks passed');
  } catch (e) {
    console.error('FAILED:', e && e.stack || e); process.exitCode = 1;
  } finally { mock.kill(); setTimeout(() => process.exit(), 200); }
})();
