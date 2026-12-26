'use strict';
// Fonts installed on this computer: listing, measuring, and converting to the LVGL .fnt files the dash loads.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const opentype = require('opentype.js');

const FONT_EXT = /\.(ttf|otf)$/i;
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex');

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

// Windows keeps the list of installed fonts in the registry: "Arial Bold (TrueType)  REG_SZ  arialbd.ttf"
async function listWindows() {
  const out = [];
  const winFonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
  for (const key of ['HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts', 'HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts']) {
    const text = await run('reg', ['query', key]);
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s+(.+?)\s+REG_SZ\s+(.+?)\s*$/.exec(line);
      if (!m) continue;
      let file = m[2];
      if (!FONT_EXT.test(file)) continue;   // collections (.ttc) and bitmap fonts are left out
      if (!/^[a-z]:\\|^\\\\/i.test(file)) file = path.join(winFonts, file);
      out.push({ name: m[1].replace(/\s*\((TrueType|OpenType|All res)\)\s*$/i, ''), file });
    }
  }
  return out;
}

async function listLinux() {
  const text = await run('fc-list', [':', 'family', 'style', 'file']);
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^(.+?\.(?:ttf|otf)):\s*(.+?)(?::style=(.*))?$/i.exec(line.trim());
    if (!m) continue;
    const fam = m[2].split(',')[0].trim(), style = (m[3] || '').split(',')[0].trim();
    out.push({ name: style && !/^regular$/i.test(style) ? fam + ' ' + style : fam, file: m[1] });
  }
  return out;
}

function listFolders(dirs) {
  const out = [];
  const walk = (d, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (FONT_EXT.test(e.name)) out.push({ name: e.name.replace(FONT_EXT, '').replace(/[-_]/g, ' '), file: p });
    }
  };
  dirs.forEach((d) => walk(d, 0));
  return out;
}

let cache = null;
async function listFonts(force) {
  if (cache && !force) return cache;
  let raw;
  if (process.platform === 'win32') raw = await listWindows();
  else if (process.platform === 'darwin') raw = listFolders(['/System/Library/Fonts', '/Library/Fonts', path.join(os.homedir(), 'Library/Fonts')]);
  else raw = await listLinux();
  const seen = new Set(), list = [];
  for (const f of raw) {
    if (seen.has(f.file) || !fs.existsSync(f.file)) continue;
    seen.add(f.file);
    list.push({ id: sha(f.file).slice(0, 12), name: f.name, file: f.file });
  }
  list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  cache = list;
  return list;
}

const byId = async (id) => (await listFonts()).find((f) => f.id === id) || null;

// A short file-name-safe name for the font: letters and digits of its name, then 3 characters of its id.
function slugOf(f) {
  const base = f.name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 11) || 'font';
  return base + f.id.slice(0, 3);
}

// Sizes in em units (divide by the units per em of the font), enough to choose a pixel size before converting.
function measure(file) {
  const buf = fs.readFileSync(file);
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const upem = font.unitsPerEm || 1000;
  const g0 = font.charToGlyph('0'), m0 = g0.getMetrics();
  return {
    upem,
    asc: (font.ascender || 0) / upem,
    desc: (font.descender || 0) / upem,
    digitTop: (m0.yMax || 0) / upem,
    digitBottom: (m0.yMin || 0) / upem,
    adv: (g0.advanceWidth || 0) / upem,
    hasDegree: font.charToGlyphIndex('\u00b0') > 0
  };
}

const RANGES = {
  digits: { ranges: [{ range: [0x30, 0x39, 0x30] }, { symbols: '.-+:/%\u00b0 ' }] },
  text: { ranges: [{ range: [0x20, 0x7e, 0x20] }, { symbols: '\u00b0' }] }
};

// The converted font file and its line metrics, read back from the file (what the dash will actually draw).
async function convertFont(file, size, kind) {
  const convert = require('lv_font_conv/lib/convert');
  const buf = fs.readFileSync(file);
  const spec = RANGES[kind] || RANGES.text;
  const out = await convert({
    font: [{ source_path: path.basename(file), source_bin: buf, ranges: spec.ranges }],
    size, bpp: 4, format: 'bin', no_compress: false, lcd: false, lcd_v: false, use_color_font: false,
    no_kerning: true, output: 'font.fnt', autohint_off: false, autohint_strong: false, no_prefilter: false
  });
  const data = Object.values(out)[0];
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (String.fromCharCode(data[4], data[5], data[6], data[7]) !== 'head') throw new Error('Unexpected font data');
  const asc = dv.getInt16(16, true), desc = dv.getInt16(18, true);
  const em = measure(file);
  const dtop = Math.max(1, Math.round(em.digitTop * size)), dbot = Math.round(em.digitBottom * size);
  return {
    data: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
    metrics: { lh: asc - desc, base: -desc, adv: Math.max(1, Math.round(em.adv * size)), dh: Math.max(1, dtop - dbot), dtop }
  };
}

module.exports = { listFonts, byId, slugOf, measure, convertFont };
