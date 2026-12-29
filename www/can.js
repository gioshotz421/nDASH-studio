// CAN page: bus settings, the CAN table as an editable list (format: common/config/can_map.h),
// a bit map of the selected entry, and the sniffer.

const $ = (id) => document.getElementById(id);
const MAP_MAX = 24;
const BITRATES = [50000, 100000, 125000, 250000, 500000, 1000000];
const STATE_KEYS = ['can_state_active', 'can_state_warning', 'can_state_passive', 'can_state_bus_off'];
const STATE_CLASS = ['text-bg-success', 'text-bg-warning', 'text-bg-warning', 'text-bg-danger'];

let entries = [];     // the table being edited
let loaded = '';      // as on the dash
let selRow = -1;
const openRows = new Set();   // the cards that are opened
let frames = {};      // sniffer: key "id:ext" -> {bytes}
let lastCan = null;   // last /api/can reply

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------------------------------------------------------------------------
// Bits, as in can_map.c
// ---------------------------------------------------------------------------
function nextBit(pos, motorola) {
  if (!motorola) return pos + 1;
  return pos % 8 === 0 ? pos + 15 : pos - 1;
}
// The bit positions of a field in order (first = the first bit read), or null if it leaves the 8 bytes.
function fieldBits(start, len, motorola) {
  const out = [];
  let pos = start;
  for (let i = 0; i < len; i++) {
    if (pos < 0 || pos > 63) return null;
    out.push(pos);
    pos = nextBit(pos, motorola);
  }
  return out;
}
function extract(e, bytes) {
  const bits = fieldBits(e.start, e.len, e.order === 'motorola');
  if (!bits) return NaN;
  let raw = 0;
  bits.forEach((pos, i) => {
    const bit = ((bytes[pos >> 3] || 0) >> (pos & 7)) & 1;
    if (e.order === 'motorola') raw = raw * 2 + bit; else raw += bit * Math.pow(2, i);
  });
  if (e.float) {                       // IEEE 754 single precision, as the firmware reads it
    const dv = new DataView(new ArrayBuffer(4));
    dv.setUint32(0, raw >>> 0);
    const f = dv.getFloat32(0);
    return Number.isFinite(f) ? f * e.factor + e.offset : 0;
  }
  if (e.signed && raw >= Math.pow(2, e.len - 1)) raw -= Math.pow(2, e.len);
  return raw * e.factor + e.offset;
}

function parseId(s) {
  s = String(s).trim();
  if (s === '') return NaN;
  const n = /^0x/i.test(s) ? parseInt(s, 16) : (/^[0-9a-f]+$/i.test(s) && /[a-f]/i.test(s) ? parseInt(s, 16) : parseInt(s, 10));
  return Number.isFinite(n) ? n : NaN;
}

// "mask" is a hex text like 0x1FFFF800; empty = the whole ID must match
function parseMask(s) {
  s = String(s === undefined || s === null ? '' : s).trim();
  if (s === '') return 0;
  const n = /^0x/i.test(s) ? parseInt(s, 16) : (/^[0-9a-f]+$/i.test(s) && /[a-f]/i.test(s) ? parseInt(s, 16) : parseInt(s, 10));
  return Number.isFinite(n) && n > 0 ? n : NaN;
}
// Does the frame (id, ext) belong to the row? Same rule as the firmware.
function rowMatches(e, id, ext) {
  if (!!e.ext !== !!ext) return false;
  const rid = parseId(e.id), m = parseMask(e.mask);
  if (Number.isNaN(rid) || Number.isNaN(m)) return false;
  return m ? (((id & m) >>> 0) === ((rid & m) >>> 0)) : id === rid;
}
function frameFor(e) {
  const m = parseMask(e.mask);
  if (!m) return frames[`${parseId(e.id)}:${e.ext ? 1 : 0}`];
  for (const k of Object.keys(frames)) {
    const [id, ext] = k.split(':');
    if (rowMatches(e, Number(id), ext === '1')) return frames[k];
  }
  return undefined;
}

// Problems of every row: {rowIndex: [text, ...]}
function validate() {
  const bad = {};
  const names = {};
  entries.forEach((e, i) => {
    const p = [];
    if (!e.signal) p.push(t('can_e_signal'));
    else if (e.signal.length > 15) p.push(t('can_e_name_len'));
    else if (names[e.signal] !== undefined) p.push(t('can_e_dup'));
    if (e.signal && names[e.signal] === undefined) names[e.signal] = i;
    const id = parseId(e.id);
    if (Number.isNaN(id) || id < 0 || id > 0x1FFFFFFF) p.push(t('can_e_id'));
    else if (!e.ext && id > 0x7FF) p.push(t('can_e_ext'));
    const mk = parseMask(e.mask);
    if (Number.isNaN(mk) || mk > (e.ext ? 0x1FFFFFFF : 0x7FF)) p.push(t('can_e_mask'));
    if (e.float && e.len !== 32) p.push(t('can_e_float'));
    if (!(e.start >= 0 && e.start <= 63)) p.push(t('can_e_start'));
    if (!(e.len >= 1 && e.len <= 32)) p.push(t('can_e_len'));
    else if (e.start >= 0 && e.start <= 63 && !fieldBits(e.start, e.len, e.order === 'motorola')) p.push(t('can_e_fit'));
    if (!(e.timeout >= 100 && e.timeout <= 60000)) p.push(t('can_e_timeout'));
    if (p.length) bad[i] = p;
  });
  return bad;
}

function toJson() {
  return JSON.stringify({
    version: 1,
    entries: entries.map((e) => ({
      signal: e.signal, id: '0x' + parseId(e.id).toString(16).toUpperCase(), ext: !!e.ext, start: e.start, len: e.len,
      order: e.order, signed: !!e.signed, factor: e.factor, offset: e.offset, timeout: e.timeout,
      ...(e.float ? { float: true } : {}),
      ...(parseMask(e.mask) ? { mask: '0x' + parseMask(e.mask).toString(16).toUpperCase() } : {}),
    })),
  });
}

function fromJson(text) {
  const d = typeof text === 'string' ? JSON.parse(text) : text;
  return (d.entries || []).map((e) => ({
    signal: e.signal || '', id: typeof e.id === 'number' ? '0x' + e.id.toString(16).toUpperCase() : String(e.id),
    ext: !!e.ext, start: e.start || 0, len: e.len === undefined ? 8 : e.len, order: e.order || 'intel', signed: !!e.signed,
    factor: e.factor === undefined ? 1 : e.factor, offset: e.offset || 0, timeout: e.timeout === undefined ? 2000 : e.timeout,
    float: !!e.float, mask: e.mask === undefined || e.mask === 0 ? '' : (typeof e.mask === 'number' ? '0x' + e.mask.toString(16).toUpperCase() : String(e.mask)),
  }));
}

// Is the table different from what is on the dash? A row that cannot be serialised counts as different.
function isDirty() {
  try { return loaded !== toJson(); } catch (e) { return true; }
}

function updateMapState() {
  const dirty = isDirty();
  $('mapState').textContent = t(dirty ? 'ed_unsaved' : 'ed_saved');
  $('mapState').className = 'small ' + (dirty ? 'text-warning' : 'text-muted');
}

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------
function liveText(e) {
  const f = frameFor(e);
  if (!f) return '<span class="text-muted">-</span>';
  const v = extract(e, f.bytes);
  return Number.isNaN(v) ? '<span class="text-muted">-</span>' : (Math.round(v * 1000) / 1000).toString();
}

function showProblems(bad) {
  $('problems').innerHTML = Object.keys(bad).map((i) => `${t('can_row')} ${Number(i) + 1}: ${esc(bad[i].join('; '))}`).join('<br>');
}

// One entry = a card: the line with the main facts (always visible) and the fields below it
// (opened with the arrow; <details> keeps the page light when there are many signals).
function summaryOf(e) {
  const order = e.order === 'motorola' ? 'Motorola' : 'Intel';
  return `<span class="sig-name">${esc(e.signal) || '-'}</span>` +
    `<span class="sig-id">${esc(e.id)}${e.ext ? ' · 29' : ''}</span>` +
    `<span class="sig-bits">${t('can_bits_sum', { s: esc(e.start), l: esc(e.len) })} · ${order}${e.float ? ' · float' : ''}${parseMask(e.mask) ? ' · mask' : ''}</span>`;
}

function renderRows() {
  const bad = validate();
  $('mapEmpty').style.display = entries.length ? 'none' : 'block';
  $('rows').innerHTML = entries.map((e, i) => {
    const n = (k, label, extra = '') => `<label class="sig-f"><span>${label}</span><input class="form-control form-control-sm" data-r="${i}:${k}" value="${esc(e[k])}" ${extra}></label>`;
    const chk = (k, label) => `<label class="sig-f sig-chk"><input type="checkbox" class="form-check-input" data-r="${i}:${k}" ${e[k] ? 'checked' : ''}><span>${label}</span></label>`;
    return `<details class="sig ${i === selRow ? 'sel' : ''} ${bad[i] ? 'bad' : ''}" data-row="${i}" ${openRows.has(i) ? 'open' : ''} title="${bad[i] ? esc(bad[i].join('; ')) : ''}">` +
      `<summary><span class="sig-sum">${summaryOf(e)}</span><span class="sig-live live" data-live="${i}">${liveText(e)}</span>` +
      `<button class="btn btn-sm btn-outline-secondary" data-del="${i}" title="${t('can_delete')}"><i class="fas fa-trash"></i></button></summary>` +
      `<div class="sig-body">` +
      `<label class="sig-f"><span>${t('can_signal')}</span><input class="form-control form-control-sm" list="sigNames" data-r="${i}:signal" value="${esc(e.signal)}" maxlength="15"></label>` +
      n('id', t('can_id')) + chk('ext', t('can_29bit')) +
      n('start', t('can_start'), 'type="number" min="0" max="63"') + n('len', t('can_len'), 'type="number" min="1" max="32"') +
      `<label class="sig-f"><span>${t('can_order')}</span><select class="form-select form-select-sm" data-r="${i}:order">` +
      `<option value="intel" ${e.order === 'intel' ? 'selected' : ''}>Intel</option><option value="motorola" ${e.order === 'motorola' ? 'selected' : ''}>Motorola</option></select></label>` +
      chk('signed', t('can_signed')) + chk('float', t('can_float')) +
      n('mask', t('can_mask'), `placeholder="${t('can_mask_ph')}"`) +
      n('factor', t('can_factor'), 'type="number" step="any"') + n('offset', t('can_offset'), 'type="number" step="any"') +
      n('timeout', t('can_timeout'), 'type="number" min="100" max="60000" step="100"') +
      `<div class="sig-apply"><button class="btn btn-sm btn-accent" data-apply="${i}"><i class="fas fa-check me-1"></i>${t('can_apply')}</button></div>` +
      `</div></details>`;
  }).join('');
  showProblems(bad);
  renderBits();
  updateMapState();
  updateSniffer();
}

function renderBits() {
  const e = entries[selRow];
  if (!e) { $('bitsBox').innerHTML = ''; return; }
  const bits = fieldBits(e.start, e.len, e.order === 'motorola');
  const on = new Set(bits || []);
  const first = bits ? bits[0] : -1, last = bits ? bits[bits.length - 1] : -1;
  let h = '<div class="small text-muted mb-1">' + t('can_bits_of') + ' <b>' + esc(e.signal) + '</b>. ' +
    (bits ? t(e.order === 'motorola' ? 'can_bits_read_msb' : 'can_bits_read_lsb', { a: first, b: last }) : t('can_e_fit')) + '</div><div class="bits">';
  h += '<div class="hdr"></div>' + [7, 6, 5, 4, 3, 2, 1, 0].map((b) => `<div class="hdr">${b}</div>`).join('');
  for (let byte = 0; byte < 8; byte++) {
    h += `<div class="byte">B${byte}</div>`;
    for (let bit = 7; bit >= 0; bit--) {
      const pos = byte * 8 + bit;
      h += `<div class="${on.has(pos) ? 'on' : ''} ${pos === first ? 'msb' : ''}">${pos}</div>`;
    }
  }
  $('bitsBox').innerHTML = h + '</div>';
}

// Updates only the live column (so typing in a field is not interrupted).
function updateLive() {
  entries.forEach((e, i) => { const c = document.querySelector(`[data-live="${i}"]`); if (c) c.innerHTML = liveText(e); });
}

$('rows').addEventListener('input', (ev) => {
  const k = ev.target.dataset && ev.target.dataset.r;
  if (!k) return;
  const [i, key] = k.split(':');
  const e = entries[Number(i)];
  if (ev.target.type === 'checkbox') e[key] = ev.target.checked;
  else if (ev.target.type === 'number') e[key] = ev.target.value === '' ? NaN : Number(ev.target.value);
  else e[key] = ev.target.value;
  selRow = Number(i);
  const bad = validate();
  document.querySelectorAll('#rows [data-row]').forEach((card) => {
    const r = Number(card.dataset.row);
    card.classList.toggle('bad', !!bad[r]);
    card.classList.toggle('sel', r === selRow);
    card.title = bad[r] ? bad[r].join('; ') : '';
  });
  const sum = document.querySelector(`#rows [data-row="${selRow}"] .sig-sum`);
  if (sum) sum.innerHTML = summaryOf(e);
  showProblems(bad);
  renderBits(); updateMapState(); updateLive(); updateSniffer();
});
$('rows').addEventListener('click', (ev) => {
  const ap = ev.target.closest('[data-apply]');   // the apply button of the card: the whole table is saved
  if (ap) {
    ev.preventDefault();
    applyMap();
    return;
  }
  const del = ev.target.closest('[data-del]');
  if (del) {
    ev.preventDefault();                       // the button is inside <summary>: do not open or close the card
    const k = Number(del.dataset.del);
    entries.splice(k, 1);
    const kept = [...openRows].filter((x) => x !== k).map((x) => (x > k ? x - 1 : x));
    openRows.clear(); kept.forEach((x) => openRows.add(x));
    selRow = -1; renderRows();
  }
});
// A card opened or closed: remember it (a redraw keeps the state) and show its bits.
$('rows').addEventListener('toggle', (ev) => {
  const card = ev.target.closest && ev.target.closest('[data-row]');
  if (!card) return;
  const r = Number(card.dataset.row);
  if (card.open) { openRows.add(r); selRow = r; } else openRows.delete(r);
  document.querySelectorAll('#rows [data-row]').forEach((x) => x.classList.toggle('sel', Number(x.dataset.row) === selRow));
  renderBits();
}, true);
$('mapExpand').onclick = () => { entries.forEach((_, i) => openRows.add(i)); renderRows(); };
$('mapCollapse').onclick = () => { openRows.clear(); renderRows(); };

function addEntry(base) {
  if (entries.length >= MAP_MAX) { toast(t('can_max_rows', { n: MAP_MAX }), false); return; }
  entries.push(Object.assign({ signal: '', id: '0x200', ext: false, start: 0, len: 16, order: 'intel', signed: false, factor: 1, offset: 0, timeout: 2000, float: false, mask: '' }, base));
  selRow = entries.length - 1;
  openRows.add(selRow);                     // a new entry is filled in at once
  renderRows();
}
$('mapAdd').onclick = () => addEntry({});

async function loadMap() {
  const r = await api('GET', '/api/can/map');
  if (!r.ok) { toast(t('can_err_load') + ': ' + errText(r), false); return; }
  entries = fromJson(r.data);
  loaded = toJson();
  selRow = -1;
  openRows.clear();
  renderRows();
}
$('mapReload').onclick = () => {
  if (isDirty() && !confirm(t('ed_confirm_discard'))) return;
  loadMap();
};
// Applies the whole table (the header button and the button of every card).
async function applyMap() {
  const bad = validate();
  if (Object.keys(bad).length) {
    Object.keys(bad).forEach((i) => openRows.add(Number(i)));   // show what has to be fixed
    renderRows();
    toast(t('can_fix_rows'), false);
    return;
  }
  const text = toJson();
  const r = await api('POST', '/api/can/map', text);
  if (r.ok) { loaded = text; updateMapState(); toast(t('can_map_applied')); } else toast(t('can_err_apply') + ': ' + errText(r), false);
}
$('mapApply').onclick = applyMap;
$('mapReset').onclick = async () => {
  if (!confirm(t('can_preset_confirm'))) return;
  const r = await api('POST', '/api/can/map/reset');
  if (r.ok) { toast(t('can_preset_done')); loadMap(); } else toast(t('can_err_apply') + ': ' + errText(r), false);
};
window.addEventListener('beforeunload', (e) => {
  if (entries.length && isDirty()) { e.preventDefault(); e.returnValue = ''; }
});

// ---------------------------------------------------------------------------
// Bus settings and state
// ---------------------------------------------------------------------------
async function loadSettings() {
  const r = await api('GET', '/api/can');
  if (!r.ok) return;
  // A value outside the presets (set earlier by other means) stays selectable.
  const list = BITRATES.includes(r.data.bitrate) ? BITRATES : [...BITRATES, r.data.bitrate].sort((a, b) => a - b);
  fillBitrates(list);
  $('bitrate').value = r.data.bitrate;
  showCustomBitrate();
  $('mode').value = r.data.mode;
  $('heartbeat').checked = r.data.heartbeat;
  $('demo').checked = r.data.demo;
}

let prevRx = null, prevRxT = 0;
function renderState() {
  const s = lastCan;
  if (!s) return;
  const now = performance.now();
  const fps = prevRx !== null && now > prevRxT ? Math.max(0, Math.round((s.rx - prevRx) * 1000 / (now - prevRxT))) : 0;
  const key = !s.node_up ? 'can_state_down' : STATE_KEYS[s.state] || 'can_state_down';
  const badge = $('stateBadge');
  badge.textContent = t(key);
  badge.className = 'badge ms-auto ' + (!s.node_up ? 'text-bg-secondary' : STATE_CLASS[s.state] || 'text-bg-secondary');
  const rows = [
    [t('can_fps'), fps], [t('can_rx_total'), s.rx], [t('can_dropped'), s.dropped],
    [t('can_errors'), t('can_err_counters', { tx: s.tx_err, rx: s.rx_err, bus: s.bus_err })], [t('can_busoff'), s.busoff],
  ];
  $('state').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  prevRx = s.rx; prevRxT = now;
}
async function loadState() {
  const r = await api('GET', '/api/can');
  if (!r.ok) return;
  lastCan = r.data;
  renderState();
}
function fillBitrates(list) {
  $('bitrate').innerHTML = list.map((b) => `<option value="${b}">${b / 1000} kbit/s</option>`).join('') +
    `<option value="custom">${t('can_bitrate_custom')}</option>`;
}
function showCustomBitrate() {
  const on = $('bitrate').value === 'custom';
  $('bitrateCustom').hidden = !on;
  if (on && !$('bitrateCustom').value) $('bitrateCustom').value = lastCan && lastCan.bitrate ? lastCan.bitrate : 500000;
}
$('bitrate').onchange = showCustomBitrate;
$('save').onclick = async () => {
  const rate = $('bitrate').value === 'custom' ? Number($('bitrateCustom').value) : Number($('bitrate').value);
  if (!(rate >= 10000 && rate <= 1000000)) { toast(t('can_err_bitrate'), false); return; }
  const r = await api('POST', '/api/can', {
    bitrate: rate, mode: $('mode').value, heartbeat: $('heartbeat').checked, demo: $('demo').checked,
  });
  toast(r.ok ? t('can_cfg_applied') : t('can_err_apply') + ': ' + errText(r), r.ok);
};

// ---------------------------------------------------------------------------
// Sniffer
// ---------------------------------------------------------------------------
const hexId = (n, ext) => '0x' + n.toString(16).toUpperCase().padStart(ext ? 8 : 3, '0');
const prevBytes = {}, prevCount = {};
let sniffRows = [];   // last reply, for redrawing on filter / table edits
let sniffT = 0;

// Is the frame taken by a row (its ID, or its ID under the row's mask)?
function mappedIds() {
  return { has: (key) => { const [id, ext] = key.split(':'); return entries.some((e) => rowMatches(e, Number(id), ext === '1')); } };
}

function updateSniffer() {
  const q = $('filter').value.trim().replace(/^0x/i, '').toLowerCase();
  const mapped = mappedIds();
  const list = sniffRows.filter((f) => !q || f.id.toString(16).toLowerCase().includes(q));
  $('framesEmpty').style.display = sniffRows.length ? 'none' : 'block';
  $('frames').innerHTML = list.map((f) => {
    const cells = f.cells.map((c) => `<span class="${c.changed ? 'changed' : ''}">${c.b}</span>`).join(' ');
    const has = mapped.has(`${f.id}:${f.ext ? 1 : 0}`);
    return `<tr data-fid="${f.id}" data-ext="${f.ext ? 1 : 0}" style="cursor:pointer"><td>${hexId(f.id, f.ext)}</td><td>${f.dlc}</td><td>${cells}</td>` +
      `<td>${f.period === null ? '-' : f.period + ' ' + t('u_ms')}</td><td>${f.count}</td>` +
      `<td>${has ? '<i class="fas fa-check text-success"></i>' : '<i class="fas fa-plus text-muted"></i>'}</td></tr>`;
  }).join('');
}

async function loadFrames() {
  const r = await api('GET', '/api/can/frames');
  if (!r.ok) return;
  const now = performance.now(), dt = now - sniffT;
  frames = {};
  sniffRows = r.data.map((f) => {
    const bytes = f.data.match(/../g) || [];
    const key = `${f.id}:${f.ext ? 1 : 0}`;
    frames[key] = { bytes: bytes.map((b) => parseInt(b, 16)) };
    const old = prevBytes[key] || [];
    const cells = bytes.map((b, i) => ({ b, changed: old.length > 0 && old[i] !== b }));
    // the period: time between polls divided by the frames that came in between
    let period = null;
    if (prevCount[key] !== undefined && f.count > prevCount[key] && sniffT) period = Math.max(1, Math.round(dt / (f.count - prevCount[key])));
    prevBytes[key] = bytes; prevCount[key] = f.count;
    return Object.assign({}, f, { cells, period });
  });
  sniffT = now;
  updateSniffer();
  updateLive();
}
$('filter').addEventListener('input', updateSniffer);
$('frames').addEventListener('click', (ev) => {
  const tr = ev.target.closest('[data-fid]');
  if (!tr) return;
  const ext = tr.dataset.ext === '1', id = Number(tr.dataset.fid);
  if (mappedIds().has(`${id}:${ext ? 1 : 0}`)) return;        // already has a row
  addEntry({ id: hexId(id, ext), ext });
  document.querySelector(`[data-r="${selRow}:signal"]`).focus();
});


// ---------------------------------------------------------------------------
// ECU presets (www/presets/*.json): load a ready table and bit rate into the editor. Nothing is sent to the dash
// until Apply is pressed on the table (and on the Bus box for the bit rate).
// ---------------------------------------------------------------------------
async function loadPresetList() {
  try {
    const r = await fetch('/presets/index.json', { cache: 'no-store' });
    if (!r.ok) return;
    const list = await r.json();
    $('presetPick').innerHTML = `<option value="">${t('can_preset_pick')}</option>` +
      list.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('') +
      `<option value="" disabled>${t('can_preset_obd')}</option>`;
  } catch (e) { /* no presets on this build: the dropdown stays empty */ }
}
$('presetPick').onchange = async () => {
  const id = $('presetPick').value;
  if (!id) return;
  try {
    const r = await fetch('/presets/' + encodeURIComponent(id) + '.json', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const p = await r.json();
    if (entries.length && !confirm(t('can_preset_load_confirm', { name: p.name }))) { $('presetPick').value = ''; return; }
    entries = fromJson(p);
    if (p.bitrate) {
      if (![...$('bitrate').options].some((o) => o.value === String(p.bitrate))) fillBitrates([...BITRATES, p.bitrate].sort((a, b) => a - b));
      $('bitrate').value = String(p.bitrate);
      showCustomBitrate();
    }
    selRow = -1; openRows.clear(); renderRows();
    $('presetNote').textContent = p.notes || '';
    $('presetNote').hidden = !p.notes;
    toast(t('can_preset_loaded', { name: p.name, kbit: p.bitrate ? p.bitrate / 1000 : '?' }));
  } catch (e) { toast(t('can_err_load'), false); }
  $('presetPick').value = '';
};

// ---------------------------------------------------------------------------
// DBC import: read signals from a .dbc file, choose which ones and what the dash calls them, add them to the table.
// Nothing reaches the dash until Apply is pressed on the table.
// ---------------------------------------------------------------------------
let dbcResult = null, dbcFileName = '';
const dashNames = () => [...document.querySelectorAll('#sigNames option')].map((o) => o.value);

function dbcRowHtml(i, s) {
  const names = dashNames();
  const opts = '<option value="">-</option>' + names.map((n) => `<option value="${esc(n)}" ${n === s.dash ? 'selected' : ''}>${esc(n)}</option>`).join('');
  return `<div class="dbc-row" data-i="${i}"><input class="form-check-input" type="checkbox" data-dbc-on="${i}" ${s.on ? 'checked' : ''}>` +
    `<div><b>${esc(s.name)}</b><div class="meta">${esc(s.message)} · ${hexId(s.id, s.ext)}${s.ext ? ' · 29' : ''} · ${t('can_bits_sum', { s: s.start, l: s.len })} · ${s.order === 'motorola' ? 'Motorola' : 'Intel'}${s.isFloat ? ' · float' : ''}${s.unit ? ' · ' + esc(s.unit) : ''}</div></div>` +
    `<div class="pick"><select class="form-select form-select-sm" data-dbc-pick="${i}" title="${t('can_dbc_pick')}">${opts}</select></div>` +
    `<div class="pick"><input class="form-control form-control-sm" data-dbc-name="${i}" maxlength="15" value="${esc(s.target)}" list="sigNames" placeholder="${t('can_dbc_pick')}"></div>` +
    `<div class="note" data-dbc-note="${i}">${esc(s.note || '')}</div></div>`;
}

function dbcValidate() {
  const sel = dbcResult.signals.filter((s) => s.on);
  const probs = [];
  const seen = {};
  sel.forEach((s) => {
    const n = NDDbc.sanitiseName(s.target);
    s.bad = false;
    if (!n) { s.bad = true; if (!probs.includes(t('can_dbc_name'))) probs.push(t('can_dbc_name')); }
    else if (seen[n]) { s.bad = true; probs.push(t('can_dbc_dup', { n })); }
    seen[n] = true;
  });
  const replace = $('dbcReplace').checked;
  const room = MAP_MAX - (replace ? 0 : entries.filter((e) => !sel.some((s) => NDDbc.sanitiseName(s.target) === e.signal)).length);
  if (sel.length > room) probs.push(t('can_dbc_room', { max: MAP_MAX, n: sel.length }));
  document.querySelectorAll('#dbcList .dbc-row').forEach((row) => row.classList.toggle('bad', !!dbcResult.signals[Number(row.dataset.i)].bad));
  $('dbcProblems').innerHTML = [...new Set(probs)].map(esc).join('<br>');
  $('dbcDo').disabled = !sel.length || probs.length > 0;
}

function dbcRender() {
  const r = dbcResult;
  $('dbcInfo').textContent = t('can_dbc_info', { file: dbcFileName, sigs: r.signals.length, msgs: r.messages, skipped: r.skipped.length });
  $('dbcList').innerHTML = r.signals.length ? r.signals.map((s, i) => dbcRowHtml(i, s)).join('') : `<div class="p-3 text-muted">${t('can_dbc_none')}</div>`;
  $('dbcSkippedBox').hidden = !r.skipped.length;
  $('dbcSkipped').innerHTML = r.skipped.slice(0, 200).map((s) => `${esc(s.message)} / ${esc(s.name)}: ${esc(s.why)}`).join('<br>');
  $('dbcBitrateRow').hidden = !r.bitrate;
  if (r.bitrate) $('dbcBitrateLbl').textContent = t('can_dbc_bitrate', { b: r.bitrate / 1000 });
  dbcValidate();
}

function dbcOpen(text, fileName) {
  let r;
  try { r = NDDbc.parse(text); } catch (e) { toast(t('can_dbc_none'), false); return; }
  dbcFileName = fileName;
  // a signal guessed as a dash signal is selected; the rest start unselected, named after themselves
  const taken = new Set();
  r.signals.forEach((s) => {
    s.on = !!s.dash && !taken.has(s.dash);
    if (s.on) taken.add(s.dash);
    s.target = s.dash || NDDbc.sanitiseName(s.name);
    s.note = s.dash ? NDDbc.convert(s, s.dash).note : '';
  });
  dbcResult = r;
  $('dbcReplace').checked = false;
  $('dbcFilter').value = '';
  $('dbcMaskRow').hidden = !r.signals.some((x) => x.ext);
  $('dbcMask').checked = NDDbc.looksHolley(r);
  dbcRender();
  $('dbcBox').hidden = false;
}

$('dbcImport').onclick = () => { $('dbcFile').value = ''; $('dbcFile').click(); };
$('dbcFile').onchange = () => {
  const f = $('dbcFile').files[0];
  if (!f) return;
  if (f.size > 8e6) { toast(t('can_dbc_none'), false); return; }
  const rd = new FileReader();
  rd.onload = () => dbcOpen(String(rd.result), f.name);
  rd.readAsText(f);
};
$('dbcClose').onclick = $('dbcCancel').onclick = () => { $('dbcBox').hidden = true; dbcResult = null; };
$('dbcReplace').onchange = () => dbcResult && dbcValidate();
// the filter hides rows (the choices stay); big files such as a whole ECU have hundreds of signals
$('dbcFilter').addEventListener('input', () => {
  const q = $('dbcFilter').value.trim().toLowerCase();
  document.querySelectorAll('#dbcList .dbc-row').forEach((row) => {
    const s = dbcResult.signals[Number(row.dataset.i)];
    row.hidden = !!q && !(`${s.name} ${s.message} ${s.unit}`.toLowerCase().includes(q) || s.on);
  });
});
$('dbcList').addEventListener('input', (ev) => {
  const el = ev.target, d = el.dataset;
  const idx = d.dbcOn !== undefined ? d.dbcOn : d.dbcPick !== undefined ? d.dbcPick : d.dbcName;
  if (idx === undefined || !dbcResult) return;
  const s = dbcResult.signals[Number(idx)];
  const row = el.closest('.dbc-row');
  if (d.dbcOn !== undefined) s.on = el.checked;
  if (d.dbcPick !== undefined) {
    s.dash = el.value;
    if (el.value) { s.target = el.value; row.querySelector('[data-dbc-name]').value = el.value; s.on = true; row.querySelector('[data-dbc-on]').checked = true; }
  }
  if (d.dbcName !== undefined) { s.target = el.value; if (dashNames().includes(el.value)) { s.dash = el.value; row.querySelector('[data-dbc-pick]').value = el.value; } }
  // unit conversion follows the dash signal that the name stands for
  s.note = NDDbc.convert(s, dashNames().includes(s.target) ? s.target : '').note;
  row.querySelector('[data-dbc-note]').textContent = s.note;
  dbcValidate();
});
$('dbcDo').onclick = () => {
  const sel = dbcResult.signals.filter((s) => s.on);
  // units are converted only for names the dash knows; any other name keeps the file's units
  const mask = $('dbcMask').checked ? NDDbc.HOLLEY_MASK : 0;
  const rows = sel.map((s) => NDDbc.toEntry(s, s.target, { mask }));
  if ($('dbcReplace').checked) entries = [];
  const names = new Set(rows.map((e) => e.signal));
  entries = entries.filter((e) => !names.has(e.signal)).concat(rows);
  if (entries.length > MAP_MAX) { toast(t('can_max_rows', { n: MAP_MAX }), false); return; }
  if (dbcResult.bitrate && $('dbcBitrate').checked && !$('dbcBitrateRow').hidden) {
    if (!BITRATES.includes(dbcResult.bitrate)) fillBitrates([...BITRATES, dbcResult.bitrate].sort((a, b) => a - b));
    $('bitrate').value = String(dbcResult.bitrate);
    showCustomBitrate();
  }
  $('dbcBox').hidden = true;
  dbcResult = null;
  selRow = -1; openRows.clear();
  renderRows();
  toast(t('can_dbc_added', { n: rows.length }));
};

// ---------------------------------------------------------------------------
async function loadSignalNames() {
  const r = await api('GET', '/api/layout');
  if (!r.ok) return;
  const d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  $('sigNames').innerHTML = (d.signals || []).map((s) => `<option value="${esc(s.name)}">${esc(s.title || '')}</option>`).join('');
}

function onLangChange() { renderState(); renderRows(); }

navbar('/can.html');
loadSettings(); loadState(); loadMap(); loadFrames(); loadSignalNames(); loadPresetList();
setInterval(loadState, 2000);
setInterval(loadFrames, 1000);
