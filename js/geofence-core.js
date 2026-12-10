// js/geofence-core.js - Pure DOM-free geofence status, Haversine, debounce, and simulator (UMD)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LumenGeofenceCore = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // Matches GEO_fencing_esp32/src/config.h
  const KIOSK_LAT = 12.923454;
  const KIOSK_LON = 77.501199;
  const ZONE_RADIUS_M = 1.0;
  const OFFLINE_TIMEOUT_MS = 30000;
  const DEFAULT_DEBOUNCE_COUNT = 3;

  function haversineMeters(lat1, lon1, lat2, lon2) {
    if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
    const R = 6371e3;
    const p1 = (Number(lat1) * Math.PI) / 180;
    const p2 = (Number(lat2) * Math.PI) / 180;
    const dp = ((Number(lat2) - Number(lat1)) * Math.PI) / 180;
    const dl = ((Number(lon2) - Number(lon1)) * Math.PI) / 180;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  }

  function parseReportTimeMs(report) {
    const raw = (report && (report.created_at || report.fix_time)) || 0;
    if (typeof raw === 'number') return raw;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
  }

  function deriveBankStatus(report, nowMs, opts) {
    const cfg = opts || {};
    const kioskLat = cfg.kioskLat !== undefined ? cfg.kioskLat : KIOSK_LAT;
    const kioskLon = cfg.kioskLon !== undefined ? cfg.kioskLon : KIOSK_LON;
    const radiusM = cfg.zoneRadiusM !== undefined ? cfg.zoneRadiusM : ZONE_RADIUS_M;
    const offlineMs = cfg.offlineTimeoutMs !== undefined ? cfg.offlineTimeoutMs : OFFLINE_TIMEOUT_MS;
    const now = nowMs !== undefined ? nowMs : Date.now();

    if (!report) {
      return { status: 'OFFLINE', distanceM: null, ageSec: null, clientInZone: null, mismatch: false };
    }

    const reportMs = parseReportTimeMs(report);
    const ageMs = Math.max(0, now - reportMs);
    const ageSec = Math.floor(ageMs / 1000);

    if (ageMs > offlineMs) {
      const hasCoords = typeof report.lat === 'number' && typeof report.lon === 'number' && Number.isFinite(report.lat) && Number.isFinite(report.lon);
      const dist = hasCoords ? haversineMeters(kioskLat, kioskLon, report.lat, report.lon) : null;
      return { status: 'OFFLINE', distanceM: dist, ageSec, clientInZone: null, mismatch: false };
    }

    const hasCoords = typeof report.lat === 'number' && typeof report.lon === 'number' && Number.isFinite(report.lat) && Number.isFinite(report.lon);
    if (report.has_fix === false || !hasCoords) {
      return { status: 'NO FIX', distanceM: null, ageSec, clientInZone: null, mismatch: false };
    }

    const distanceM = haversineMeters(kioskLat, kioskLon, report.lat, report.lon);
    const clientInZone = distanceM <= radiusM;
    const deviceInZone = !!report.in_zone;
    const status = deviceInZone ? 'INSIDE' : 'OUTSIDE';
    const mismatch = clientInZone !== deviceInZone;

    return { status, distanceM, ageSec, clientInZone, mismatch };
  }

  class GeofenceStore {
    constructor(opts) {
      const o = opts || {};
      this.kioskLat = o.kioskLat !== undefined ? o.kioskLat : KIOSK_LAT;
      this.kioskLon = o.kioskLon !== undefined ? o.kioskLon : KIOSK_LON;
      this.zoneRadiusM = o.zoneRadiusM !== undefined ? o.zoneRadiusM : ZONE_RADIUS_M;
      this.offlineTimeoutMs = o.offlineTimeoutMs !== undefined ? o.offlineTimeoutMs : OFFLINE_TIMEOUT_MS;
      this.debounceCount = o.debounceCount || DEFAULT_DEBOUNCE_COUNT;
      this.maxHistory = o.maxHistory || 50;
      this.maxTrail = o.maxTrail || 12;

      this.history = {};
      this.latest = {};
      this.outsideStreak = {};
      this.alertActive = {};
      this.alerts = [];
      this._alertSeq = 1;
    }

    clear() {
      this.history = {};
      this.latest = {};
      this.outsideStreak = {};
      this.alertActive = {};
      this.alerts = [];
      this._alertSeq = 1;
    }

    setZoneCenter(lat, lon) {
      if (typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) {
        this.kioskLat = lat;
        this.kioskLon = lon;
      }
    }

    ingest(rows) {
      const list = Array.isArray(rows) ? rows : [rows];
      const newAlerts = [];
      list.forEach(r => {
        if (!r || !r.bank_id) return;
        const id = String(r.bank_id);
        if (!this.history[id]) this.history[id] = [];
        const hist = this.history[id];
        const tsKey = r.created_at || r.fix_time || null;
        if (tsKey && hist.some(existing => (existing.created_at || existing.fix_time) === tsKey)) {
          return;
        }
        hist.push(r);
        if (hist.length > this.maxHistory) hist.shift();
        this.latest[id] = r;

        const hasCoords = typeof r.lat === 'number' && typeof r.lon === 'number' && Number.isFinite(r.lat) && Number.isFinite(r.lon);
        const isOutsideFix = r.has_fix !== false && hasCoords && r.in_zone === false;
        if (isOutsideFix) {
          this.outsideStreak[id] = (this.outsideStreak[id] || 0) + 1;
          if (this.outsideStreak[id] >= this.debounceCount && !this.alertActive[id]) {
            this.alertActive[id] = true;
            const alert = {
              id: `gf-alert-${this._alertSeq++}`,
              bank_id: id,
              ts: r.created_at || r.fix_time || new Date().toISOString(),
              lat: r.lat,
              lon: r.lon,
              acknowledged: false
            };
            this.alerts.unshift(alert);
            newAlerts.push(alert);
          }
        } else if (r.has_fix !== false && hasCoords && r.in_zone === true) {
          this.outsideStreak[id] = 0;
          this.alertActive[id] = false;
        }
      });
      return { newAlerts };
    }

    getBankList(nowMs) {
      const now = nowMs !== undefined ? nowMs : Date.now();
      return Object.keys(this.latest)
        .sort()
        .map(bankId => {
          const r = this.latest[bankId];
          const derived = deriveBankStatus(r, now, {
            kioskLat: this.kioskLat,
            kioskLon: this.kioskLon,
            zoneRadiusM: this.zoneRadiusM,
            offlineTimeoutMs: this.offlineTimeoutMs
          });
          return {
            bank_id: bankId,
            report: r,
            status: derived.status,
            distanceM: derived.distanceM,
            ageSec: derived.ageSec,
            clientInZone: derived.clientInZone,
            mismatch: derived.mismatch,
            satellites: r.satellites !== undefined ? r.satellites : null,
            lat: r.lat,
            lon: r.lon
          };
        });
    }

    getBankHistory(bankId) {
      return (this.history[bankId] || []).slice().reverse();
    }

    getBankTrail(bankId) {
      return (this.history[bankId] || [])
        .filter(r => r.has_fix !== false && typeof r.lat === 'number' && typeof r.lon === 'number')
        .slice(-this.maxTrail)
        .map(r => [r.lat, r.lon]);
    }

    getAlerts() {
      return this.alerts.slice();
    }

    acknowledgeAlert(alertId) {
      const a = this.alerts.find(x => x.id === alertId);
      if (a) a.acknowledged = true;
    }

    clearAlert(alertId) {
      this.alerts = this.alerts.filter(x => x.id !== alertId);
    }
  }

  class GeofenceSimulator {
    constructor(opts) {
      const o = opts || {};
      this.kioskLat = o.kioskLat !== undefined ? o.kioskLat : KIOSK_LAT;
      this.kioskLon = o.kioskLon !== undefined ? o.kioskLon : KIOSK_LON;
      this.zoneRadiusM = o.zoneRadiusM !== undefined ? o.zoneRadiusM : ZONE_RADIUS_M;
      this._tick = 0;
    }

    setZoneCenter(lat, lon) {
      if (typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) {
        this.kioskLat = lat;
        this.kioskLon = lon;
      }
    }

    step(nowMs) {
      this._tick++;
      const tsIso = new Date(nowMs || Date.now()).toISOString();
      const angle = (this._tick * 0.35) % (Math.PI * 2);

      // BANK_001: stays inside zone
      const b1Lat = this.kioskLat + Math.sin(angle) * 0.000001;
      const b1Lon = this.kioskLon + Math.cos(angle) * 0.000001;

      // BANK_002: walks out of zone and back in
      const walkFactor = Math.sin(this._tick * 0.25);
      const b2Offset = walkFactor > 0 ? 0.0022 * walkFactor : 0;
      const b2Lat = this.kioskLat + b2Offset;
      const b2Lon = this.kioskLon + b2Offset * 0.5;
      const b2InZone = b2Offset === 0;

      // BANK_003: occasional NO FIX, otherwise near boundary
      const b3HasFix = this._tick % 7 !== 0;

      return [
        {
          bank_id: 'BANK_001',
          lat: Number(b1Lat.toFixed(6)),
          lon: Number(b1Lon.toFixed(6)),
          in_zone: true,
          has_fix: true,
          satellites: 8,
          fix_time: tsIso,
          created_at: tsIso
        },
        {
          bank_id: 'BANK_002',
          lat: Number(b2Lat.toFixed(6)),
          lon: Number(b2Lon.toFixed(6)),
          in_zone: b2InZone,
          has_fix: true,
          satellites: 7,
          fix_time: tsIso,
          created_at: tsIso
        },
        {
          bank_id: 'BANK_003',
          lat: b3HasFix ? Number((this.kioskLat + 0.0004).toFixed(6)) : null,
          lon: b3HasFix ? Number((this.kioskLon - 0.0003).toFixed(6)) : null,
          in_zone: b3HasFix ? false : false,
          has_fix: b3HasFix,
          satellites: b3HasFix ? 5 : 0,
          fix_time: b3HasFix ? tsIso : null,
          created_at: tsIso
        }
      ];
    }
  }

  return {
    KIOSK_LAT,
    KIOSK_LON,
    ZONE_RADIUS_M,
    OFFLINE_TIMEOUT_MS,
    DEFAULT_DEBOUNCE_COUNT,
    haversineMeters,
    deriveBankStatus,
    GeofenceStore,
    GeofenceSimulator
  };
}));
