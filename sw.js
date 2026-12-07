// Network-First Service Worker mit Offline-Fallback für die App-Shell.
// Bei Änderungen an app.js/parse.js/index.html: SHELL_CACHE hochzählen UND ?v= in index.html.
const SHELL_CACHE = 'finance-shell-v20261207-201';
const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './importView.js',
  './payslip.js',
  './payslipView.js',
  './accountsView.js',
  './parse.js',
  './paypal.js',
  './amazon.js',
  './myprotein.js',
  './bahn.js',
  './booking.js',
  './detailProviders.js',
  './rules.js',
  './suggest.js',
  './aiSuggest.js',
  './chatView.js',
  './timeline.js',
  './profile.js',
  './assets.js',
  './assetsView.js',
  './carbon.js',
  './carbonView.js',
  './carbonCards.js',
  './ledger.js',
  './importer.js',
  './journalView.js',
  './journalDetailMatcher.js',
  './journalRulesPanel.js',
  './journalDedupeModal.js',
  './journalMassPanel.js',
  './journalSplitModal.js',
  './dashboard.js',
  './statements.js',
  './drilldown.js',
  './costObjects.js',
  './closingWizard.js',
  './closingSteps/stepOpenDocs.js',
  './closingSteps/stepClear4990.js',
  './closingSteps/stepInventory1400.js',
  './closingSteps/stepAfa.js',
  './closingSteps/stepPeriodChecks.js',
  './closingSteps/stepFinalize.js',
  './confirmDialog.js',
  './picker.js',
  './report.js',
  './deposit.js',
  './depositModal.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png'
];
const CDN_ASSETS = [
  'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js'
];
const CDN_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net'];

const cacheable = (res) => !!res && (res.ok || res.type === 'opaque');

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.allSettled([
        ...SHELL_ASSETS.map((u) => cache.add(u)),
        ...CDN_ASSETS.map((u) => fetch(u, { mode: 'no-cors' }).then((r) => cacheable(r) && cache.put(u, r)))
      ])
    )
  );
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

  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (isCdn ? cacheable(res) : (res && res.ok && res.type === 'basic')) {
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
