// scripts/sync-cache.mjs – Synchronisiert ?v=-Cache-Buster und sw.js (SHELL_CACHE + SHELL_ASSETS)
// Aufruf:
//   node scripts/sync-cache.mjs           -> Version hochzählen & alle Dateien synchronisieren
//   node scripts/sync-cache.mjs --check   -> Nur prüfen (Exit 1 bei Abweichung)
//   node scripts/sync-cache.mjs --version 20261206-164

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SW_PATH = path.join(ROOT, 'sw.js');
const INDEX_PATH = path.join(ROOT, 'index.html');

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const verFlagIdx = args.indexOf('--version');
const explicitVersion = verFlagIdx >= 0 ? args[verFlagIdx + 1] : null;

const swText = fs.readFileSync(SW_PATH, 'utf8');
const cacheMatch = swText.match(/const\s+SHELL_CACHE\s*=\s*'finance-shell-v([^']+)'/);
if (!cacheMatch) {
  console.error('Fehler: SHELL_CACHE in sw.js nicht gefunden.');
  process.exit(1);
}
const currentVersion = cacheMatch[1];

// Alle .js-Dateien im Projekt-Root (ohne Unterordner)
const rootJsFiles = fs.readdirSync(ROOT, { withFileTypes: true })
  .filter(d => d.isFile() && d.name.endsWith('.js') && d.name !== 'sw.js')
  .map(d => d.name)
  .sort();

// SHELL_ASSETS in sw.js prüfen
const assetsMatch = swText.match(/const\s+SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/);
const listedAssets = new Set();
if (assetsMatch) {
  for (const m of assetsMatch[1].matchAll(/'\.\/([^']+)'/g)) {
    listedAssets.add(m[1]);
  }
}
const missingInSw = rootJsFiles.filter(f => !listedAssets.has(f));

// Lokale .js?v=... und .css?v=... Referenzen finden (keine externen http(s):// URLs)
const LOCAL_V_RE = /(?<!https?:\/\/[^\s'"]*)([A-Za-z0-9_./-]+\.(?:js|css))\?v=([A-Za-z0-9._-]+)/g;
const targetFiles = ['index.html', ...rootJsFiles];

function computeNextVersion(cur) {
  if (explicitVersion) return explicitVersion;
  const now = new Date();
  const ymd = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('');
  const m = cur.match(/^(\d{8})-(\d+)$/);
  if (m && m[1] === ymd) {
    const nextNum = String(Number(m[2]) + 1).padStart(m[2].length, '0');
    return `${ymd}-${nextNum}`;
  }
  return `${ymd}-001`;
}

if (checkOnly) {
  const problems = [];
  if (missingInSw.length) {
    problems.push(`sw.js SHELL_ASSETS fehlen: ${missingInSw.join(', ')}`);
  }
  for (const rel of targetFiles) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of content.matchAll(LOCAL_V_RE)) {
      if (m[2] !== currentVersion) {
        problems.push(`${rel}: ${m[1]}?v=${m[2]} (erwartet ?v=${currentVersion})`);
      }
    }
  }
  if (problems.length) {
    console.error('Cache-/SW-Sync-Prüfung fehlgeschlagen:');
    for (const p of problems) console.error('  - ' + p);
    process.exit(1);
  }
  console.log(`Cache-/SW-Sync OK (Version ${currentVersion}, ${rootJsFiles.length} JS-Module in SHELL_ASSETS).`);
  process.exit(0);
}

const nextVersion = computeNextVersion(currentVersion);
let updatedFiles = 0;

// 1. sw.js aktualisieren
let nextSw = swText.replace(
  /const\s+SHELL_CACHE\s*=\s*'finance-shell-v[^']+'/,
  `const SHELL_CACHE = 'finance-shell-v${nextVersion}'`
);
if (missingInSw.length && assetsMatch) {
  const insertBlock = missingInSw.map(f => `  './${f}',`).join('\n');
  nextSw = nextSw.replace(
    /(\s*'\.\/manifest\.webmanifest',)/,
    `\n${insertBlock}$1`
  );
}
if (nextSw !== swText) {
  fs.writeFileSync(SW_PATH, nextSw, 'utf8');
  updatedFiles++;
}

// 2. index.html und alle Root-.js-Dateien synchronisieren
for (const rel of targetFiles) {
  const full = path.join(ROOT, rel);
  const content = fs.readFileSync(full, 'utf8');
  const replaced = content.replace(LOCAL_V_RE, (_, file) => `${file}?v=${nextVersion}`);
  if (replaced !== content) {
    fs.writeFileSync(full, replaced, 'utf8');
    updatedFiles++;
  }
}

console.log(`Cache-Version auf ${nextVersion} synchronisiert (${updatedFiles} Datei(en) aktualisiert${missingInSw.length ? `, ${missingInSw.length} Asset(s) in sw.js ergänzt` : ''}).`);
