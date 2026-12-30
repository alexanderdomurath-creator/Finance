const assert = require('assert');
const O = require('../ovpConfig.js');

// In-Memory Storage Mock
const makeStorage = () => {
  const m = new Map();
  return {
    getItem: k => m.has(k) ? m.get(k) : null,
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k)
  };
};

const st = makeStorage();

// 1. Default-Configs getrennt für Desktop & Mobile
const d0 = O.loadOvpConfig('desktop', st);
const m0 = O.loadOvpConfig('mobile', st);
assert.strictEqual(d0.order.length, O.OVP_CARDS.length);
assert.strictEqual(m0.order.length, O.OVP_CARDS.length);
assert.deepStrictEqual(d0.hidden, ['equipment-tco'], 'equipment-tco ist standardmäßig ausgeblendet');
assert.deepStrictEqual(m0.hidden, ['equipment-tco'], 'equipment-tco ist auch mobil standardmäßig ausgeblendet');
assert.strictEqual(d0.order.includes('carbon-ledger'), true, 'carbon-ledger ist im Default enthalten');
assert.strictEqual(d0.hidden.includes('carbon-ledger'), false, 'carbon-ledger ist standardmäßig sichtbar');
assert.notStrictEqual(d0.order[0], m0.order[0], 'Desktop und Mobile haben eigene Default-Reihenfolge');

// 2. Vorwärtskompatibilität: Unbekannte IDs entfernen, fehlende anhängen, Duplikate bereinigen
const norm = O.normalizeOvpConfig({
  order: ['top-merchants', 'legacy-removed-card', 'top-merchants', 'net-worth'],
  hidden: ['equipment-tco', 'legacy-removed-card']
}, 'desktop');
assert.strictEqual(norm.order[0], 'top-merchants');
assert.strictEqual(norm.order[1], 'net-worth');
assert.strictEqual(norm.order.includes('legacy-removed-card'), false);
assert.strictEqual(norm.order.length, O.OVP_CARDS.length, 'Alle neuen Karten automatisch angehängt');
assert.deepStrictEqual(norm.hidden, ['equipment-tco']);

// 3. Ein-/Ausblenden & Umsortieren getrennt speichern
let d1 = O.toggleCardVisibility(d0, 'equipment-tco', false, 'desktop');
d1 = O.moveCardOrder(d1, 'monthly-flow', 'net-worth', false, 'desktop');
O.saveOvpConfig('desktop', d1, st);

let m1 = O.toggleCardVisibility(m0, 'actions-export', false, 'mobile');
O.saveOvpConfig('mobile', m1, st);

const dReload = O.loadOvpConfig('desktop', st);
const mReload = O.loadOvpConfig('mobile', st);
assert.strictEqual(dReload.order[0], 'monthly-flow');
assert.deepStrictEqual(dReload.hidden, ['equipment-tco']);
assert.deepStrictEqual(mReload.hidden, ['equipment-tco', 'actions-export']);

// 4. Reset setzt NUR das gewählte Profil zurück
O.resetOvpConfig('desktop', st);
const dAfterReset = O.loadOvpConfig('desktop', st);
const mAfterReset = O.loadOvpConfig('mobile', st);
assert.strictEqual(dAfterReset.order[0], 'net-worth');
assert.deepStrictEqual(dAfterReset.hidden, ['equipment-tco']);
assert.deepStrictEqual(mAfterReset.hidden, ['equipment-tco', 'actions-export'], 'Mobile-Config bleibt unberührt');

console.log('ovpConfig: alle Tests ok');
