// demoStorage.js – Isolierter lokaler Supabase-Adapter für den Demo-Modus (BL-19)
// Fängt bei ?demo=1 oder sessionStorage.is_demo === '1' alle Supabase-Abfragen ab
// und arbeitet ausschließlich auf einer lokalen In-Memory-/SessionStorage-Kopie von demo-seed.json.

export const DEMO_USER_ID = '00000000-0000-4000-8000-00000000de00';
export const DEMO_USER_EMAIL = 'demo@stash.local';
export const DEMO_FLAG_KEY = 'is_demo';
export const DEMO_STATE_KEY = 'stash.demo.state.v1';

const DATE_COLUMNS = [
  'doc_date',
  'posting_date',
  'purchase_date',
  'valid_from',
  'valid_to',
  'activity_date',
  'price_date',
  'event_date',
  'invoice_date',
  'due_date',
  'clearing_date'
];

export const ALL_DEMO_TABLES = [
  'fin_accounts',
  'fin_cost_objects',
  'fin_merchants',
  'fin_documents',
  'fin_document_items',
  'fin_assets',
  'fin_category_rules',
  'fin_payslips',
  'fin_receipt_lines',
  'carbon_ledger',
  'emission_factors',
  'period_closings',
  'user_profiles',
  'timeline_visits',
  'fin_depot_events',
  'fin_instruments',
  'fin_prices',
  'fin_invoices',
  'fin_invoice_clearings',
  'fin_clearing_links'
];

export function isDemoMode(loc = globalThis.location, sess = globalThis.sessionStorage) {
  try {
    if (loc && typeof loc.search === 'string') {
      const params = new URLSearchParams(loc.search);
      if (params.get('demo') === '1') return true;
      if (params.get('demo') === '0') return false;
    }
  } catch { /* ignore */ }
  try {
    return !!sess && sess.getItem(DEMO_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

export function daysAgoToIso(daysAgo, baseDate = new Date()) {
  const n = Number(daysAgo);
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() - (Number.isFinite(n) ? Math.trunc(n) : 0));
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isoToDaysAgo(isoStr, baseDate = new Date()) {
  if (!isoStr || typeof isoStr !== 'string') return 0;
  const m = isoStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return 0;
  const targetUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const baseUtc = Date.UTC(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate());
  return Math.round((baseUtc - targetUtc) / 86400000);
}

function makeUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function deepClone(val) {
  return JSON.parse(JSON.stringify(val));
}

function hydrateRowDates(row, baseDate) {
  const out = { ...row };
  for (const col of DATE_COLUMNS) {
    const relKey = `${col}_days_ago`;
    if (relKey in out) {
      if (out[relKey] !== null && out[relKey] !== undefined) {
        out[col] = daysAgoToIso(out[relKey], baseDate);
      } else {
        out[col] = null;
      }
      delete out[relKey];
    }
  }
  return out;
}

function dehydrateRowDates(row, baseDate) {
  const out = { ...row };
  for (const col of DATE_COLUMNS) {
    if (col in out) {
      const val = out[col];
      delete out[col];
      if (val && typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) {
        out[`${col}_days_ago`] = isoToDaysAgo(val, baseDate);
      } else {
        out[`${col}_days_ago`] = null;
      }
    }
  }
  return out;
}

export function hydrateSeed(seed, baseDate = new Date()) {
  const tables = {};
  for (const t of ALL_DEMO_TABLES) tables[t] = [];
  const srcTables = seed?.tables || {};
  for (const [tableName, rows] of Object.entries(srcTables)) {
    if (!Array.isArray(rows)) continue;
    tables[tableName] = rows.map((r) => {
      const hydrated = hydrateRowDates(r, baseDate);
      if (tableName !== 'fin_accounts' && tableName !== 'emission_factors' && !('user_id' in hydrated)) {
        hydrated.user_id = DEMO_USER_ID;
      }
      return hydrated;
    });
  }
  return {
    seedVersion: Number(seed?.seedVersion || 1),
    nextInternalOrderNo: Number(seed?.nextInternalOrderNo || 10002),
    tables
  };
}

export function exportSeed(state, baseDate = new Date()) {
  const tables = {};
  const srcTables = state?.tables || {};
  for (const [tableName, rows] of Object.entries(srcTables)) {
    if (!Array.isArray(rows) || rows.length === 0) continue;
    tables[tableName] = rows.map((r) => dehydrateRowDates(deepClone(r), baseDate));
  }
  return {
    seedVersion: Number(state?.seedVersion || 1) + 1,
    nextInternalOrderNo: Number(state?.nextInternalOrderNo || 10002),
    exportedAt: new Date(baseDate.getTime()).toISOString(),
    tables
  };
}

// ---------- Select-Parser für PostgREST-Embeds ----------
function splitTopLevelCommas(str) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parseSelectSpec(selectStr = '*') {
  const raw = String(selectStr || '*').trim();
  const tokens = splitTopLevelCommas(raw);
  const cols = [];
  const embeds = [];
  for (const tok of tokens) {
    const m = tok.match(/^([a-zA-Z0-9_]+)(?:!(inner|left))?\s*\(([\s\S]*)\)$/);
    if (m) {
      embeds.push({
        relation: m[1],
        inner: m[2] === 'inner',
        columns: m[3].trim()
      });
    } else {
      cols.push(tok.trim());
    }
  }
  return {
    allColumns: cols.length === 0 || cols.includes('*'),
    cols: cols.filter(c => c !== '*'),
    embeds
  };
}

function projectCols(row, spec) {
  if (!row || typeof row !== 'object') return row;
  if (spec.allColumns) return deepClone(row);
  const out = {};
  for (const c of spec.cols) {
    if (c in row) out[c] = deepClone(row[c]);
  }
  return out;
}

function getField(row, path) {
  if (!row || typeof row !== 'object') return undefined;
  if (!path.includes('.')) return row[path];
  const parts = path.split('.');
  let cur = row;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

function matchLike(val, pattern, caseInsensitive) {
  if (val == null) return false;
  const escaped = String(pattern)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  const re = new RegExp(`^${escaped}$`, caseInsensitive ? 'i' : '');
  return re.test(String(val));
}

function parsePostgrestInList(val) {
  if (Array.isArray(val)) return val;
  const s = String(val || '').trim();
  const inner = s.startsWith('(') && s.endsWith(')') ? s.slice(1, -1) : s;
  if (!inner) return [];
  return inner.split(',').map(x => x.trim().replace(/^["']|["']$/g, ''));
}

function evalCondition(row, op, col, val) {
  const rv = getField(row, col);
  switch (op) {
    case 'eq': return rv === val || (rv != null && val != null && String(rv) === String(val));
    case 'neq': return !(rv === val || (rv != null && val != null && String(rv) === String(val)));
    case 'gt': return rv != null && rv > val;
    case 'gte': return rv != null && rv >= val;
    case 'lt': return rv != null && rv < val;
    case 'lte': return rv != null && rv <= val;
    case 'in': {
      const list = parsePostgrestInList(val);
      return list.some(x => x === rv || String(x) === String(rv));
    }
    case 'is': return val === null ? (rv === null || rv === undefined) : rv === val;
    case 'ilike': return matchLike(rv, val, true);
    case 'like': return matchLike(rv, val, false);
    case 'not': {
      const [subOp, subVal] = val;
      return !evalCondition(row, subOp, col, subVal);
    }
    default: return true;
  }
}

function evalOrExpr(row, expr) {
  const clauses = splitTopLevelCommas(expr);
  return clauses.some((cl) => {
    const m = cl.match(/^([a-zA-Z0-9_.]+)\.(eq|neq|gt|gte|lt|lte|is|ilike|like|in)\.(.*)$/);
    if (!m) return false;
    let [, col, op, rawVal] = m;
    let parsedVal = rawVal;
    if (rawVal === 'null') parsedVal = null;
    else if (rawVal === 'true') parsedVal = true;
    else if (rawVal === 'false') parsedVal = false;
    else if (op === 'in') parsedVal = parsePostgrestInList(rawVal);
    return evalCondition(row, op, col, parsedVal);
  });
}

// ---------- QueryBuilder ----------
class DemoQueryBuilder {
  constructor(storage, table) {
    this.storage = storage;
    this.table = table;
    this.op = 'select';
    this.selectSpec = parseSelectSpec('*');
    this.selectOpts = {};
    this.hasSelectAfterMutate = false;
    this.payload = null;
    this.upsertOpts = {};
    this.filters = [];
    this.orders = [];
    this.limitVal = null;
    this.rangeVal = null;
    this.singleMode = null; // 'single' | 'maybeSingle'
  }

  select(columns = '*', opts = {}) {
    if (this.op !== 'select') this.hasSelectAfterMutate = true;
    this.selectSpec = parseSelectSpec(columns);
    this.selectOpts = opts || {};
    return this;
  }

  insert(rows) {
    this.op = 'insert';
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }

  update(patch) {
    this.op = 'update';
    this.payload = patch || {};
    return this;
  }

  upsert(rows, opts = {}) {
    this.op = 'upsert';
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.upsertOpts = opts || {};
    return this;
  }

  delete() {
    this.op = 'delete';
    return this;
  }

  eq(col, val) { this.filters.push({ type: 'cond', op: 'eq', col, val }); return this; }
  neq(col, val) { this.filters.push({ type: 'cond', op: 'neq', col, val }); return this; }
  gt(col, val) { this.filters.push({ type: 'cond', op: 'gt', col, val }); return this; }
  gte(col, val) { this.filters.push({ type: 'cond', op: 'gte', col, val }); return this; }
  lt(col, val) { this.filters.push({ type: 'cond', op: 'lt', col, val }); return this; }
  lte(col, val) { this.filters.push({ type: 'cond', op: 'lte', col, val }); return this; }
  in(col, val) { this.filters.push({ type: 'cond', op: 'in', col, val }); return this; }
  is(col, val) { this.filters.push({ type: 'cond', op: 'is', col, val }); return this; }
  ilike(col, val) { this.filters.push({ type: 'cond', op: 'ilike', col, val }); return this; }
  like(col, val) { this.filters.push({ type: 'cond', op: 'like', col, val }); return this; }
  not(col, op, val) { this.filters.push({ type: 'cond', op: 'not', col, val: [op, val] }); return this; }
  or(expr) { this.filters.push({ type: 'or', expr }); return this; }

  order(col, opts = {}) {
    this.orders.push({ col, ascending: opts.ascending !== false });
    return this;
  }

  limit(n) {
    this.limitVal = Number(n);
    return this;
  }

  range(from, to) {
    this.rangeVal = [Number(from), Number(to)];
    return this;
  }

  single() {
    this.singleMode = 'single';
    return this;
  }

  maybeSingle() {
    this.singleMode = 'maybeSingle';
    return this;
  }

  then(resolve, reject) {
    return Promise.resolve().then(() => this._execute()).then(resolve, reject);
  }

  _matchesFilters(row) {
    for (const f of this.filters) {
      if (f.type === 'or') {
        if (!evalOrExpr(row, f.expr)) return false;
      } else {
        if (!evalCondition(row, f.op, f.col, f.val)) return false;
      }
    }
    return true;
  }

  _attachEmbeds(rows) {
    if (!this.selectSpec.embeds.length) return rows;
    const out = [];
    for (const row of rows) {
      const copy = { ...row };
      let keep = true;
      for (const emb of this.selectSpec.embeds) {
        const subSpec = parseSelectSpec(emb.columns);
        if (this.table === 'fin_documents' && emb.relation === 'fin_merchants') {
          const m = this.storage.getTable('fin_merchants').find(x => x.id === row.merchant_id) || null;
          if (emb.inner && !m) { keep = false; break; }
          copy.fin_merchants = m ? projectCols(m, subSpec) : null;
        } else if (this.table === 'fin_documents' && emb.relation === 'fin_document_items') {
          const items = this.storage.getTable('fin_document_items')
            .filter(it => it.document_id === row.id)
            .sort((a, b) => (a.line_no || 0) - (b.line_no || 0));
          if (emb.inner && !items.length) { keep = false; break; }
          copy.fin_document_items = items.map(it => projectCols(it, subSpec));
        } else if (this.table === 'fin_document_items' && emb.relation === 'fin_documents') {
          const doc = this.storage.getTable('fin_documents').find(d => d.id === row.document_id) || null;
          if (emb.inner && !doc) { keep = false; break; }
          copy.fin_documents = doc ? projectCols(doc, subSpec) : null;
        } else if (this.table === 'carbon_ledger' && emb.relation === 'fin_documents') {
          const doc = this.storage.getTable('fin_documents').find(d => d.id === row.document_id) || null;
          if (emb.inner && !doc) { keep = false; break; }
          copy.fin_documents = doc ? projectCols(doc, subSpec) : null;
        } else if (this.table === 'carbon_ledger' && emb.relation === 'fin_cost_objects') {
          const co = this.storage.getTable('fin_cost_objects').find(c => c.id === row.cost_object_id) || null;
          if (emb.inner && !co) { keep = false; break; }
          copy.fin_cost_objects = co ? projectCols(co, subSpec) : null;
        }
      }
      if (keep) out.push(copy);
    }
    return out;
  }

  _projectRowWithEmbeds(row) {
    const out = projectCols(row, this.selectSpec);
    for (const emb of this.selectSpec.embeds) {
      if (emb.relation in row) out[emb.relation] = deepClone(row[emb.relation]);
    }
    return out;
  }

  _executeSelect() {
    const rawRows = this.storage.getTable(this.table);
    const withEmbeds = this._attachEmbeds(rawRows);
    let filtered = withEmbeds.filter(r => this._matchesFilters(r));

    if (this.orders.length) {
      filtered.sort((a, b) => {
        for (const o of this.orders) {
          const va = getField(a, o.col);
          const vb = getField(b, o.col);
          if (va === vb) continue;
          if (va == null) return o.ascending ? 1 : -1;
          if (vb == null) return o.ascending ? -1 : 1;
          const cmp = va < vb ? -1 : 1;
          return o.ascending ? cmp : -cmp;
        }
        return 0;
      });
    }

    const totalCount = filtered.length;
    if (this.rangeVal) {
      const [from, to] = this.rangeVal;
      filtered = filtered.slice(from, to + 1);
    }
    if (this.limitVal !== null && Number.isFinite(this.limitVal)) {
      filtered = filtered.slice(0, this.limitVal);
    }

    if (this.selectOpts.head) {
      return { data: null, error: null, count: this.selectOpts.count === 'exact' ? totalCount : null };
    }

    const projected = filtered.map(r => this._projectRowWithEmbeds(r));

    if (this.singleMode === 'single') {
      if (projected.length !== 1) {
        return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
      }
      return { data: projected[0], error: null };
    }
    if (this.singleMode === 'maybeSingle') {
      if (projected.length > 1) {
        return { data: null, error: { code: 'PGRST116', message: 'Multiple rows returned' } };
      }
      return { data: projected[0] ?? null, error: null };
    }

    const res = { data: projected, error: null };
    if (this.selectOpts.count === 'exact') res.count = totalCount;
    return res;
  }

  _prepareNewRow(row) {
    const out = deepClone(row);
    if (this.table !== 'fin_accounts' && this.table !== 'emission_factors' && !out.user_id) {
      out.user_id = DEMO_USER_ID;
    }
    if (this.table !== 'fin_accounts' && this.table !== 'user_profiles' && !out.id) {
      out.id = makeUuid();
    }
    if (!out.created_at && ['fin_documents', 'fin_cost_objects', 'fin_assets', 'carbon_ledger'].includes(this.table)) {
      out.created_at = new Date().toISOString();
    }
    if (this.table === 'fin_cost_objects' && out.type === 'INTERNAL_ORDER' && (!out.code || !String(out.code).trim())) {
      out.code = String(this.storage.allocateInternalOrderNumber());
    }
    return out;
  }

  _executeInsert() {
    const tableArr = this.storage.getTable(this.table);
    const inserted = [];
    for (const raw of this.payload) {
      const row = this._prepareNewRow(raw);
      tableArr.push(row);
      inserted.push(deepClone(row));
    }
    this.storage.persist();
    return this._mutationResult(inserted);
  }

  _executeUpdate() {
    const tableArr = this.storage.getTable(this.table);
    const updated = [];
    for (let i = 0; i < tableArr.length; i++) {
      if (this._matchesFilters(tableArr[i])) {
        tableArr[i] = { ...tableArr[i], ...deepClone(this.payload) };
        updated.push(deepClone(tableArr[i]));
      }
    }
    this.storage.persist();
    return this._mutationResult(updated);
  }

  _executeUpsert() {
    const tableArr = this.storage.getTable(this.table);
    const conflictCols = String(this.upsertOpts.onConflict || 'id')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    const ignoreDup = !!this.upsertOpts.ignoreDuplicates;
    const affected = [];

    for (const raw of this.payload) {
      const candidate = this._prepareNewRow(raw);
      const idx = tableArr.findIndex((existing) =>
        conflictCols.every((c) => {
          const ev = existing[c];
          const cv = candidate[c];
          return ev === cv || (ev != null && cv != null && String(ev) === String(cv));
        })
      );
      if (idx >= 0) {
        if (!ignoreDup) {
          const merged = { ...tableArr[idx], ...deepClone(raw) };
          tableArr[idx] = merged;
          affected.push(deepClone(merged));
        }
      } else {
        tableArr.push(candidate);
        affected.push(deepClone(candidate));
      }
    }
    this.storage.persist();
    return this._mutationResult(affected);
  }

  _executeDelete() {
    const tableArr = this.storage.getTable(this.table);
    const remaining = [];
    const deleted = [];
    for (const row of tableArr) {
      if (this._matchesFilters(row)) deleted.push(deepClone(row));
      else remaining.push(row);
    }
    this.storage.state.tables[this.table] = remaining;
    this.storage.persist();
    return this._mutationResult(deleted);
  }

  _mutationResult(rows) {
    if (!this.hasSelectAfterMutate && !this.singleMode) {
      return { data: null, error: null };
    }
    const projected = rows.map(r => projectCols(r, this.selectSpec));
    if (this.singleMode === 'single') {
      if (projected.length !== 1) {
        return { data: null, error: { code: 'PGRST116', message: 'Expected single row' } };
      }
      return { data: projected[0], error: null };
    }
    if (this.singleMode === 'maybeSingle') {
      return { data: projected[0] ?? null, error: null };
    }
    return { data: projected, error: null };
  }

  _execute() {
    switch (this.op) {
      case 'select': return this._executeSelect();
      case 'insert': return this._executeInsert();
      case 'update': return this._executeUpdate();
      case 'upsert': return this._executeUpsert();
      case 'delete': return this._executeDelete();
      default: return { data: null, error: new Error(`Unbekannte Operation: ${this.op}`) };
    }
  }
}

// ---------- DemoStorage ----------
export class DemoStorage {
  constructor(seedData, { storage = globalThis.sessionStorage, baseDate = new Date(), onExit = null } = {}) {
    this._seedTemplate = deepClone(seedData);
    this._storage = storage || null;
    this._baseDate = baseDate;
    this._onExit = onExit;
    this.state = this._loadOrHydrate();

    this.auth = {
      getSession: async () => ({
        data: {
          session: {
            user: { id: DEMO_USER_ID, email: DEMO_USER_EMAIL },
            access_token: 'demo-sandbox-token'
          }
        },
        error: null
      }),
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe() {} } }
      }),
      signOut: async () => {
        if (typeof this._onExit === 'function') this._onExit();
        return { error: null };
      },
      signInWithPassword: async () => this.auth.getSession(),
      signUp: async () => this.auth.getSession()
    };
  }

  _loadOrHydrate() {
    if (this._storage) {
      try {
        const raw = this._storage.getItem(DEMO_STATE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.tables && parsed.seedVersion === Number(this._seedTemplate?.seedVersion || 1)) {
            return parsed;
          }
        }
      } catch { /* fallback to fresh hydration */ }
    }
    const fresh = hydrateSeed(this._seedTemplate, this._baseDate);
    this._saveState(fresh);
    return fresh;
  }

  _saveState(state) {
    if (!this._storage) return;
    try {
      this._storage.setItem(DEMO_STATE_KEY, JSON.stringify(state));
    } catch { /* ignore quota errors */ }
  }

  persist() {
    this._saveState(this.state);
  }

  reset(baseDate = new Date()) {
    this._baseDate = baseDate;
    this.state = hydrateSeed(this._seedTemplate, this._baseDate);
    this.persist();
    return this.state;
  }

  exportTemplate(baseDate = new Date()) {
    return exportSeed(this.state, baseDate);
  }

  getSeedVersion() {
    return Number(this.state?.seedVersion || 1);
  }

  getTable(name) {
    if (!this.state.tables[name]) this.state.tables[name] = [];
    return this.state.tables[name];
  }

  allocateInternalOrderNumber() {
    const cur = Number(this.state.nextInternalOrderNo || 10001);
    this.state.nextInternalOrderNo = cur + 1;
    this.persist();
    return cur;
  }

  from(table) {
    return new DemoQueryBuilder(this, table);
  }

  async rpc(fnName, params = {}) {
    switch (fnName) {
      case 'fin_post_document': return this._rpcPostDocument(params);
      case 'fin_reverse_document': return this._rpcReverseDocument(params);
      case 'fin_reclassify_document': return this._rpcReclassifyDocument(params);
      case 'fin_period_preview': return this._rpcPeriodPreview(params);
      case 'fin_delete_payslip_data': return this._rpcDeletePayslipData(params);
      default:
        return { data: null, error: { code: 'PGRST202', message: `DemoStorage: Unbekannte RPC ${fnName}` } };
    }
  }

  _rpcPostDocument(p) {
    const src = String((p && p.p_source) || '');
    const rawHash = String((p && p.p_raw_hash) || '');
    if (src === 'ember_consumption' || src === 'ember_household' || src === 'ember_waste_551'
      || rawHash.startsWith('ember_cons:') || rawHash.startsWith('ember_hh:') || rawHash.startsWith('ember_w551:')) {
      console.warn('Stash DemoStorage: Eingehender Verbrauchsbeleg aus ember ignoriert/abgelehnt:', src || rawHash);
      return { data: null, error: { code: 'EMBER_CONSUMPTION_BLOCKED', message: 'Verbrauchsbelege aus ember werden in Stash nicht aufwandsrelevant verbucht.' } };
    }
    const docs = this.getTable('fin_documents');
    const itemsTable = this.getTable('fin_document_items');
    const items = Array.isArray(p.p_items) ? p.p_items : [];
    if (items.length < 2) {
      return { data: null, error: { message: 'Mindestens zwei Buchungszeilen erforderlich.' } };
    }
    const sum = items.reduce((s, it) => s + Math.round(Number(it.amount || 0) * 100) / 100, 0);
    if (Math.abs(sum) > 0.005) {
      return { data: null, error: { message: `Beleg ist nicht ausgeglichen (Differenz: ${sum.toFixed(2)}).` } };
    }
    const importHash = p.p_import_hash
      ?? (p.p_source === 'bank_import' && /^[0-9a-f]{64}$/i.test(rawHash) ? rawHash : null);
    if (p.p_raw_hash) {
      const dup = docs.find(d => d.raw_hash === p.p_raw_hash);
      if (dup) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint raw_hash' } };
      }
    }
    if (importHash) {
      const dupImport = docs.find(d => d.import_hash === importHash);
      if (dupImport) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint fin_documents_user_import_hash_uidx' } };
      }
    }

    const docId = makeUuid();
    docs.push({
      id: docId,
      user_id: DEMO_USER_ID,
      doc_date: p.p_doc_date,
      posting_date: p.p_posting_date || p.p_doc_date,
      merchant_id: p.p_merchant_id || null,
      total_amount: Math.round(Math.abs(Number(p.p_total_amount || 0)) * 100) / 100,
      status: p.p_status || 'cleared',
      source: p.p_source || 'manual',
      raw_hash: p.p_raw_hash ?? null,
      import_hash: importHash,
      ember_receipt_id: p.p_ember_receipt_id ?? null,
      notes: p.p_notes ?? null,
      reversed_by_doc_id: null,
      created_at: new Date().toISOString()
    });

    items.forEach((it, idx) => {
      itemsTable.push({
        id: makeUuid(),
        user_id: DEMO_USER_ID,
        document_id: docId,
        line_no: idx + 1,
        account_id: String(it.account_id),
        amount: Math.round(Number(it.amount || 0) * 100) / 100,
        tax_amount: 0,
        description: it.description || '',
        cost_object_id: it.cost_object_id || null,
        accrual_months: Math.max(1, Number(it.accrual_months || 1))
      });
    });

    this.persist();
    return { data: docId, error: null };
  }

  _rpcReverseDocument(p) {
    const docs = this.getTable('fin_documents');
    const itemsTable = this.getTable('fin_document_items');
    const orig = docs.find(d => d.id === p.p_doc_id);
    if (!orig) {
      return { data: null, error: { message: `Beleg ${p.p_doc_id} nicht gefunden.` } };
    }
    if (orig.status === 'reversed' || orig.reversed_by_doc_id || String(orig.doc_type || '').toUpperCase() === 'ST' || orig.reversal_of_key || String(orig.source || '').toLowerCase() === 'reversal') {
      return { data: null, error: { code: 'P0001', message: `Beleg ${p.p_doc_id} wurde bereits storniert oder ist ein Stornobeleg.` } };
    }

    const revId = makeUuid();
    const todayIso = daysAgoToIso(0, this._baseDate);
    docs.push({
      id: revId,
      user_id: DEMO_USER_ID,
      doc_date: todayIso,
      posting_date: todayIso,
      merchant_id: orig.merchant_id,
      total_amount: orig.total_amount,
      status: 'reversed',
      doc_type: 'ST',
      source: 'reversal',
      raw_hash: null,
      dms_ref: null,
      ember_receipt_id: orig.ember_receipt_id,
      notes: null,
      reversed_by_doc_id: null,
      created_at: new Date().toISOString()
    });

    const origItems = itemsTable.filter(it => it.document_id === orig.id);
    for (const it of origItems) {
      itemsTable.push({
        id: makeUuid(),
        user_id: DEMO_USER_ID,
        document_id: revId,
        line_no: it.line_no,
        account_id: it.account_id,
        amount: -Number(it.amount || 0),
        tax_amount: -Number(it.tax_amount || 0),
        description: `STORNO: ${it.description || ''}`,
        cost_object_id: it.cost_object_id || null,
        accrual_months: it.accrual_months || 1
      });
    }

    orig.status = 'reversed';
    orig.reversed_by_doc_id = revId;
    this.persist();
    return { data: revId, error: null };
  }

  _rpcDeletePayslipData(p = {}) {
    const mode = String(p.p_mode || 'all').toLowerCase();
    if (mode !== 'imports_only' && mode !== 'all') {
      return { data: null, error: { message: `Ungültiger Löschmodus: ${mode}` } };
    }
    const reverseManual = mode === 'all' && Boolean(p.p_reverse_linked_manual);
    const payslips = this.getTable('fin_payslips');
    const docs = this.getTable('fin_documents');
    const itemsTable = this.getTable('fin_document_items');
    const linkedIds = new Set(
      payslips.filter(ps => ps && ps.matched_document_id).map(ps => String(ps.matched_document_id))
    );

    let reversedDocs = 0;
    if (reverseManual) {
      const candidates = docs.filter(d => {
        if (!d || d.source !== 'manual' || d.status !== 'open' || d.ember_receipt_id) return false;
        const dItems = itemsTable.filter(it => String(it.document_id) === String(d.id));
        if (dItems.length !== 2) return false;
        const has1900 = dItems.some(it => String(it.account_id) === '1900' && Number(it.amount) > 0);
        const has3000 = dItems.some(it => String(it.account_id) === '3000' && Number(it.amount) < 0);
        if (!has1900 || !has3000) return false;
        const byLink = linkedIds.has(String(d.id));
        const byDesc = dItems.some(it => /^Gehaltsabrechnung\s/i.test(String(it.description || '')));
        return byLink || byDesc;
      });
      for (const d of candidates) {
        const res = this._rpcReverseDocument({ p_doc_id: d.id });
        if (!res.error) reversedDocs += 1;
      }
    }

    const deletedPayslips = payslips.length;
    this.state.tables.fin_payslips = [];
    this.persist();
    return {
      data: {
        mode,
        deleted_payslips: deletedPayslips,
        reversed_docs: reversedDocs
      },
      error: null
    };
  }

  _rpcReclassifyDocument(p) {
    const docs = this.getTable('fin_documents');
    const itemsTable = this.getTable('fin_document_items');
    const orig = docs.find(d => d.id === p.p_orig_doc_id);
    if (!orig) {
      return { data: null, error: { message: `Beleg ${p.p_orig_doc_id} nicht gefunden.` } };
    }
    if (orig.status === 'reversed' || orig.reversed_by_doc_id || String(orig.doc_type || '').toUpperCase() === 'ST' || orig.reversal_of_key || String(orig.source || '').toLowerCase() === 'reversal') {
      return { data: null, error: { code: 'P0001', message: `Beleg ${p.p_orig_doc_id} wurde bereits storniert oder ist ein Stornobeleg.` } };
    }
    const items = Array.isArray(p.p_items) ? p.p_items : [];
    if (items.length < 2) {
      return { data: null, error: { message: 'Mindestens zwei Buchungszeilen erforderlich.' } };
    }
    const sum = items.reduce((s, it) => s + Math.round(Number(it.amount || 0) * 100) / 100, 0);
    if (Math.abs(sum) > 0.005) {
      return { data: null, error: { message: `Beleg ist nicht ausgeglichen (Differenz: ${sum.toFixed(2)}).` } };
    }

    const revRes = this._rpcReverseDocument({ p_doc_id: orig.id });
    if (revRes.error) return revRes;

    const newId = makeUuid();
    const cleanNote = String(p.p_notes || '').trim();
    docs.push({
      id: newId,
      user_id: DEMO_USER_ID,
      doc_date: orig.doc_date,
      posting_date: orig.posting_date,
      merchant_id: orig.merchant_id,
      total_amount: Math.round(Math.abs(Number(p.p_bank_amount || 0)) * 100) / 100,
      status: 'cleared',
      doc_type: (orig.doc_type && String(orig.doc_type).toUpperCase() !== 'ST') ? String(orig.doc_type).toUpperCase() : null,
      source: orig.source,
      raw_hash: `reclass:${orig.id}`,
      ember_receipt_id: orig.ember_receipt_id,
      notes: cleanNote || null,
      reversed_by_doc_id: null,
      created_at: new Date().toISOString()
    });

    items.forEach((it, idx) => {
      itemsTable.push({
        id: makeUuid(),
        user_id: DEMO_USER_ID,
        document_id: newId,
        line_no: idx + 1,
        account_id: String(it.account_id),
        amount: Math.round(Number(it.amount || 0) * 100) / 100,
        tax_amount: 0,
        description: it.description || '',
        cost_object_id: it.cost_object_id || null,
        accrual_months: Math.max(1, Number(it.accrual_months || 1))
      });
    });

    if (orig.source === 'ember_receipt') {
      for (const line of this.getTable('fin_receipt_lines')) {
        if (line.document_id === orig.id) line.document_id = newId;
      }
    }

    this.persist();
    return { data: newId, error: null };
  }

  _rpcPeriodPreview(p) {
    const period = String(p?.p_period || '');
    const [yr, mo] = period.split('-').map(Number);
    if (!yr || !mo) return { data: null, error: { message: 'Ungültige Periode' } };
    const start = `${yr}-${String(mo).padStart(2, '0')}-01`;
    const nextMo = mo === 12 ? 1 : mo + 1;
    const nextYr = mo === 12 ? yr + 1 : yr;
    const end = `${nextYr}-${String(nextMo).padStart(2, '0')}-01`;

    const docs = this.getTable('fin_documents');
    const items = this.getTable('fin_document_items');
    const merchants = this.getTable('fin_merchants');
    const merchantName = id => merchants.find(m => m.id === id)?.name || 'Unbekannt';
    const closing = this.getTable('period_closings').find(c => c.period === period) || null;

    const openEmber = docs
      .filter(d => d.source === 'ember_receipt' && d.status === 'open' && d.posting_date < end)
      .map(d => ({
        id: d.id, doc_date: d.doc_date, posting_date: d.posting_date,
        total_amount: d.total_amount, merchant_name: merchantName(d.merchant_id), notes: d.notes
      }));

    const openBank = docs
      .filter(d => d.source === 'bank_import' && d.status === 'open' && d.posting_date >= start && d.posting_date < end)
      .map(d => ({
        id: d.id, doc_date: d.doc_date, posting_date: d.posting_date,
        total_amount: d.total_amount, merchant_name: merchantName(d.merchant_id), notes: d.notes
      }));

    const items4990 = [];
    for (const d of docs) {
      if (d.status === 'reversed' || d.posting_date < start || d.posting_date >= end) continue;
      for (const it of items) {
        if (it.document_id === d.id && it.account_id === '4990') {
          items4990.push({
            item_id: it.id, document_id: d.id, doc_date: d.doc_date, posting_date: d.posting_date,
            amount: it.amount, description: it.description || '', cost_object_id: it.cost_object_id,
            source: d.source, merchant_id: d.merchant_id, merchant_name: merchantName(d.merchant_id)
          });
        }
      }
    }

    const activeDocIdsBeforeEnd = new Set(docs.filter(d => d.status !== 'reversed' && d.posting_date < end).map(d => d.id));
    const ledger1400 = items
      .filter(it => it.account_id === '1400' && activeDocIdsBeforeEnd.has(it.document_id))
      .reduce((s, it) => s + Number(it.amount || 0), 0);

    const periodDocIds = new Set(docs.filter(d => d.status !== 'reversed' && d.posting_date >= start && d.posting_date < end).map(d => d.id));
    let income = 0;
    let expenses = 0;
    for (const it of items) {
      if (!periodDocIds.has(it.document_id)) continue;
      const acc = String(it.account_id || '');
      if (acc.startsWith('3')) income += -Number(it.amount || 0);
      else if (/^[4-9]/.test(acc)) expenses += Number(it.amount || 0);
    }
    const savings = Math.round((income - expenses) * 100) / 100;
    const savingsRate = income > 0 ? Math.round((savings / income) * 1000) / 10 : 0;

    return {
      data: {
        period,
        closing,
        open_ember: openEmber,
        open_bank: openBank,
        items_4990: items4990,
        materials_active: false,
        top_materials: [],
        materials_value: 0,
        ledger_1400: Math.round(ledger1400 * 100) / 100,
        co2_total_kg: 0,
        co2_offset_kg: 0,
        co2_count: 0,
        income: Math.round(income * 100) / 100,
        expenses: Math.round(expenses * 100) / 100,
        savings,
        savings_rate: savingsRate
      },
      error: null
    };
  }
}
