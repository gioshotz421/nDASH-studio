'use strict';
// Tests www/dbc.js: parsing, skipping, unit conversion, and that the rows read the same values as the dash would.
const assert = require('assert');
const D = require('../../www/dbc.js');
let n = 0; const ok = (m) => console.log('ok ' + (++n) + ' - ' + m);

// the same bit walk as common/config/can_map.c and www/can.js
function extract(e, bytes) {
  const mot = e.order === 'motorola'; let pos = e.start, raw = 0;
  for (let i = 0; i < e.len; i++) {
    const bit = ((bytes[pos >> 3] || 0) >> (pos & 7)) & 1;
    if (mot) raw = raw * 2 + bit; else raw += bit * Math.pow(2, i);
    pos = mot ? (pos % 8 === 0 ? pos + 15 : pos - 1) : pos + 1;
  }
  if (e.signed && raw >= Math.pow(2, e.len - 1)) raw -= Math.pow(2, e.len);
  return raw * e.factor + e.offset;
}

const dbc = [
  'VERSION ""', 'BA_ "Baudrate" 500000;', '',
  'BO_ 1512 MS3_Basic: 8 ECU', ' SG_ rpm : 23|16@0+ (1,0) [0|8000] "rpm" Vector__XXX', ' SG_ MAP : 7|16@0- (0.1,0) [-100|600] "kPa" Vector__XXX',
  ' SG_ CLT_F : 39|16@0- (0.1,0) [-40|400] "degF" Vector__XXX',
  'BO_ 2566869221 Ext_Frame: 8 ECU', ' SG_ VehSpeed : 0|16@1+ (0.01,0) [0|300] "km/h" Vector__XXX', ' SG_ Mux : 16|8@1+ (1,0) [0|0] "" Vector__XXX',
  ' SG_ MuxedVal m1 : 24|16@1+ (1,0) [0|0] "" Vector__XXX', ' SG_ BigFloat : 0|32@1+ (1,0) [0|0] "" Vector__XXX',
  'BO_ 100 FdFrame: 16', ' SG_ Far : 0|8@1+ (1,0) [0|0] "" Vector__XXX',
  'BO_ 200 Edge: 8 ECU', ' SG_ Overflow : 60|16@1+ (1,0) [0|0] "" Vector__XXX', ' SG_ BattV : 0|8@1+ (0.1,0) [0|25] "V" Vector__XXX',
  'SIG_VALTYPE_ 2566869221 BigFloat : 1;',
].join('\r\n');

const r = D.parse(dbc);
assert.strictEqual(r.bitrate, 500000); ok('bitrate read from the file');
const byName = Object.fromEntries(r.signals.map((s) => [s.name, s]));
assert.deepStrictEqual(Object.keys(byName).sort(), ['BattV', 'BigFloat', 'CLT_F', 'MAP', 'Mux', 'VehSpeed', 'rpm']);
ok('usable signals found (CRLF file)');
const why = Object.fromEntries(r.skipped.map((s) => [s.name, s.why]));
assert.ok(/multiplexed/.test(why.MuxedVal) && /CAN FD/.test(why.Far) && /fit/.test(why.Overflow));
ok('multiplexed, CAN FD and overflowing signals are skipped with a reason');
assert.strictEqual(byName.BigFloat.isFloat, true); assert.strictEqual(D.toEntry(byName.BigFloat, 'x').float, true); ok('32-bit float signals are kept and marked float');
const dbl = D.parse('BO_ 5 M: 8 E\n SG_ D : 0|64@1+ (1,0) [0|0] "" X\n SG_ F16 : 0|16@1+ (1,0) [0|0] "" X\nSIG_VALTYPE_ 5 D : 2;\nSIG_VALTYPE_ 5 F16 : 1;');
assert.strictEqual(dbl.signals.length, 0); assert.strictEqual(dbl.skipped.length, 2); ok('doubles and non-32-bit floats are skipped');
assert.strictEqual(byName.VehSpeed.ext, true); assert.strictEqual(byName.VehSpeed.id, 2566869221 & 0x1FFFFFFF); ok('29-bit IDs recognised (bit 31 flag removed)');
assert.strictEqual(byName.rpm.dash, 'rpm'); assert.strictEqual(byName.CLT_F.dash, 'coolant'); assert.strictEqual(byName.VehSpeed.dash, 'speed'); assert.strictEqual(byName.BattV.dash, 'vbat'); ok('dash signal guessed from names');

// compare with the built-in MS3 table: rpm at 0x5E8 start 23 len 16 motorola; coolant factor 0.05555556 offset -17.77778
const frame = [0x00, 0x64, 0x11, 0x94, 0x03, 0x20, 0, 0];     // MAP 10.0 kPa(100), rpm 4500, CLT 0x0320=800 -> 80.0 degF
const rpm = D.toEntry(byName.rpm, 'rpm'); assert.strictEqual(extract(rpm, frame), 4500); ok('rpm row reads 4500');
const clt = D.toEntry(byName.CLT_F, 'coolant'); const c = extract(clt, frame);
assert.ok(Math.abs(c - (80 - 32) / 1.8) < 0.01, 'coolant ' + c); ok('deg F column converted to deg C: ' + c.toFixed(2));
const sp = D.toEntry(byName.VehSpeed, 'speed'); assert.ok(Math.abs(extract(sp, [0x10, 0x27, 0, 0, 0, 0, 0, 0]) - 100 * 0.621371) < 0.01); ok('km/h converted to mph');
assert.strictEqual(sp.id, '0x' + (2566869221 & 0x1FFFFFFF).toString(16).toUpperCase()); assert.strictEqual(sp.ext, true);
assert.strictEqual(D.sanitiseName('Engine Speed (rpm)!!'), 'EngineSpeedrpm'); assert.strictEqual(D.sanitiseName('a'.repeat(30)).length, 15); ok('names fit the dash (letters, digits, underscore, 15 characters)');
assert.strictEqual(D.parse('BA_ "Baudrate" 500;').bitrate, 500000); assert.strictEqual(D.parse('BA_ "Baudrate" 5;').bitrate, 0); ok('bitrate in kbit/s accepted, nonsense ignored');
assert.deepStrictEqual(D.parse('').signals, []); assert.deepStrictEqual(D.parse('random text\n\u0000\u0001').signals, []); ok('empty or non-DBC text gives nothing and does not throw');
// Holley style: float32 in bytes 0-3 (motorola 7|32), extended IDs with the ECU serial in the low 11 bits
const hol = D.parse(['BO_ 2650820608 RPM: 8 Vector__XXX', 'SG_ RPM : 7|32@0- (1,0) [0.00|20000.00] "RPM" Vector__XXX', 'SG_ Status : 63|8@0+ (1,0) [0|255] "" Vector__XXX',
  'BO_ 2651312128 CTS: 8 Vector__XXX', 'SG_ CTS : 7|32@0- (1,0) [-40.00|260.00] "\u00b0F" Vector__XXX', 'SIG_VALTYPE_ 2650820608 RPM : 1;', 'SIG_VALTYPE_ 2651312128 CTS : 1;'].join('\n'));
assert.ok(D.looksHolley(hol)); assert.strictEqual(hol.signals.length, 3); ok('Holley style file recognised');
const hr = D.toEntry(hol.signals.find((x) => x.name === 'RPM'), 'rpm', { mask: D.HOLLEY_MASK });
assert.deepStrictEqual([hr.id, hr.mask, hr.float, hr.ext], ['0x1E005000', '0x1FFFF800', true, true]); ok('Holley rpm row: 29-bit ID with mask, float');
const hc = D.toEntry(hol.signals.find((x) => x.name === 'CTS'), 'coolant', { mask: D.HOLLEY_MASK }); assert.ok(Math.abs(hc.factor - 1 / 1.8) < 1e-6 && Math.abs(hc.offset + 32 / 1.8) < 1e-6); ok('Holley coolant in deg F converted to deg C');
console.log('\nall ' + n + ' dbc checks passed');
