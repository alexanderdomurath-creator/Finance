// timeline.js – DOM-freie Abfragehelfer für Google-Timeline-Daten aus public.timeline_visits (UMD/CommonJS)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FinTimeline = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SYNC_KEY_STORAGE = 'stash_timeline_sync_key_v1';

  function getTimelineSyncKey() {
    try {
      return typeof localStorage !== 'undefined' ? String(localStorage.getItem(SYNC_KEY_STORAGE) || '').trim() : '';
    } catch (_) {
      return '';
    }
  }

  function setTimelineSyncKey(val) {
    var clean = String(val || '').trim();
    try {
      if (typeof localStorage !== 'undefined') {
        if (!clean) localStorage.removeItem(SYNC_KEY_STORAGE);
        else localStorage.setItem(SYNC_KEY_STORAGE, clean);
      }
    } catch (_) { /* ignore */ }
    return clean;
  }

  function normalizeDate(val) {
    var s = String(val || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  }

  function formatTime(val) {
    var s = String(val || '').trim();
    if (!s) return '';
    if (/^\d{2}:\d{2}/.test(s)) return s.slice(0, 5);
    var isoLocal = s.match(/T(\d{2}:\d{2})/);
    if (isoLocal && !s.endsWith('Z')) return isoLocal[1];
    var ts = Date.parse(s);
    if (Number.isFinite(ts)) {
      return new Date(ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    }
    return s;
  }

  function normalizeVisit(v) {
    if (!v || typeof v !== 'object') return null;
    return {
      start: v.start ? String(v.start) : '',
      end: v.end ? String(v.end) : '',
      startTime: formatTime(v.start),
      endTime: formatTime(v.end),
      durMin: Number.isFinite(Number(v.durMin)) ? Math.round(Number(v.durMin)) : null,
      name: String(v.name || '').trim(),
      type: String(v.type || '').trim(),
      placeId: v.placeId ? String(v.placeId) : '',
      lat: Number.isFinite(Number(v.lat)) ? Number(v.lat) : null,
      lng: Number.isFinite(Number(v.lng)) ? Number(v.lng) : null
    };
  }

  function formatVisitLine(v) {
    var n = v && typeof v === 'object' ? (v.startTime !== undefined ? v : normalizeVisit(v)) : null;
    if (!n) return '';
    var time = n.startTime && n.endTime ? (n.startTime + '–' + n.endTime) : (n.startTime || n.endTime || '');
    var dur = n.durMin !== null ? (' (' + n.durMin + ' min)') : '';
    var label = n.name || n.type || '(unbenannter Ort)';
    var kind = n.type && n.name && n.type.toLowerCase() !== n.name.toLowerCase() ? (' [' + n.type + ']') : '';
    return (time ? time + dur + ': ' : (dur ? dur.trim() + ': ' : '')) + label + kind;
  }

  async function queryTimelineByDate(sb, syncKey, opts) {
    var key = String(syncKey || '').trim();
    if (!key) throw new Error('Kein Timeline sync_key konfiguriert.');
    var o = opts || {};
    var single = normalizeDate(o.date);
    var from = single || normalizeDate(o.fromDate);
    var to = single || normalizeDate(o.toDate);
    if (!from && !to) throw new Error('Bitte mindestens ein Datum (YYYY-MM-DD) angeben.');
    var maxDays = Math.max(1, Math.min(90, Number(o.maxDays) || 60));

    var q = sb.from('timeline_visits')
      .select('date, visits, updated_at')
      .eq('sync_key', key);
    if (from) q = q.gte('date', from);
    if (to) q = q.lte('date', to);
    q = q.order('date', { ascending: true }).limit(maxDays + 1);

    var res = await q;
    if (res.error) throw res.error;
    var rows = Array.isArray(res.data) ? res.data : [];
    var truncated = rows.length > maxDays;
    var sliced = truncated ? rows.slice(0, maxDays) : rows;

    var totalVisits = 0;
    var days = sliced.map(function (row) {
      var visits = (Array.isArray(row.visits) ? row.visits : []).map(normalizeVisit).filter(Boolean);
      totalVisits += visits.length;
      return {
        date: row.date,
        visits: visits,
        updated_at: row.updated_at || null
      };
    });

    return { days: days, totalVisits: totalVisits, truncated: truncated };
  }

  async function searchTimelineByPlace(sb, syncKey, opts) {
    var key = String(syncKey || '').trim();
    if (!key) throw new Error('Kein Timeline sync_key konfiguriert.');
    var o = opts || {};
    var rawQuery = String(o.query || '').trim();
    if (!rawQuery) throw new Error('Bitte einen Suchbegriff für den Ort angeben.');

    var needle = rawQuery.toLowerCase();
    var tokens = needle.split(/\s+/).filter(Boolean);
    var from = normalizeDate(o.fromDate);
    var to = normalizeDate(o.toDate);
    var limit = Math.max(1, Math.min(100, Number(o.limit) || 40));
    var pageSize = 500;
    var maxPages = Math.max(1, Math.min(10, Number(o.maxPages) || 6));

    var matches = [];
    var scannedDays = 0;

    for (var page = 0; page < maxPages; page++) {
      var q = sb.from('timeline_visits')
        .select('date, visits')
        .eq('sync_key', key);
      if (from) q = q.gte('date', from);
      if (to) q = q.lte('date', to);
      q = q.order('date', { ascending: false }).range(page * pageSize, page * pageSize + pageSize - 1);

      var res = await q;
      if (res.error) throw res.error;
      var rows = Array.isArray(res.data) ? res.data : [];
      scannedDays += rows.length;

      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        var visits = Array.isArray(row.visits) ? row.visits : [];
        for (var j = 0; j < visits.length; j++) {
          var v = normalizeVisit(visits[j]);
          if (!v) continue;
          var hay = (v.name + ' ' + v.type).toLowerCase();
          if (hay.indexOf(needle) !== -1 || tokens.every(function (t) { return hay.indexOf(t) !== -1; })) {
            matches.push({
              date: row.date,
              start: v.start,
              end: v.end,
              startTime: v.startTime,
              endTime: v.endTime,
              durMin: v.durMin,
              name: v.name,
              type: v.type,
              placeId: v.placeId,
              lat: v.lat,
              lng: v.lng
            });
          }
        }
      }

      if (rows.length < pageSize) break;
    }

    return {
      query: rawQuery,
      totalMatches: matches.length,
      scannedDays: scannedDays,
      firstDate: matches.length ? matches[matches.length - 1].date : null,
      lastDate: matches.length ? matches[0].date : null,
      truncated: matches.length > limit,
      matches: matches.slice(0, limit)
    };
  }

  return {
    SYNC_KEY_STORAGE: SYNC_KEY_STORAGE,
    getTimelineSyncKey: getTimelineSyncKey,
    setTimelineSyncKey: setTimelineSyncKey,
    normalizeDate: normalizeDate,
    formatTime: formatTime,
    normalizeVisit: normalizeVisit,
    formatVisitLine: formatVisitLine,
    queryTimelineByDate: queryTimelineByDate,
    searchTimelineByPlace: searchTimelineByPlace
  };
});
