// DBC import for the CAN page. Reads the text of a .dbc file and returns the signals that the dash's
// CAN table can hold (same bit numbering as a DBC, see common/config/can_map.h), plus the ones it
// cannot, with the reason. Also suggests which dash signal each one is and converts units.
// Works in the browser (window.NDDbc) and in Node (module.exports) so it can be tested.
(function (root) {
  'use strict';

  const SIG_RE = /^\s*SG_\s+(\S+)\s*(M|m\d+M?)?\s*:\s*(\d+)\|(\d+)@([01])([+-])\s*\(\s*([^,\s]+)\s*,\s*([^)\s]+)\s*\)\s*\[\s*([^|\]]*)\|([^\]]*)\]\s*"([^"]*)"/;
  const MSG_RE = /^\s*BO_\s+(\d+)\s+(\S+?)\s*:\s*(\d+)/;
  const VALTYPE_RE = /^\s*SIG_VALTYPE_\s+(\d+)\s+(\S+)\s*:\s*([12])\s*;/;
  const BAUD_RE = /^\s*BA_\s+"(Baudrate|BusSpeed|CANBusSpeed)"\s+(\d+)\s*;/i;

  function nextBit(pos, motorola) {
    if (!motorola) return pos + 1;
    return pos % 8 === 0 ? pos + 15 : pos - 1;
  }
  function fits(start, len, motorola) {
    let pos = start;
    for (let i = 0; i < len; i++) {
      if (pos < 0 || pos > 63) return false;
      pos = nextBit(pos, motorola);
    }
    return true;
  }

  // Which dash signal does a DBC signal look like? Returns a dash signal name or ''.
  const GUESS = [
    ['rpm', /^(engine_?)?(rpm|speed_?rpm|eng_?spd|engine_?speed)$|^rpm|engine.?speed/i, null],
    ['coolant', /coolant|^clt|^cts|^ect|water.?temp|engine.?temp|eng_?t$/i, null],
    ['iat', /^iat|intake.?(air)?.?temp|air.?temp|^mat$/i, null],
    ['tps', /^tps|throttle|^tp$|pedal/i, null],
    ['map', /^map|manifold|boost/i, null],
    ['afr', /^afr|air.?fuel|lambda|^o2|wideband/i, null],
    ['adv', /^adv|timing|ignition.?(angle|adv)|spark/i, null],
    ['vbat', /^vbat|batt|^vb$|supply.?v|^volt/i, null],
    ['speed', /^speed|^vss|veh.?speed|veh_?spd|wheel.?speed|road.?speed/i, null],
    ['oil_pressure', /oil.?press/i, null],
    ['fuel_pressure', /fuel.?press/i, null],
    ['gear', /gear/i, null],
    ['fuel_level', /fuel.?level|^fuel$|tank/i, null],
  ];
  function guessDash(name) {
    for (const [dash, re] of GUESS) if (re.test(name)) return dash;
    return '';
  }

  // The dash keeps temperatures in deg C, speed in mph, MAP in kPa, battery in V, AFR as air:fuel ratio
  // (see common/config/can_map_default.h). If the DBC unit says otherwise, factor and offset are converted.
  // Returns {factor, offset, note}.
  function normalise(dash, unit, factor, offset) {
    const u = String(unit || '').trim().toLowerCase().replace(/\u00b0/g, 'deg').replace(/\s+/g, '');
    const lin = (k, c, note) => ({ factor: factor * k, offset: offset * k + c, note });
    if (dash === 'coolant' || dash === 'iat') {
      if (/(degf|^f$|fahrenheit)/.test(u)) return lin(1 / 1.8, -32 / 1.8, 'deg F converted to deg C');
      if (/^(k|kelvin)$/.test(u)) return lin(1, -273.15, 'Kelvin converted to deg C');
    }
    if (dash === 'speed') {
      if (/km\/?h|kph|kmh/.test(u)) return lin(0.621371, 0, 'km/h converted to mph');
      if (/^m\/s$|^mps$/.test(u)) return lin(2.236936, 0, 'm/s converted to mph');
    }
    if (dash === 'map') {
      if (/psi/.test(u)) return lin(6.894757, 0, 'psi converted to kPa');
      if (/^bar$/.test(u)) return lin(100, 0, 'bar converted to kPa');
      if (/^mbar$|^hpa$/.test(u)) return lin(0.1, 0, 'mbar converted to kPa');
    }
    if (dash === 'vbat' && /^mv$/.test(u)) return lin(0.001, 0, 'mV converted to V');
    return { factor, offset, note: '' };
  }

  function sanitiseName(s) {
    return String(s).replace(/[^A-Za-z0-9_]/g, '').slice(0, 15);
  }

  // text -> {bitrate, signals:[...], skipped:[{name, message, why}], messages:n}
  function parse(text) {
    const lines = String(text).split(/\r?\n/);
    let msg = null, bitrate = 0;
    const sigs = [], skipped = [], floats = new Map();   // floats: 'id:name' -> 1 (float) or 2 (double)
    let messages = 0;
    for (const line of lines) {
      let m = BAUD_RE.exec(line);
      if (m) {
        let b = Number(m[2]);
        if (b > 0 && b < 2000) b *= 1000;                // some tools write kbit/s
        if (b >= 10000 && b <= 1000000) bitrate = b;
        continue;
      }
      m = VALTYPE_RE.exec(line);
      if (m) { floats.set(m[1] + ':' + m[2], Number(m[3])); continue; }
      m = MSG_RE.exec(line);
      if (m) {
        const raw = Number(m[1]);
        const ext = raw >= 0x80000000;
        msg = { raw, id: ext ? raw & 0x1FFFFFFF : raw, ext, name: m[2], dlc: Number(m[3]) };
        if (msg.name !== 'VECTOR__INDEPENDENT_SIG_MSG') messages++; else msg = null;
        continue;
      }
      m = SIG_RE.exec(line);
      if (m) {
        if (!msg) continue;
        const sig = {
          name: m[1], mux: m[2] || '', start: Number(m[3]), len: Number(m[4]), motorola: m[5] === '0', signed: m[6] === '-',
          factor: Number(m[7]), offset: Number(m[8]), unit: m[11], message: msg.name, id: msg.id, ext: msg.ext, rawId: msg.raw,
        };
        sigs.push({ sig, msg });
      }
    }
    const signals = [];
    for (const { sig, msg } of sigs) {
      const kind = floats.get(sig.rawId + ':' + sig.name) || 0;
      const skip = (why) => skipped.push({ name: sig.name, message: sig.message, why });
      if (msg.dlc > 8) skip('CAN FD frame (more than 8 bytes)');
      else if (sig.mux) skip('multiplexed signal (the dash table cannot select by a mux byte)');
      else if (kind === 2) skip('64-bit floating point signal');
      else if (kind === 1 && sig.len !== 32) skip('floating point signal that is not 32 bits');
      else if (!(sig.len >= 1 && sig.len <= 32)) skip('longer than 32 bits');
      else if (!fits(sig.start, sig.len, sig.motorola)) skip('does not fit in the 8 data bytes');
      else if (!Number.isFinite(sig.factor) || !Number.isFinite(sig.offset)) skip('unreadable factor or offset');
      else {
        const dash = guessDash(sig.name);
        const n = normalise(dash, sig.unit, sig.factor, sig.offset);
        signals.push({
          message: sig.message, id: sig.id, ext: sig.ext, name: sig.name, unit: sig.unit, start: sig.start, len: sig.len,
          order: sig.motorola ? 'motorola' : 'intel', signed: sig.signed, isFloat: kind === 1, factor: sig.factor, offset: sig.offset,
          dash, convFactor: n.factor, convOffset: n.offset, note: n.note,
        });
      }
    }
    return { bitrate, signals, skipped, messages };
  }

  // The unit conversion depends on the dash signal chosen, so the page asks again when the choice changes.
  function convert(sig, dash) {
    const n = normalise(dash, sig.unit, sig.factor, sig.offset);
    return { factor: n.factor, offset: n.offset, note: n.note };
  }

  // A parsed signal -> a row of the CAN table (format of can_map.h)
  // opts.mask: a number; the frame ID is compared with it applied (Holley ignores the serial number in the low 11 bits)
  function toEntry(sig, dashName, opts) {
    const c = convert(sig, dashName);
    const round = (x) => Math.round(x * 1e8) / 1e8;
    const e = {
      signal: sanitiseName(dashName), id: '0x' + sig.id.toString(16).toUpperCase(), ext: !!sig.ext, start: sig.start, len: sig.len,
      order: sig.order, signed: !!sig.signed, factor: round(c.factor), offset: round(c.offset), timeout: 2000,
    };
    if (sig.isFloat) { e.float = true; e.signed = false; }
    if (opts && opts.mask && sig.ext) e.mask = '0x' + (opts.mask >>> 0).toString(16).toUpperCase();
    return e;
  }

  // Holley IDs: command bit 28 and target 111 set, source ID in bits 13:11, ECU serial in the low 11 bits
  const HOLLEY_MASK = 0x1FFFF800;
  const looksHolley = (r) => r.signals.some((x) => x.isFloat && x.ext && (x.id & 0x1E000000) === 0x1E000000);
  const api = { HOLLEY_MASK, looksHolley, parse, toEntry, convert, guessDash, sanitiseName, fits };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NDDbc = api;
})(typeof window !== 'undefined' ? window : globalThis);
