'use strict';
// Writes the ECU presets of the CAN page (www/presets/). Run: node tools/make_presets.js
// MS3 is read from the firmware's built-in table so the dropdown and "reset" always agree.
// Haltech: "Haltech ECU Broadcast CAN Protocol", document version 2.0 (Nexus 1.25 / Elite 3.11 or later).
// Holley: "Holley EFI 1st Party CAN Communications Protocol" rev 1 (Nov 2024) with the published
//         "HP Dominator & Terminator X DBC" (IDs below are the DBC's, with the 29-bit flag removed).
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, '..', 'www', 'presets');
fs.mkdirSync(out, { recursive: true });
const hex = (n) => '0x' + n.toString(16).toUpperCase();
const R = (x) => Math.round(x * 1e8) / 1e8;

// ---- MS3
const h = fs.readFileSync(path.join(__dirname, '..', 'common', 'config', 'can_map_default.h'), 'utf8');
const lit = h.split('LND_CAN_MAP_DEFAULT_JSON')[1].match(/"(?:[^"\\]|\\.)*"/g).map((x) => JSON.parse(x)).join('');
const ms3 = {
  id: 'ms3', name: 'MegaSquirt MS3 (dash broadcast)', bitrate: 500000,
  notes: 'MS3 "Simplified Dash Broadcasting", base ID 0x5E8, 500 kbit/s. Turn it on in TunerStudio under CAN Parameters.',
  entries: JSON.parse(lit).entries,
};

// ---- Haltech (11-bit, big-endian, 1 Mbit/s)
const KtoC = { factor: 0.1, offset: -273.15 };
const row = (signal, id, start, len, f, o, extra) => Object.assign({ signal, id: hex(id), ext: false, start, len, order: 'motorola', signed: false, factor: R(f), offset: R(o), timeout: 2000 }, extra || {});
// byte pair n (0..3) of a frame: first bit is bit 7 of the first byte
const pair = (n) => n * 16 + 7;
const KPA_G = 0.1 * 0.145038, KPA_OFF = -101.3 * 0.145038;   // kPa (x/10 - 101.3) -> psi gauge
const haltech = {
  id: 'haltech', name: 'Haltech Elite / Nexus (broadcast V2)', bitrate: 1000000,
  notes: 'Haltech ECU Broadcast CAN protocol V2, 1 Mbit/s, 11-bit IDs. Nexus firmware 1.25 or newer, Elite 3.11 or newer. Temperatures are converted from kelvin to deg C, speed to mph, pressures to psi (gauge). AFR is lambda x 14.7 (petrol); change the factor for other fuels.',
  entries: [
    row('rpm', 0x360, pair(0), 16, 1, 0),
    row('map', 0x360, pair(1), 16, 0.1, 0),
    row('tps', 0x360, pair(2), 16, 0.1, 0),
    row('fuel_pressure', 0x361, pair(0), 16, KPA_G, KPA_OFF),
    row('oil_pressure', 0x361, pair(1), 16, KPA_G, KPA_OFF),
    row('inj_duty', 0x362, pair(0), 16, 0.1, 0),
    row('adv', 0x362, pair(2), 16, 0.1, 0, { signed: true }),
    row('pw', 0x364, pair(0), 16, 0.001, 0),
    row('afr', 0x368, pair(0), 16, 0.001 * 14.7, 0),
    row('speed', 0x370, pair(0), 16, 0.1 * 0.621371, 0),
    row('vbat', 0x372, pair(0), 16, 0.1, 0),
    row('egt', 0x373, pair(0), 16, KtoC.factor, KtoC.offset),
    row('coolant', 0x3E0, pair(0), 16, KtoC.factor, KtoC.offset),
    row('iat', 0x3E0, pair(1), 16, KtoC.factor, KtoC.offset),
    row('oil_temp', 0x3E0, pair(3), 16, KtoC.factor, KtoC.offset),
    row('afr_target', 0x3E9, pair(2), 16, 0.001 * 14.7, 0),
  ],
};

// ---- Holley (29-bit, float32, ignore the serial in the low 11 bits)
const MASK = 0x1FFFF800;
const hol = (signal, id, f, o) => ({ signal, id: hex(id), mask: hex(MASK), ext: true, float: true, start: 7, len: 32, order: 'motorola', signed: false, factor: R(f), offset: R(o), timeout: 2000 });
const FtoC = 1 / 1.8, FOFF = -32 / 1.8;
const holley = {
  id: 'holley', name: 'Holley EFI (Terminator X / HP / Dominator)', bitrate: 1000000,
  notes: 'Holley 1st party CAN, 1 Mbit/s, 29-bit IDs, 32-bit float values. The ECU puts its serial number in the low 11 bits of every ID, so the table ignores them (mask 0x1FFFF800). Values come from the published Terminator X / HP / Dominator DBC (Sniper EFI has its own DBC: use Import DBC). Temperatures are converted to deg C, pressures to psi (gauge: psi absolute minus 14.696).',
  entries: [
    hol('rpm', 0x1E005000, 1, 0),
    hol('map', 0x1E071000, 1, 0),
    hol('tps', 0x1E075000, 1, 0),
    hol('coolant', 0x1E0AC000 /* patched below */, FtoC, FOFF),
    hol('iat', 0x1E0A8000 /* patched below */, FtoC, FOFF),
    hol('afr', 0x1E00F000 /* patched below */, 1, 0),
    hol('afr_target', 0x1E015000, 1, 0),
    hol('adv', 0x1E059000 /* patched below */, 1, 0),
    hol('speed', 0x1E371000, 1, 0),
    hol('vbat', 0x1E085000, 1, 0),
    hol('oil_pressure', 0x1E089000, 1, -14.696),
    hol('fuel_pressure', 0x1E08D000, 1, -14.696),
    hol('pw', 0x1E006000 /* patched below */, 1, 0),
    hol('inj_duty', 0x1E00D000, 1, 0),
  ],
};
// The DBC lists IDs as decimal numbers with bit 31 set; these are those numbers.
const DBC = { coolant: 2651312128, iat: 2651295744, afr: 2650902528, adv: 2651164672, pw: 2650836992, rpm: 2650820608, speed: 2654408704, battery: 2651344896, oil_pressure: 2651361280 };
const fromDbc = (n) => n - 2 ** 31;
for (const e of holley.entries) {
  const key = { vbat: 'battery' }[e.signal] || e.signal;
  if (DBC[key] !== undefined) e.id = hex(fromDbc(DBC[key]));
}

const presets = [ms3, haltech, holley];
for (const p of presets) {
  if (p.entries.length > 24) throw new Error(p.id + ': more than 24 entries');
  fs.writeFileSync(path.join(out, p.id + '.json'), JSON.stringify(p, null, 1) + '\n');
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(presets.map((p) => ({ id: p.id, name: p.name })), null, 1) + '\n');
console.log(presets.map((p) => p.id + ': ' + p.entries.length + ' signals').join('\n'));
