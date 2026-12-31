// Versionierte Assets (?v=...) & gepinnte CDNs: Cache-First; HTML/Shell: Network-First mit Offline-Fallback.
// Bei Änderungen an app.js/parse.js/index.html: SHELL_CACHE hochzählen UND ?v= in index.html.
const SHELL_CACHE = 'finance-shell-v20261231-012';
const SHELL_ASSETS = [
  './',
  './index.html',
  './accountsView.js',
  './aiSuggest.js',
  './amazon.js',
  './app.js',
  './assets.js',
  './assetsView.js',
  './bahn.js',
  './booking.js',
  './carbon.js',
  './carbonCards.js',
  './carbonTimelineModal.js',
  './carbonView.js',
  './cashCountModal.js',
  './clearing.js',
  './closing.js',
  './closingWizard.js',
  './closingSteps/stepOpenDocs.js',
  './closingSteps/stepClear4990.js',
  './closingSteps/stepInventory1400.js',
  './closingSteps/stepAfa.js',
  './closingSteps/stepPeriodChecks.js',
  './closingSteps/stepAccruals.js',
  './closingSteps/stepYearEndCarryforward.js',
  './closingSteps/stepFinalize.js',
  './confirmDialog.js',
  './costObjects.js',
  './chartTheme.js',
  './dashboard.js',
  './dashboardLaunchpad.js',
  './dashboardDrilldowns.js',
  './dashboardOvp.js',
  './ovpConfig.js',
  './demo-seed.json',
  './demoStorage.js',
  './depotView.js',
  './deposit.js',
  './depositModal.js',
  './detailProviders.js',
  './dms.js',
  './documentLinks.js',
  './drilldown.js',
  './importView.js',
  './importer.js',
  './internalOrderPicker.js',
  './invoices.js',
  './invoiceView.js',
  './journalDedupeModal.js',
  './journalDetailMatcher.js',
  './journalMassPanel.js',
  './journalOpenItemsModal.js',
  './journalRulesPanel.js',
  './journalSplitModal.js',
  './journalView.js',
  './ledger.js',
  './manualBookingModal.js',
  './myprotein.js',
  './parse.js',
  './paypal.js',
  './payslip.js',
  './payslipView.js',
  './picker.js',
  './portfolio.js',
  './portfolioPrices.js',
  './profile.js',
  './report.js',
  './rules.js',
  './statements.js',
  './suggest.js',
  './timeLedger.js',
  './timeLedgerModal.js',
  './timeline.js',
  './timelineCarbon.js',
  './chatView.js',
  './capture.js',
  './orderMergeModal.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-192.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png'
];
const CDN_ASSETS = [
  'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js'
];
const CDN_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net'];

const cacheable = (res) => !!res && (res.ok || res.type === 'opaque');

self.addEventListener('install', (event) => {
  // Wartender Worker übernimmt erst nach explizitem SKIP_WAITING-Signal der App.
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.allSettled([
        ...SHELL_ASSETS.map((u) => cache.add(u)),
        ...CDN_ASSETS.map((u) => fetch(u, { mode: 'no-cors' }).then((r) => cacheable(r) && cache.put(u, r)))
      ])
    )
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isCdn = CDN_HOSTS.includes(url.hostname);
  // Nur App-Shell und CDN-Bibliotheken – Supabase-Aufrufe (Bankdaten!) werden nie gecacht.
  if (!isCdn && url.origin !== self.location.origin) return;
  // sw.js selbst nie aus dem Cache bedienen, damit Update-Checks echte Netzwerkergebnisse liefern.
  if (url.origin === self.location.origin && url.pathname.endsWith('/sw.js')) return;

  // Versionierte lokale Assets (?v=...) und gepinnte CDN-Bibliotheken sind unveränderlich -> Cache-First.
  if (isCdn || url.searchParams.has('v')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.headers.get('content-length') !== '0' && (isCdn ? cacheable(res) : (res && res.ok && res.type === 'basic'))) {
            const clone = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(req, clone)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.ok && res.type === 'basic' && res.headers.get('content-length') !== '0') {
          const clone = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true }).then((cached) => {
          if (cached) return cached;
          if (req.mode === 'navigate') return caches.match('./index.html', { ignoreSearch: true });
          return Response.error();
        })
      )
  );
});
