'use strict';
// The app's local web server (127.0.0.1 only). It serves the Studio and the dash's own settings pages from the app, sends the
// pages' /api, /media, /log and /ota calls on to the dash over Wi-Fi, and offers the computer's fonts to the Studio.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const fonts = require('./fonts');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.ico': 'image/x-icon'
};
const PROXY_PREFIXES = ['/api/', '/media/', '/log/'];

function create(opts) {
  const token = opts.token || crypto.randomBytes(18).toString('hex');
  const state = { host: opts.host || '192.168.4.1', port: 80, up: false, status: null, checked: 0 };
  let listenPort = 0;

  const isProxy = (p) => p === '/ota' || PROXY_PREFIXES.some((x) => p.startsWith(x));

  function send(res, code, body, type, extra) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(code, Object.assign({ 'Content-Type': type || (typeof body === 'object' && !Buffer.isBuffer(body) ? 'application/json' : 'text/plain; charset=utf-8'), 'Content-Length': buf.length, 'Cache-Control': 'no-store' }, extra || {}));
    res.end(buf);
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const parts = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('Too large')); req.destroy(); } else parts.push(c); });
      req.on('end', () => resolve(Buffer.concat(parts)));
      req.on('error', reject);
    });
  }

  function dashRequest(method, urlPath, headers, timeout) {
    return http.request({ host: state.host, port: state.port, method, path: urlPath, headers, timeout: timeout || 8000 });
  }

  // Is the dash there? (a quick GET of /api/status, at most every 2 seconds)
  function ping() {
    return new Promise((resolve) => {
      if (Date.now() - state.checked < 2000) return resolve();
      state.checked = Date.now();
      const r = dashRequest('GET', '/api/status', { Connection: 'close' }, 1500);
      r.on('response', (resp) => {
        const parts = [];
        resp.on('data', (c) => parts.push(c));
        resp.on('end', () => {
          state.up = resp.statusCode === 200 || resp.statusCode === 401;
          try { state.status = JSON.parse(Buffer.concat(parts).toString()); } catch (e) { state.status = null; }
          resolve();
        });
      });
      r.on('timeout', () => r.destroy());
      r.on('error', () => { state.up = false; state.status = null; resolve(); });
      r.end();
    });
  }

  function proxy(req, res) {
    const headers = {};
    for (const k of ['authorization', 'content-type', 'content-length', 'accept', 'range']) if (req.headers[k]) headers[k] = req.headers[k];
    headers.Connection = 'close';
    const up = dashRequest(req.method, req.url, headers, 120000);
    up.on('response', (r) => {
      const h = Object.assign({}, r.headers); delete h.connection; delete h['transfer-encoding'];
      res.writeHead(r.statusCode, h);
      r.pipe(res);
    });
    const fail = () => { state.up = false; if (!res.headersSent) send(res, 502, { error: 'The dash did not answer. Check that this computer is connected to the dash Wi-Fi.' }); else res.destroy(); };
    up.on('timeout', () => { up.destroy(); });
    up.on('error', fail);
    req.pipe(up);
  }

  async function appApi(req, res, u) {
    const p = u.pathname;
    if (p === '/app/state' && req.method === 'GET') {
      await ping();
      return send(res, 200, { host: state.host, connected: state.up, status: state.status, platform: process.platform, app: opts.version || '' });
    }
    // The Studio's working document, kept on disk (browser storage is tied to this run's random port, so it was lost on exit).
    if (p === '/app/store') {
      if (!opts.dataDir) return send(res, 404, 'No storage folder');
      const file = path.join(opts.dataDir, 'studio-doc.json');
      if (req.method === 'GET') {
        let text = '';
        try { text = fs.readFileSync(file, 'utf8'); } catch (e) { try { text = fs.readFileSync(file + '.bak', 'utf8'); } catch (e2) { /* nothing saved yet */ } }
        return send(res, text ? 200 : 204, text || '', 'application/json');
      }
      if (req.method === 'PUT' || req.method === 'POST') {
        const body = await readBody(req, 60e6);
        try { JSON.parse(body.toString()); } catch (e) { return send(res, 400, 'Not JSON'); }
        fs.mkdirSync(opts.dataDir, { recursive: true });
        try { fs.copyFileSync(file, file + '.bak'); } catch (e) { /* first save */ }
        fs.writeFileSync(file + '.tmp', body);
        fs.renameSync(file + '.tmp', file);
        return send(res, 200, { ok: true });
      }
    }
    // Named designs ("My designs"): one JSON file each in <dataDir>/designs.
    if (p === '/app/designs' || p.startsWith('/app/designs/')) {
      if (!opts.dataDir) return send(res, 404, 'No storage folder');
      const dir = path.join(opts.dataDir, 'designs');
      if (p === '/app/designs' && req.method === 'GET') {
        const out = [];
        try {
          for (const f of fs.readdirSync(dir)) {
            if (!/^[a-z0-9]{6,32}\.json$/.test(f)) continue;
            try {
              const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
              out.push({ id: f.slice(0, -5), name: String(j.name || 'Untitled'), updated: +j.updated || 0, screens: j.doc && j.doc.screens ? j.doc.screens.length : 0 });
            } catch (e) { /* a broken file is skipped */ }
          }
        } catch (e) { /* no folder yet */ }
        out.sort((x, y) => y.updated - x.updated);
        return send(res, 200, out);
      }
      const m = /^\/app\/designs\/([a-z0-9]{6,32})$/.exec(p);
      if (!m) return send(res, 400, 'Bad design id');
      const file = path.join(dir, m[1] + '.json');
      if (req.method === 'GET') {
        if (!fs.existsSync(file)) return send(res, 404, 'No such design');
        return send(res, 200, fs.readFileSync(file, 'utf8'), 'application/json');
      }
      if (req.method === 'PUT' || req.method === 'POST') {
        const body = await readBody(req, 60e6);
        let j; try { j = JSON.parse(body.toString()); } catch (e) { return send(res, 400, 'Not JSON'); }
        if (!j || typeof j.name !== 'string' || !j.doc || !Array.isArray(j.doc.screens)) return send(res, 400, 'Not a design');
        j.name = j.name.slice(0, 60); j.updated = Date.now();
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file + '.tmp', JSON.stringify(j));
        fs.renameSync(file + '.tmp', file);
        return send(res, 200, { ok: true, id: m[1], updated: j.updated });
      }
      if (req.method === 'DELETE') {
        try { fs.unlinkSync(file); } catch (e) { /* already gone */ }
        return send(res, 200, { ok: true });
      }
    }
    if (p === '/app/dash' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req, 2000)).toString() || '{}');
      const host = String(b.host || '').trim();
      if (!/^[a-z0-9.\-]{1,64}$/i.test(host)) return send(res, 400, { error: 'That is not a valid address.' });
      state.host = host; state.up = false; state.checked = 0;
      if (opts.saveHost) opts.saveHost(host);
      await ping();
      return send(res, 200, { host: state.host, connected: state.up });
    }
    if (p === '/app/fonts' && req.method === 'GET') {
      const list = await fonts.listFonts(u.searchParams.get('refresh') === '1');
      return send(res, 200, list.map((f) => ({ id: f.id, name: f.name })));
    }
    let m = /^\/app\/fontfile\/([0-9a-f]{12})$/.exec(p);
    if (m && req.method === 'GET') {
      const f = await fonts.byId(m[1]);
      if (!f) return send(res, 404, 'No such font');
      return send(res, 200, fs.readFileSync(f.file), TYPES[path.extname(f.file).toLowerCase()] || 'font/ttf', { 'Cache-Control': 'max-age=3600' });
    }
    m = /^\/app\/fontinfo\/([0-9a-f]{12})$/.exec(p);
    if (m && req.method === 'GET') {
      const f = await fonts.byId(m[1]);
      if (!f) return send(res, 404, 'No such font');
      return send(res, 200, { id: f.id, name: f.name, slug: fonts.slugOf(f), em: fonts.measure(f.file) });
    }
    if (p === '/app/fontconv' && req.method === 'GET') {
      const f = await fonts.byId(u.searchParams.get('id') || '');
      const size = parseInt(u.searchParams.get('size'), 10), kind = u.searchParams.get('kind') === 'digits' ? 'digits' : 'text';
      if (!f || !(size >= 8 && size <= 200)) return send(res, 400, { error: 'Bad font request.' });
      const r = await fonts.convertFont(f.file, size, kind);
      return send(res, 200, r.data, 'application/octet-stream', { 'X-Metrics': JSON.stringify(r.metrics) });
    }
    return send(res, 404, { error: 'Not found' });
  }

  function serveFile(res, file) {
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'Not found');
      send(res, 200, data, TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream');
    });
  }

  function staticFile(res, pathname) {
    if (pathname === '/') pathname = '/shell.html';
    if (pathname.includes('..') || pathname.includes('\\') || pathname.includes('\0')) return send(res, 404, 'Not found');
    // the app's own pages, then the Studio's files, then the dash's pages
    const roots = [[opts.appDir, ['/shell.html']], [path.join(opts.appDir, 'studio'), null], [opts.wwwDir, null]];
    if (pathname.startsWith('/studio/')) return serveFile(res, path.join(opts.appDir, pathname));
    for (const [root, only] of roots) {
      if (only && !only.includes(pathname)) continue;
      const f = path.join(root, pathname);
      if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) return serveFile(res, f);
    }
    return send(res, 404, 'Not found');
  }

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      const host = (req.headers.host || '').toLowerCase();
      if (host !== '127.0.0.1:' + listenPort && host !== 'localhost:' + listenPort) return send(res, 403, 'Forbidden');
      // the window is opened with ?t=TOKEN once; after that a cookie proves the request comes from the app's own pages
      if (u.searchParams.get('t') === token) {
        res.writeHead(302, { 'Set-Cookie': 'smst=' + token + '; HttpOnly; SameSite=Strict; Path=/', Location: u.pathname === '/' ? '/shell.html' : u.pathname });
        return res.end();
      }
      if (!/(?:^|;\s*)smst=([0-9a-f]+)/.test(req.headers.cookie || '') || RegExp.$1 !== token) return send(res, 403, 'Forbidden');
      if (u.pathname.startsWith('/app/')) return await appApi(req, res, u);
      if (isProxy(u.pathname)) return proxy(req, res);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
      return staticFile(res, u.pathname);
    } catch (e) {
      if (!res.headersSent) send(res, 500, { error: String(e && e.message || e) });
      else res.destroy();
    }
  });

  return {
    token, state,
    listen: () => new Promise((resolve) => server.listen(opts.port || 0, '127.0.0.1', () => { listenPort = server.address().port; resolve(listenPort); })),
    close: () => new Promise((resolve) => server.close(resolve)),
    url: () => 'http://127.0.0.1:' + listenPort + '/?t=' + token,
    setPort: (p) => { state.port = p; }
  };
}

module.exports = { create };
