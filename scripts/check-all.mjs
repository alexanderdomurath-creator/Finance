// scripts/check-all.mjs – Zentraler Pflicht-Check: Syntax, Unit-Tests und Cache-/SW-Sync
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const nodeBin = process.execPath;

function run(args, label) {
  try {
    execFileSync(nodeBin, args, { cwd: ROOT, stdio: 'inherit' });
  } catch {
    console.error(`\nFehlgeschlagen: ${label}`);
    process.exit(1);
  }
}

const rootJs = fs.readdirSync(ROOT, { withFileTypes: true })
  .filter(d => d.isFile() && d.name.endsWith('.js'))
  .map(d => d.name)
  .sort();

const scriptFiles = fs.existsSync(path.join(ROOT, 'scripts'))
  ? fs.readdirSync(path.join(ROOT, 'scripts')).filter(f => f.endsWith('.mjs')).map(f => path.join('scripts', f)).sort()
  : [];

console.log(`1/3 Syntax-Check (${rootJs.length + scriptFiles.length} Dateien)…`);
for (const f of [...rootJs, ...scriptFiles]) {
  run(['--check', f], `node --check ${f}`);
}

const testFiles = fs.readdirSync(path.join(ROOT, 'test'))
  .filter(f => f.endsWith('.test.js'))
  .sort();

console.log(`\n2/3 Unit-Tests (${testFiles.length} Suiten)…`);
for (const f of testFiles) {
  run([path.join('test', f)], `test/${f}`);
}

console.log('\n3/3 Cache-/SW-Sync-Prüfung…');
run([path.join('scripts', 'sync-cache.mjs'), '--check'], 'sync-cache --check');

console.log('\nAlle Checks bestanden.');
