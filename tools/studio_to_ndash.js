// Converts a StreetModStudio layout (streetmodstudio-layout.json) into an nDASH layout.
// Used by the Studio's "Export for dash" button (copied inline) and by tools/bake_studio_layout.js.
// Returns {layout, warnings, fonts, pictures}: the fonts (computer fonts the faces use, one entry per size) and the pictures
// that must be uploaded to the dash. opts.custom (font name -> {slug, em}), opts.resolved (layout font name -> metrics read
// from the converted file) and opts.pictures (item id -> {file}) are supplied by the desktop app; without them only Barlow is used.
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
    odo:  {s: 'odo_total',  title: 'ODOMETER',  unit: 'mi'},
    trip: {s: 'odo_trip',   title: 'TRIP',      unit: 'mi'},
    fuel: {s: 'fuel_level', title: 'FUEL',      unit: '%'},
  };
  const PALS = {classic: ['#2fd45f', '#ffc400', '#ff3b30', '#3f7dff'], grabber: ['#1e90ff', '#ffffff', '#ff3b30', '#1e90ff'], ice: ['#22e0ff', '#3f7dff', '#b14cff', '#ffffff'], heat: ['#ffe600', '#ff8a00', '#ff2020', '#ffffff'], neon: ['#b6ff1a', '#ff3fa4', '#9b3dff', '#22e0ff'], red: ['#ff3b30', '#ff3b30', '#ff3b30', '#ffffff'], white: ['#ffffff', '#ffb000', '#ff3b30', '#ff3b30']};
  const LOOKS = {dots: 1, squares: 1, pills: 1, rising: 1, slants: 1, center: 1};
  const SKIP = {left: 1, right: 1, high: 1};   // indicator lamps: no nDASH widget yet
  const f2c = (f) => Math.round(((f - 32) / 1.8) * 100) / 100;
  const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : d);
  // Barlow Condensed (the Studio's face), baked into the firmware: barlowd_N = digits, barlow_N = Latin text.
  // Metrics: lh line height, base baseline distance from the line bottom, adv digit advance, dh/dtop digit box.
  const BM = {"barlow_14":{"lh":14,"base":3,"adv":6,"dh":9,"dtop":9},"barlow_16":{"lh":16,"base":3,"adv":7,"dh":11,"dtop":11},"barlow_18":{"lh":18,"base":3,"adv":8,"dh":12,"dtop":12},"barlow_20":{"lh":21,"base":4,"adv":9,"dh":15,"dtop":15},"barlow_24":{"lh":26,"base":5,"adv":11,"dh":18,"dtop":18},"barlow_28":{"lh":29,"base":5,"adv":13,"dh":20,"dtop":20},"barlow_34":{"lh":37,"base":8,"adv":15,"dh":24,"dtop":24},"barlowd_104":{"lh":75,"base":1,"adv":47,"dh":75,"dtop":74},"barlowd_118":{"lh":86,"base":1,"adv":53,"dh":86,"dtop":85},"barlowd_134":{"lh":97,"base":1,"adv":61,"dh":97,"dtop":96},"barlowd_150":{"lh":109,"base":2,"adv":68,"dh":108,"dtop":106},"barlowd_170":{"lh":124,"base":2,"adv":77,"dh":123,"dtop":121},"barlowd_30":{"lh":21,"base":0,"adv":14,"dh":21,"dtop":21},"barlowd_36":{"lh":25,"base":0,"adv":16,"dh":25,"dtop":25},"barlowd_42":{"lh":30,"base":0,"adv":19,"dh":30,"dtop":30},"barlowd_48":{"lh":34,"base":0,"adv":22,"dh":34,"dtop":34},"barlowd_56":{"lh":39,"base":0,"adv":25,"dh":39,"dtop":39},"barlowd_64":{"lh":48,"base":1,"adv":29,"dh":48,"dtop":47},"barlowd_72":{"lh":53,"base":1,"adv":33,"dh":53,"dtop":52},"barlowd_82":{"lh":60,"base":1,"adv":37,"dh":60,"dtop":59},"barlowd_92":{"lh":66,"base":1,"adv":42,"dh":66,"dtop":65}};
  const SIZES = (pre) => Object.keys(BM).filter((k) => k.startsWith(pre)).map((k) => +k.slice(pre.length)).sort((a, b) => a - b);
  const DSZ = SIZES('barlowd_'), TSZ = SIZES('barlow_');
  const pick = (arr, px) => { let r = arr[0]; for (const v of arr) if (v <= px + 0.5) r = v; return r; };
  const dig = (px) => 'barlowd_' + pick(DSZ, px);
  const txf = (px) => 'barlow_' + pick(TSZ, px);

  function valueFont(w, h, chars) {
    const want = Math.min(h * 0.72, w / Math.max(2.4, chars * 0.54));
    let best = DSZ[0];
    for (const v of DSZ) if (v <= want + 0.5 && chars * BM['barlowd_' + v].adv <= w - 12) best = v;
    return 'barlowd_' + best;
  }
  // value_dy that puts the digits' centre at yc (px from the tile's top edge); the tile has a 1 px border
  function valueDy(font, yc) {
    const m = typeof font === 'string' ? BM[font] : font;
    const baseline = yc + m.dtop - m.dh / 2;
    return Math.max(-100, Math.min(100, Math.round(baseline - (m.lh - m.base) - 1)));
  }
  // title_dy from the bottom-left default so the caption's baseline sits at y (tile border 1 px, bottom gap 4 px)
  function titleDy(font, h, baseline) {
    const m = typeof font === 'string' ? BM[font] : font;
    return Math.round((baseline - (m.lh - m.base) - 1) - (h - 2 - 4 - m.lh));
  }

  function convert(doc, opts) {
    const cust = (opts && opts.custom) || {}, resolved = (opts && opts.resolved) || {}, pics = (opts && opts.pictures) || {};
    const needFonts = new Map(), usedPics = [];
    // A font of this computer for item i: kind 'digits' (numbers) or 'text'; px is the size the Barlow choice would use.
    // Returns {name, m} (layout font name, line metrics) or null when the item uses the default face.
    function cfont(i, kind, px) {
      const c = i.font && cust[i.font];
      if (!c) return null;
      const size = Math.max(10, Math.min(kind === 'digits' ? 170 : 90, Math.round(px)));
      const name = 'sm_' + c.slug + '_' + size + (kind === 'digits' ? 'd' : '');
      needFonts.set(name, {name, fontName: i.font, size, kind});
      const e = c.em;
      const m = resolved[name] || {lh: Math.round((e.asc - e.desc) * size), base: Math.round(-e.desc * size), adv: Math.round(e.adv * size),
        dh: Math.max(1, Math.round((e.digitTop - e.digitBottom) * size)), dtop: Math.max(1, Math.round(e.digitTop * size))};
      return {name, m};
    }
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
          if (/streetmod/i.test(String(i.label || '').replace(/\s/g, ''))) { w.push({type: 'text', x, y, w: W, h: H, text: 'img:smp_logo', font: '20', color: '#ffffff'}); continue; }  // the built-in logo picture
          const lab = String(i.label || '').slice(0, 40), px = Math.min(H * 0.85, W / Math.max(3, lab.length) * 2);
          const cf = cfont(i, 'text', px), tf = cf ? cf.name : txf(px), m = cf ? cf.m : BM[tf];
          w.push({type: 'text', x, y: Math.round(y + H * 0.78 - (m.lh - m.base)), w: W, h: H, text: lab, font: tf, color: hex(i.color, '#ffffff')});
          continue;
        }
        if (i.type === 'picture') {
          const p = pics[i.id];
          if (!p || !p.file) { warn.push(`${name}: a picture was left out (pictures go to the dash with Send to dash)`); continue; }
          usedPics.push({id: i.id, file: p.file, w: W, h: H});
          w.push({type: 'text', x, y, w: W, h: H, text: 'img:' + p.file, font: '20', color: '#ffffff'});
          continue;
        }
        if (!c) continue;
        const common = {signal: c.s, zone_color: true};
        if (i.dec !== undefined && +i.dec !== decOf[c.s]) common.decimals = +i.dec;
        if (i.type === 'number') {
          const chars = Math.max(2, Math.round(+i.max) >= 100 ? 3 : 2) + (+i.dec ? 2 : 0) + (c.s === 'rpm' ? 1 : 0);
          const dEm = i.font && cust[i.font] ? cust[i.font].em : null;
          const cv = dEm ? cfont(i, 'digits', Math.min(H * 0.50 / Math.max(0.3, dEm.digitTop - dEm.digitBottom), (W - 12) / (chars * Math.max(0.3, dEm.adv)))) : null;
          const vf = cv ? cv.name : valueFont(W, H, chars), cp = Math.min(24, H * 0.19), ct = cfont(i, 'text', cp), tfont = ct ? ct.name : txf(cp);
          const t = Object.assign({type: 'tile'}, base, common, {
            font: vf, color: hex(i.color, '#ffffff'), bg_color: hex(i.fill, '#0d1014'), border_w: 1, border_color: '#272d36', radius: 8, pad: 0, align: 'center',
            accent: 'none', title_font: tfont, title_color: '#8d99a8', show_unit: false, zone_bg: true});
          const lab = String(i.label || '').toUpperCase(), un = c.unit && c.unit !== 'rpm' ? '  ' + c.unit : '';
          if (lab.trim() || un.trim()) { t.text = (lab + un).trim().slice(0, 24); t.title_dx = 11; t.title_dy = titleDy(ct ? ct.m : tfont, H, Math.min(28, H * 0.22) + 2); } else t.show_title = false;
          t.value_dy = valueDy(cv ? cv.m : vf, H * 0.58);
          w.push(t);
        } else if (i.type === 'bar' || i.type === 'vbar') {
          w.push(Object.assign({type: 'bar'}, base, common, {vertical: i.type === 'vbar', color: hex(i.color, '#35d07f'), bg_color: hex(i.fill, '#0d1014'), border_w: 2, border_color: '#272d36', radius: 6}));
        } else if (i.type === 'arc') {
          const d = Math.min(W, H), big = d >= 200;
          w.push(Object.assign({type: 'dial'}, {x: x + Math.round((W - d) / 2), y: y + Math.round((H - d) / 2), w: d}, common, {
            ticks: c.s === 'rpm' ? 14 : 11, major_every: c.s === 'rpm' ? 2 : 2, label_div: c.s === 'rpm' ? 1000 : 1, bezel_color: '#2b323b', tick_color: '#ffffff', label_color: '#ffffff', label_font: big ? 'barlowd_36' : 'barlowd_30',
            bg_color: hex(i.fill, '#0d1014'), center_value: true, cv_font: dig(d * 0.42 * 0.5 * 1.0 + (big ? 8 : 0)), cv_color: hex(i.color, '#ffffff'), center_text: String(i.label || '').slice(0, 15), ct_font: txf(d * 0.105), ct_color: '#8d99a8', zone_w: 14}));
          if (i.font && cust[i.font]) {
            const a = w[w.length - 1], e = cust[i.font].em, want = d * 0.42 * 0.5 + (big ? 8 : 0);
            a.cv_font = cfont(i, 'digits', want * 0.7 / Math.max(0.3, e.digitTop - e.digitBottom)).name;
            a.ct_font = cfont(i, 'text', d * 0.105).name;
          }
        } else if (i.type === 'analog') {
          // an analog dial with the user's own face, marks, needle and rim colors. Same scale rule as the Studio (analogScale).
          const d = Math.min(W, H), span = (+i.max - +i.min) || 1, rpmLike = c.s === 'rpm' && span >= 2000;
          let ticks, every, div = 1;
          if (rpmLike) { const m = span > 10000 ? 1000 : 500; ticks = Math.min(60, Math.round(span / m) + 1); every = m === 500 ? 2 : 1; div = 1000; }
          else { const nice = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000]; const maj = nice.find((q) => span / q <= 9) || 1000, mi = maj >= 2 ? maj / 2 : maj; ticks = Math.min(80, Math.round(span / mi) + 1); every = mi === maj ? 1 : 2; }
          const tk = hex(i.tick, '#1c1f24'), big = d >= 260;
          w.push(Object.assign({type: 'dial'}, {x: x + Math.round((W - d) / 2), y: y + Math.round((H - d) / 2), w: d}, common, {
            angle: Math.max(10, Math.min(360, Math.round(+i.sw || 270))), rotation: Math.max(-360, Math.min(360, Math.round(i.a0 === undefined ? 135 : +i.a0))), ticks, major_every: every, label_div: div, bezel_color: hex(i.bezel, '#3a3f47'), bezel_w: Math.max(4, Math.round(d * 0.035)),
            tick_color: tk, minor_color: tk, label_color: tk, label_font: big ? 'barlowd_36' : 'barlowd_30', bg_color: hex(i.fill, '#efece3'),
            needle_color: hex(i.color, '#e8590c'), needle_width: Math.min(30, Math.max(3, Math.round(d * 0.018))), show_hub: true, hub_d: Math.max(10, Math.round(d * 0.07)),
            show_labels: i.scale !== false, major_len: i.scale === false ? 0 : undefined, minor_len: i.scale === false ? 0 : undefined,
            center_value: false, center_text: i.scale === false ? '' : String(i.label || '').slice(0, 15), ct_font: txf(d * 0.07), ct_color: tk, ct_dy: Math.round(d * 0.18), zone_w: Math.max(4, Math.round(d * 0.03))}));
          if (i.face) {
            const p = pics[i.id];
            if (!p || !p.file) warn.push(`${name}: a gauge face picture was left out (pictures go to the dash with Send to dash)`);
            else { usedPics.push({id: i.id, file: p.file, w: d, h: d}); w[w.length - 1].bg_image = p.file; }
          }
        } else if (i.type === 'sweep') {
          const st = i.style || 'curve', mark = c.s === 'rpm', rtl = i.dir === 'rtl';
          const span = (+i.max - +i.min) || 1, bg = hex(sc.bg, '#000000');
          const lsz = st === 'hockey' ? Math.min(H * 0.16, W * 0.045) : st === 'ring' ? Math.min(W, H) * 0.485 * 0.15 : st === 'curve' || st === 'arch' ? H * 0.14 : Math.min(H * 0.19, W * 0.05);
          const mf = dig(lsz * 1.25);
          let glow = hex(i.color, '#ffffff');
          if (glow === '#ffffff' && st === 'ring') glow = '#2b8cff';
          const sw = Object.assign({type: 'sweep'}, base, common, {style: st, fill: i.fm || 'solid', color: glow, bg_color: bg,
            mark_step: span > 2000 ? 1000 : span / 5, mark_div: span > 2000 ? 1000 : 1, mark_font: mf, mark_color: '#ffffff', zone_color: false});
          if (rtl) sw.dir = 'rtl';
          if (i.ch_ !== null && i.ch_ !== undefined) sw.red_from = i.ch_;
          if (sw.fill === 'grad') for (let k = 1; k <= 6; k++) sw['g' + k] = hex(i['g' + k], '#ffffff');
          if (st === 'ring') { const m = Math.min(W, H); sw.cv_font = dig(m * 0.22); sw.cv_color = '#ffffff'; }
          if (!mark) sw.mark_step = 0;
          w.push(sw);
        } else if (i.type === 'shift') {
          const n = Math.max(4, Math.min(24, Math.round(+i.count || 12))), pl = i.pal === 'custom' ? [i.p1, i.p2, i.p3, i.p4].map((c, k) => hex(c, PALS.classic[k])) : (PALS[i.pal] || PALS.classic);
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
    if (needFonts.size > 16) warn.push(`${needFonts.size} font sizes from this computer are used, the dash loads up to 16`);
    const layout = {version: 1, signals, screens};
    const gr = doc.gear;
    if (gr && Array.isArray(gr.ratios) && +gr.axle > 0 && +gr.tire > 0) layout.gear = {ratios: gr.ratios.map(Number).filter((x) => x > 0.1).slice(0, 8), axle: +gr.axle, tire: +gr.tire};
    // the odometer is set only when the user typed a mileage (rev counts the times)
    if (doc.odo && +doc.odo.rev > 0 && +doc.odo.miles >= 0) layout.odo = {miles: +doc.odo.miles, rev: Math.floor(+doc.odo.rev)};
    const size = JSON.stringify(layout).length;
    if (size > 24576) warn.push(`layout is ${size} bytes, the dash stores up to 24576`);
    return {layout, warnings: warn, size, fonts: [...needFonts.values()], pictures: usedPics};
  }
  if (typeof module !== 'undefined') module.exports = {convert};
  else root.toNdash = convert;
})(typeof window !== 'undefined' ? window : this);
