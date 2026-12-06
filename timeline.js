// timeline.js – DOM-freie Abfragehelfer für Google-Timeline-Daten aus public.timeline_visits (UMD/CommonJS)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FinTimeline = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SYNC_KEY_STORAGE = 'stash_timeline_sync_key_v1';
  var GEO_CACHE_STORAGE = 'stash_geo_cache_v1';
  var geoMemCache = null;

  function loadGeoCache() {
    if (geoMemCache) return geoMemCache;
    geoMemCache = {};
    try {
      if (typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem(GEO_CACHE_STORAGE);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') geoMemCache = parsed;
        }
      }
    } catch (_) { /* ignore */ }
    return geoMemCache;
  }

  function saveGeoCache(cache) {
    try {
      if (typeof localStorage === 'undefined') return;
      var keys = Object.keys(cache);
      if (keys.length > 500) {
        var trimmed = {};
        for (var i = keys.length - 500; i < keys.length; i++) trimmed[keys[i]] = cache[keys[i]];
        geoMemCache = trimmed;
        cache = trimmed;
      }
      localStorage.setItem(GEO_CACHE_STORAGE, JSON.stringify(cache));
    } catch (_) { /* ignore */ }
  }

  function coordKey(lat, lng) {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return '';
    return Number(lat).toFixed(4) + ',' + Number(lng).toFixed(4);
  }

  function getCachedAddress(lat, lng) {
    var k = coordKey(lat, lng);
    if (!k) return '';
    var cache = loadGeoCache();
    return typeof cache[k] === 'string' ? cache[k] : '';
  }

  function formatNominatimAddress(data) {
    if (!data || typeof data !== 'object') return '';
    var a = data.address || {};
    var street = [a.road || a.pedestrian || a.footway || a.path || '', a.house_number || ''].filter(Boolean).join(' ');
    var city = a.city || a.town || a.village || a.municipality || a.county || '';
    var district = a.suburb || a.city_district || a.neighbourhood || '';
    var poi = data.name && data.name !== street && data.name !== city ? String(data.name).trim() : '';
    var parts = [];
    if (poi) parts.push(poi);
    if (street) parts.push(street);
    if (city) parts.push(district && district !== city && !street ? district + ', ' + city : city);
    else if (district) parts.push(district);
    if (parts.length) return parts.join(', ');
    return String(data.display_name || '').split(',').slice(0, 3).map(function (s) { return s.trim(); }).filter(Boolean).join(', ');
  }

  function formatBigDataCloudAddress(data) {
    if (!data || typeof data !== 'object') return '';
    var parts = [];
    if (data.locality) parts.push(data.locality);
    if (data.city && data.city !== data.locality) parts.push(data.city);
    if (!parts.length && data.principalSubdivision) parts.push(data.principalSubdivision);
    return parts.join(', ');
  }

  async function reverseGeocode(lat, lng, fetchFn) {
    var key = coordKey(lat, lng);
    if (!key) return '';
    var cache = loadGeoCache();
    if (typeof cache[key] === 'string' && cache[key]) return cache[key];

    var doFetch = fetchFn || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) return '';

    var addr = '';
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 4500) : null;
    try {
      var url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=' +
        encodeURIComponent(String(lat)) + '&lon=' + encodeURIComponent(String(lng)) +
        '&zoom=18&addressdetails=1&accept-language=de';
      var res = await doFetch(url, ctrl ? { signal: ctrl.signal, headers: { Accept: 'application/json' } } : { headers: { Accept: 'application/json' } });
      if (res && res.ok) {
        var json = await res.json();
        addr = formatNominatimAddress(json);
      }
    } catch (_) { /* fallback below */ } finally {
      if (timer) clearTimeout(timer);
    }

    if (!addr) {
      var ctrl2 = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer2 = ctrl2 ? setTimeout(function () { ctrl2.abort(); }, 4000) : null;
      try {
        var url2 = 'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' +
          encodeURIComponent(String(lat)) + '&longitude=' + encodeURIComponent(String(lng)) +
          '&localityLanguage=de';
        var res2 = await doFetch(url2, ctrl2 ? { signal: ctrl2.signal } : {});
        if (res2 && res2.ok) {
          var json2 = await res2.json();
          addr = formatBigDataCloudAddress(json2);
        }
      } catch (_) { /* ignore */ } finally {
        if (timer2) clearTimeout(timer2);
      }
    }

    if (addr) {
      cache[key] = addr;
      saveGeoCache(cache);
    }
    return addr;
  }

  async function enrichVisitsWithAddresses(visits, opts) {
    var list = Array.isArray(visits) ? visits : [];
    var o = opts || {};
    var maxLookups = Math.max(0, Math.min(25, o.maxLookups !== undefined ? Number(o.maxLookups) : 15));
    var doFetch = o.fetchFn || (typeof fetch === 'function' ? fetch : null);
    var seenUncached = {};
    var lookups = 0;

    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (!v || v.lat === null || v.lng === null) continue;
      if (v.address) continue;
      var cached = getCachedAddress(v.lat, v.lng);
      if (cached) {
        v.address = cached;
        continue;
      }
      var k = coordKey(v.lat, v.lng);
      if (!k || !doFetch) continue;
      if (!seenUncached[k]) {
        if (lookups >= maxLookups) continue;
        seenUncached[k] = true;
        if (lookups > 0 && !o.fetchFn) {
          await new Promise(function (r) { setTimeout(r, 150); });
        }
        lookups++;
        var addr = await reverseGeocode(v.lat, v.lng, doFetch);
        if (addr) v.address = addr;
      } else {
        var resolved = getCachedAddress(v.lat, v.lng);
        if (resolved) v.address = resolved;
      }
    }
    return list;
  }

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
    var allVisits = [];
    var days = sliced.map(function (row) {
      var visits = (Array.isArray(row.visits) ? row.visits : []).map(normalizeVisit).filter(Boolean);
      totalVisits += visits.length;
      for (var i = 0; i < visits.length; i++) allVisits.push(visits[i]);
      return {
        date: row.date,
        visits: visits,
        updated_at: row.updated_at || null
      };
    });

    if (o.resolveAddresses !== false && allVisits.length) {
      await enrichVisitsWithAddresses(allVisits, { fetchFn: o.fetchFn, maxLookups: o.maxLookups });
    }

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
          var cachedAddr = getCachedAddress(v.lat, v.lng);
          var hay = (v.name + ' ' + v.type + ' ' + cachedAddr).toLowerCase();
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
              address: cachedAddr || '',
              placeId: v.placeId,
              lat: v.lat,
              lng: v.lng
            });
          }
        }
      }

      if (rows.length < pageSize) break;
    }

    var slicedMatches = matches.slice(0, limit);
    if (o.resolveAddresses !== false && slicedMatches.length) {
      await enrichVisitsWithAddresses(slicedMatches, { fetchFn: o.fetchFn, maxLookups: o.maxLookups });
    }

    return {
      query: rawQuery,
      totalMatches: matches.length,
      scannedDays: scannedDays,
      firstDate: matches.length ? matches[matches.length - 1].date : null,
      lastDate: matches.length ? matches[0].date : null,
      truncated: matches.length > limit,
      matches: slicedMatches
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
    reverseGeocode: reverseGeocode,
    enrichVisitsWithAddresses: enrichVisitsWithAddresses,
    queryTimelineByDate: queryTimelineByDate,
    searchTimelineByPlace: searchTimelineByPlace
  };
});
