'use strict';
// Gathers what the app serves: the dash's own pages (../www), the converter shared with the firmware tools, the logo and Barlow.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const repo = path.join(root, '..');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
}

fs.rmSync(path.join(root, 'dash-www'), { recursive: true, force: true });
copyDir(path.join(repo, 'www'), path.join(root, 'dash-www'));
fs.copyFileSync(path.join(repo, 'tools', 'studio_to_ndash.js'), path.join(root, 'studio', 'studio_to_ndash.js'));

// Barlow and Barlow Condensed (SIL Open Font License), the Studio's own faces
const fontDir = path.join(root, 'studio', 'fonts');
fs.mkdirSync(fontDir, { recursive: true });
const want = [['barlow', [400, 500, 600]], ['barlow-condensed', [500, 600, 700]]];
for (const [pkg, weights] of want) {
  const dir = path.join(root, 'node_modules', '@fontsource', pkg, 'files');
  if (!fs.existsSync(dir)) { console.warn('missing @fontsource/' + pkg + ' (npm install)'); continue; }
  for (const w of weights) {
    const f = `${pkg}-latin-${w}-normal.woff2`;
    if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), path.join(fontDir, f));
  }
}
console.log('assets ready');
