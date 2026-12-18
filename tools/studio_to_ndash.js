// Converts a Mustang Dash Studio layout (mustang-dash-layout.json) into an nDASH layout.
// Used by the Studio's "Export for dash" button (copied inline) and by tools/bake_studio_layout.js.
// Returns {layout, warnings}. Temperatures and pressures follow nDASH: the signals stay deg C / kPa and the
// dash shows deg F because the firmware default is display.temp = "f".
(function (root) {
  const CHAN = {
    rpm:  {s: 'rpm',        title: 'RPM',       unit: 'rpm'},
    clt:  {s: 'coolant',    title: 'COOLANT',   unit: '°F', temp: 1},
    tps:  {s: 'tps',        title: 'THROTTLE',  unit: '%'},
    map:  {s: 'map',        title: 'MAP',       unit: 'kPa', pressure: 'abs'},
    iat:  {s: 'iat',        title: 'INTAKE',    unit: '°F', temp: 1},
    adv:  {s: 'adv',        title: 'TIMING',    unit: 'deg'},
    pw:   {s: 'pw',         title: 'INJ PW',    unit: 'ms'},
    afr:  {s: 'afr',        title: 'AFR',       unit: ''},
    afrt: {s: 'afr_target', title: 'AFR TARGET', unit: ''},
    ego:  {s: 'ego',        title: 'EGO CORR',  unit: '%'},
    batt: {s: 'vbat',       title: 'BATTERY',   unit: 'V'},
    knock:{s: 'knock',      title: 'KNOCK',     unit: 'deg'},
    speed:{s: 'speed',      title: 'SPEED',     unit: 'mph'},
    gear: {s: 'gear',       title: 'GEAR',      unit: ''},
    fuel: {s: 'fuel_level', title: 'FUEL',      unit: '%'},
  };
  const PALS = {classic: ['#2fd45f', '#ffc400', '#ff3b30', '#3f7dff'], grabber: ['#1e90ff', '#ffffff', '#ff3b30', '#1e90ff'], ice: ['#22e0ff', '#3f7dff', '#b14cff', '#ffffff'], heat: ['#ffe600', '#ff8a00', '#ff2020', '#ffffff'], neon: ['#b6ff1a', '#ff3fa4', '#9b3dff', '#22e0ff'], red: ['#ff3b30', '#ff3b30', '#ff3b30', '#ffffff'], white: ['#ffffff', '#ffb000', '#ff3b30', '#ff3b30']};
  const LOOKS = {dots: 1, squares: 1, pills: 1, rising: 1, slants: 1, center: 1};
  const SKIP = {left: 1, right: 1, high: 1};   // indicator lamps: no nDASH widget yet
  const f2c = (f) => Math.round(((f - 32) / 1.8) * 100) / 100;
  const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : d);
  const VALUE_FONTS = [['blackops_96', 96, 0.82], ['russo_64', 64, 0.72], ['russo_40', 40, 0.72], ['russo_28', 28, 0.72], ['26', 26, 0.7], ['20', 20, 0.7]];

  function valueFont(w, h, chars) {
    for (const [n, px, k] of VALUE_FONTS) if (px <= h * (h < 60 ? 0.5 : 0.66) && chars * px * k <= w - 16) return n;
    return '20';
  }
  function textFont(w, h, len) {
    for (const px of [48, 36, 26, 20, 14]) if (px <= h * 0.9 && len * px * 0.74 <= w) return String(px);
    return '14';
  }

  function convert(doc) {
    const warn = [], sig = {}, used = [];
    const ch = (k) => CHAN[k];
    // pass 1: signal ranges and alarms
    for (const sc of doc.screens) for (const i of sc.items) {
      if (!ch(i.ch)) continue;
      const c = ch(i.ch), g = sig[i.ch] || (sig[i.ch] = {lo: Infinity, hi: -Infinity, dec: i.dec, a: null});
      if (i.type !== 'text' && i.type !== 'shift') {
        g.lo = Math.min(g.lo, +i.min); g.hi = Math.max(g.hi, +i.max);
        const has = [i.wh, i.ch_, i.wl, i.cl].some((v) => v !== null && v !== undefined);
        if (has && i.gate) { if (!g.warnedGate) warn.push(`${c.title}: the "only alarm when" condition is not supported on the dash yet, so its alarm colors were left out`); g.warnedGate = 1; }
        else if (has && !g.a) g.a = {wh: i.wh, ch: i.ch_, wl: i.wl, cl: i.cl};
      }
      if (i.type === 'shift' || i.ch === 'rpm') g.rpmUsed = 1;
    }
    if (sig.rpm) { sig.rpm.lo = Math.min(sig.rpm.lo === Infinity ? 0 : sig.rpm.lo, 0); }
    const signals = [];
    for (const k of Object.keys(sig)) {
      const c = ch(k), g = sig[k];
      if (g.lo === Infinity) { g.lo = 0; g.hi = 100; }
      const conv = c.temp ? f2c : (x) => x;
      const lo = conv(g.lo), hi = conv(g.hi), zones = [];
      const A = g.a || {}, z = (a, b, color, fill) => { a = conv(a); b = conv(b); if (b > a && zones.length < 4) zones.push(fill ? {from: a, to: b, color} : {from: a, to: b, color, fill: false}); };
      const AMB = '#ffb000', RED = '#ff2a2a', n = (v) => v !== null && v !== undefined;
      if (n(A.cl)) z(g.lo, A.cl, RED, true);
      if (n(A.wl)) z(n(A.cl) ? A.cl : g.lo, A.wl, AMB, false);
      if (n(A.wh)) z(A.wh, n(A.ch) ? A.ch : g.hi, AMB, false);
      if (n(A.ch)) z(A.ch, Math.max(g.hi, A.ch + (g.hi - g.lo) * 0.05), RED, true);
      const def = {name: c.s, title: c.title, unit: c.unit, min: lo, max: Math.max(hi, zones.length ? Math.max(...zones.map((q) => q.to)) : hi), decimals: Math.max(0, Math.min(3, +g.dec || 0))};
      if (c.temp) def.temp = true;
      if (c.pressure) def.pressure = c.pressure;
      if (zones.length) def.zones = zones;
      signals.push(def);
    }
    const decOf = {}; signals.forEach((s) => (decOf[s.name] = s.decimals));
    if (signals.length > 16) warn.push(`${signals.length} signals used, the dash allows 16`);

    const screens = [];
    doc.screens.forEach((sc, si) => {
      const w = [], name = sc.name || ('Screen ' + (si + 1));
      for (const i of sc.items) {
        if (SKIP[i.ch]) { warn.push(`${name}: indicator light "${i.label}" skipped (turn signals and high beam come later)`); continue; }
        const c = ch(i.ch), x = Math.round(i.x), y = Math.round(i.y), W = Math.round(i.w), H = Math.round(i.h);
        const base = {x, y, w: W, h: H};
        if (i.type === 'text') {
          w.push({type: 'text', x, y: y + Math.max(0, Math.round((H - 26) / 2)), text: String(i.label || '').slice(0, 40), font: textFont(W, H, String(i.label || '').length), color: hex(i.color, '#ffffff')});
          continue;
        }
        if (!c) continue;
        const common = {signal: c.s, zone_color: true};
        if (i.dec !== undefined && +i.dec !== decOf[c.s]) common.decimals = +i.dec;
        if (i.type === 'number') {
          const chars = Math.max(2, Math.round(+i.max) >= 100 ? 3 : 2) + (+i.dec ? 2 : 0) + (c.s === 'rpm' ? 1 : 0);
          const t = Object.assign({type: 'tile'}, base, common, {
            font: valueFont(W, H, chars), color: hex(i.color, '#ffffff'), bg_color: hex(i.fill, '#0d1014'), border_w: 1, border_color: '#272d36', radius: 8,
            accent: 'none', title_font: H >= 100 ? '20' : '14', unit_font: H >= 100 ? '20' : '14', title_color: '#8d99a8', unit_color: '#8d99a8', zone_bg: true});
          const lab = String(i.label || '').trim();
          if (lab) t.text = lab.slice(0, 24); else t.show_title = false;
          if (c.s === 'gear' || H < 60) t.show_unit = false;
          const px = {blackops_96: 96, russo_64: 64, russo_40: 40, russo_28: 28, '26': 26, '20': 20}[t.font];
          t.value_dy = Math.max(0, Math.min(100, Math.round((H - px * 1.2) / 2 - 18)));
          w.push(t);
        } else if (i.type === 'bar' || i.type === 'vbar') {
          w.push(Object.assign({type: 'bar'}, base, common, {vertical: i.type === 'vbar', color: hex(i.color, '#35d07f'), bg_color: hex(i.fill, '#0d1014'), border_w: 2, border_color: '#272d36', radius: 6}));
        } else if (i.type === 'arc') {
          const d = Math.min(W, H), big = d >= 200;
          w.push(Object.assign({type: 'dial'}, {x: x + Math.round((W - d) / 2), y: y + Math.round((H - d) / 2), w: d}, common, {
            ticks: c.s === 'rpm' ? 14 : 11, major_every: c.s === 'rpm' ? 2 : 2, label_div: c.s === 'rpm' ? 1000 : 1, bezel_color: '#2b323b', tick_color: '#ffffff', label_color: '#ffffff', label_font: big ? '20' : '14',
            bg_color: hex(i.fill, '#0d1014'), center_value: true, cv_font: big ? 'russo_40' : '20', cv_color: hex(i.color, '#ffffff'), center_text: String(i.label || '').slice(0, 15), ct_font: big ? '20' : '14', ct_color: '#8d99a8', zone_w: 14}));
        } else if (i.type === 'sweep') {
          const st = i.style || 'curve', mark = c.s === 'rpm', rtl = i.dir === 'rtl';
          const span = (+i.max - +i.min) || 1, bg = hex(sc.bg, '#000000');
          const lsz = st === 'hockey' ? Math.min(H * 0.16, W * 0.045) : st === 'ring' ? Math.min(W, H) * 0.485 * 0.15 : st === 'curve' || st === 'arch' ? H * 0.14 : Math.min(H * 0.19, W * 0.05);
          const mf = ['48', '36', '26', '20', '14'].find((q) => +q <= lsz * 1.15) || '14';
          let glow = hex(i.color, '#ffffff');
          if (glow === '#ffffff' && st === 'ring') glow = '#2b8cff';
          const sw = Object.assign({type: 'sweep'}, base, common, {style: st, fill: i.fm || 'solid', color: glow, bg_color: bg,
            mark_step: span > 2000 ? 1000 : span / 5, mark_div: span > 2000 ? 1000 : 1, mark_font: mf, mark_color: '#ffffff', zone_color: false});
          if (rtl) sw.dir = 'rtl';
          if (i.ch_ !== null && i.ch_ !== undefined) sw.red_from = i.ch_;
          if (sw.fill === 'grad') for (let k = 1; k <= 6; k++) sw['g' + k] = hex(i['g' + k], '#ffffff');
          if (st === 'ring') { const m = Math.min(W, H); sw.cv_font = m >= 300 ? 'russo_64' : m >= 200 ? 'russo_40' : 'russo_28'; sw.cv_color = '#ffffff'; }
          if (!mark) sw.mark_step = 0;
          w.push(sw);
        } else if (i.type === 'shift') {
          const n = Math.max(4, Math.min(24, Math.round(+i.count || 12))), pl = PALS[i.pal] || PALS.classic;
          w.push(Object.assign({type: 'lights'}, base, common, {look: LOOKS[i.look] ? i.look : 'dots', count: n, start: +i.start, shift: +i.shift, p1: pl[0], p2: pl[1], p3: pl[2], p4: pl[3]}));
        }
      }
      const live = w.filter((q) => q.type !== 'text').length, dials = w.filter((q) => q.type === 'dial').length;
      if (live > 16) warn.push(`${name}: ${live} widgets, the dash allows 16 per screen`);
      if (dials > 2) warn.push(`${name}: ${dials} round gauges, the dash allows 2 per screen`);
      if (w.length > 24) warn.push(`${name}: ${w.length} items, the dash allows 24 per screen`);
      screens.push({bg_color: hex(sc.bg, '#000000'), widgets: w});
    });
    if (screens.length > 8) warn.push(`${screens.length} screens, the dash allows 8`);
    const layout = {version: 1, signals, screens};
    const gr = doc.gear;
    if (gr && Array.isArray(gr.ratios) && +gr.axle > 0 && +gr.tire > 0) layout.gear = {ratios: gr.ratios.map(Number).filter((x) => x > 0.1).slice(0, 8), axle: +gr.axle, tire: +gr.tire};
    const size = JSON.stringify(layout).length;
    if (size > 24576) warn.push(`layout is ${size} bytes, the dash stores up to 24576`);
    return {layout, warnings: warn, size};
  }
  if (typeof module !== 'undefined') module.exports = {convert};
  else root.toNdash = convert;
})(typeof window !== 'undefined' ? window : this);
