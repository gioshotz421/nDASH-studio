// node tools/bake_studio_layout.js layouts/mustang-dash-layout.json
// Writes layouts/studio_layout.ndash.json; tools/mk_default_layout.py then bakes it into the firmware.
const fs = require('fs'), path = require('path');
const {convert} = require('./studio_to_ndash.js');
const src = process.argv[2] || path.join(__dirname, '..', 'layouts', 'mustang-dash-layout.json');
const {layout, warnings, size} = convert(JSON.parse(fs.readFileSync(src, 'utf8')));
fs.writeFileSync(path.join(__dirname, '..', 'layouts', 'studio_layout.ndash.json'), JSON.stringify(layout));
console.log(`${layout.screens.length} screens, ${layout.signals.length} signals, ${size} bytes`);
warnings.forEach((w) => console.log('  warning: ' + w));
