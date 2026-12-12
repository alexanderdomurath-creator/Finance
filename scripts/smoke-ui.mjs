// scripts/smoke-ui.mjs – Schlanke UI-Smoke-Tests mit Playwright
// Prüft: Boot ohne Konsolen-/Page-Errors, Login-View, Tab-Wechsel, Split-Modal & Balance-Validierung.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = process.cwd();
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
    const filePath = path.resolve(ROOT, rel);
    if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/index.html` });
    });
  });
}

function buildSupabaseMockScript(session) {
  const accounts = [
    { id: '1010', name: 'DKB Girokonto', account_class: 'ASSET', parent_id: '1000', is_active: true },
    { id: '4310', name: 'Miete & Nebenkosten', account_class: 'EXPENSE', parent_id: '4300', is_active: true },
    { id: '4510', name: 'Freizeit', account_class: 'EXPENSE', parent_id: '4500', is_active: true },
    { id: '4990', name: 'Klärungskonto', account_class: 'EXPENSE', parent_id: null, is_active: true }
  ];
  const docs = [
    {
      id: 'doc-1',
      doc_date: '2026-12-01',
      posting_date: '2026-12-01',
      total_amount: 42.5,
      status: 'open',
      source: 'bank_import',
      notes: null,
      merchant_id: 'm-1',
      fin_merchants: { id: 'm-1', name: 'Test Händler', default_account_id: null, default_cost_object_id: null },
      fin_document_items: [
        { id: 'it-1', line_no: 1, account_id: '1010', amount: -42.5, description: 'Test Händler – Einkauf', cost_object_id: null, accrual_months: 1 },
        { id: 'it-2', line_no: 2, account_id: '4990', amount: 42.5, description: 'Einkauf', cost_object_id: null, accrual_months: 1 }
      ]
    }
  ];

  return `
    window.supabase = {
      createClient: function() {
        var session = ${JSON.stringify(session)};
        var tables = {
          fin_accounts: ${JSON.stringify(accounts)},
          fin_documents: ${JSON.stringify(docs)},
          fin_merchants: [{ id: 'm-1', name: 'Test Händler', default_account_id: null }],
          fin_cost_objects: [],
          fin_category_rules: [],
          fin_user_profiles: []
        };
        function makeQuery(table) {
          var singleMode = false;
          var q = {
            select: function() { return q; },
            insert: function() { return q; },
            update: function() { return q; },
            upsert: function() { return q; },
            delete: function() { return q; },
            eq: function() { return q; },
            neq: function() { return q; },
            in: function() { return q; },
            is: function() { return q; },
            not: function() { return q; },
            gte: function() { return q; },
            lte: function() { return q; },
            gt: function() { return q; },
            lt: function() { return q; },
            order: function() { return q; },
            limit: function() { return q; },
            range: function() { return q; },
            single: function() { singleMode = true; return q; },
            maybeSingle: function() { singleMode = true; return q; },
            then: function(resolve, reject) {
              var rows = tables[table] || [];
              var payload = singleMode ? { data: rows[0] || null, error: null } : { data: rows, error: null };
              return Promise.resolve(payload).then(resolve, reject);
            }
          };
          return q;
        }
        return {
          auth: {
            getSession: function() { return Promise.resolve({ data: { session: session }, error: null }); },
            getUser: function() { return Promise.resolve({ data: { user: session ? session.user : null }, error: null }); },
            onAuthStateChange: function() { return { data: { subscription: { unsubscribe: function() {} } } }; },
            signInWithPassword: function() { return Promise.resolve({ data: { session: session }, error: null }); },
            signOut: function() { return Promise.resolve({ error: null }); }
          },
          from: function(table) { return makeQuery(table); },
          rpc: function() { return Promise.resolve({ data: null, error: null }); }
        };
      }
    };
  `;
}

async function loadPlaywright() {
  if (process.env.PLAYWRIGHT_MODULE_PATH) {
    return await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE_PATH).href);
  }
  return await import('playwright');
}

async function run() {
  const { chromium } = await loadPlaywright();
  const { server, url } = await startStaticServer();
  const launchOpts = { headless: true };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }

  const browser = await chromium.launch(launchOpts);
  try {
    // 1. Boot-Check ohne Session -> Login-View sichtbar, 0 Konsolen-/Page-Errors
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
      page.on('console', msg => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
      });

      await page.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js**', route =>
        route.fulfill({ status: 200, contentType: 'application/javascript', body: buildSupabaseMockScript(null) })
      );

      await page.goto(url, { waitUntil: 'networkidle' });
      await page.waitForSelector('#view-login:not(.hidden)', { timeout: 10000 });

      const bootHidden = await page.locator('#boot').evaluate(el => el.classList.contains('hidden'));
      const mainHidden = await page.locator('#view-main').evaluate(el => el.classList.contains('hidden'));
      const versionText = (await page.locator('#appVersionBadge').textContent() || '').trim();

      assert.equal(bootHidden, true, '#boot muss nach dem Laden ausgeblendet sein');
      assert.equal(mainHidden, true, '#view-main muss im abgemeldeten Zustand versteckt sein');
      assert.ok(versionText.length > 0, '#appVersionBadge muss gesetzt sein');
      assert.deepEqual(errors, [], `Unerwartete Fehler beim Login-Boot: ${errors.join(' | ')}`);
      await context.close();
      console.log('smoke-ui (1/2): Boot & Login-View OK');
    }

    // 2. Angemeldet: Tab-Wechsel, Split-Modal öffnen & Balance-Validierung
    {
      const context = await browser.newContext();
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
      page.on('console', msg => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
      });

      const session = { user: { id: 'u-smoke', email: 'smoke@stash.local' }, access_token: 'tok' };
      await page.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js**', route =>
        route.fulfill({ status: 200, contentType: 'application/javascript', body: buildSupabaseMockScript(session) })
      );

      await page.goto(url, { waitUntil: 'networkidle' });
      await page.waitForSelector('#view-main:not(.hidden)', { timeout: 10000 });

      // Tab-Wechsel: Buchungen -> Mehr-Sheet -> Import -> Buchungen
      await page.click('#bottom-nav button[data-tab="tx"]');
      await page.waitForSelector('.doc-row[data-doc-id="doc-1"]', { timeout: 10000 });

      await page.click('#btn-nav-more');
      await page.waitForSelector('#more-sheet-modal:not(.hidden)', { timeout: 5000 });
      await page.click('#more-sheet-list button[data-tab="import"]');
      await page.waitForSelector('#tab-content', { timeout: 5000 });
      const importText = await page.locator('#tab-content').textContent();
      assert.ok(/CSV|Import/i.test(importText || ''), 'Import-Tab sollte CSV-Import anzeigen');

      // Capture-Hub (+) & Theme-Toggle prüfen
      await page.click('#btn-capture-hub');
      await page.waitForSelector('#capture-hub-modal:not(.hidden)', { timeout: 5000 });
      await page.click('#capture-hub-close');

      await page.click('#btn-theme-toggle');
      const themeVal = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
      assert.equal(themeVal, 'light', 'Theme-Toggle muss Light-Mode aktivieren');
      await page.click('#btn-theme-toggle');

      await page.click('#bottom-nav button[data-tab="tx"]');
      await page.waitForSelector('.doc-row[data-doc-id="doc-1"]', { timeout: 10000 });

      // Split-Modal öffnen
      await page.click('.doc-row[data-doc-id="doc-1"]');
      await page.waitForSelector('#doc-modal:not(.hidden)', { timeout: 5000 });
      await page.waitForSelector('.split-amount', { timeout: 5000 });

      const saveBtn = page.locator('#btn-save-splits');
      assert.equal(await saveBtn.isDisabled(), false, 'Speichern muss bei ausgeglichenem Split aktiv sein');

      // Balance verletzen -> Speichern muss deaktiviert werden
      const amtInput = page.locator('.split-amount').first();
      await amtInput.fill('10.00');
      await amtInput.dispatchEvent('input');
      assert.equal(await saveBtn.isDisabled(), true, 'Speichern muss bei unausgeglichenem Split deaktiviert sein');

      const indicatorText = (await page.locator('#split-balance-indicator').textContent() || '').trim();
      assert.ok(/32[,.]50|Differenz|Rest/i.test(indicatorText), `Balance-Hinweis erwartet, erhalten: "${indicatorText}"`);

      // Balance wiederherstellen -> Speichern muss wieder aktiv sein
      await amtInput.fill('42.50');
      await amtInput.dispatchEvent('input');
      assert.equal(await saveBtn.isDisabled(), false, 'Speichern muss nach Korrektur wieder aktiv sein');

      assert.deepEqual(errors, [], `Unerwartete Fehler im Tab-/Modal-Smoke: ${errors.join(' | ')}`);
      await context.close();
      console.log('smoke-ui (2/2): Tab-Wechsel & Split-Modal Balance-Validierung OK');
    }
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
