'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const cssPath = path.join(ROOT, 'design', 'athena-demo.css');
const css = fs.readFileSync(cssPath, 'utf8');

// Collect all JS + HTML corpus
let corpus = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
for (const f of fs.readdirSync(path.join(ROOT, 'docs'))) {
  if (f.endsWith('.js')) corpus += '\n' + fs.readFileSync(path.join(ROOT, 'docs', f), 'utf8');
}

const classRx = /\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g;
const classes = new Set();
let m;
while ((m = classRx.exec(css))) {
  const c = m[1];
  if (c.length < 3 || /^(hljs|is-|has-|active|open|hover|focus|disabled|ok|err)$/.test(c)) continue;
  classes.add(c);
}

const unused = [];
for (const c of classes) {
  if (!corpus.includes(c)) unused.push(c);
}

console.log(`CSS Audit — design/athena-demo.css (${css.split(/\r?\n/).length} lignes)`);
console.log(`  Classes uniques : ${classes.size}`);
console.log(`  Potentiellement orphelines : ${unused.length}`);
if (unused.length) {
  console.log('  Exemples :', unused.slice(0, 25).join(', '));
}
