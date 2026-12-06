// js/sensor-core.js - Ring buffer, downsampler, threshold debounce, and offline evaluator (UMD)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./sensor-config.js'));
  } else {
    root.LumenSensorCore = factory(root.LumenSensorConfig);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Config) {

  function downsampleSeries(tsArr, valArr, targetCount) {
    const n = tsArr.length;
    if (!targetCount || n <= targetCount || targetCount < 3) {
      return { ts: Array.from(tsArr), val: Array.from(valArr) };
    }
    const outTs = [tsArr[0]];
    const outVal = [valArr[0]];
    const bucketSize = (n - 2) / (targetCount - 2);
    for (let i = 0; i < targetCount - 2; i++) {
      const start = Math.floor(i * bucketSize) + 1;
      const end = Math.min(n - 1, Math.floor((i + 1) * bucketSize) + 1);
      let sumT = 0;
      let sumV = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sumT += tsArr[j];
        sumV += valArr[j];
        count++;
      }
      if (count > 0) {
        outTs.push(Math.round(sumT / count));
        outVal.push(Math.round((sumV / count) * 1000) / 1000);
      }
    }
    outTs.push(tsArr[n - 1]);
    outVal.push(valArr[n - 1]);
    return { ts: outTs, val: outVal };
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371e3;
    const p1 = (lat1 * Math.PI) / 180;
    const p2 = (lat2 * Math.PI) / 180;
    const dp = ((lat2 - lat1) * Math.PI) / 180;
    const dl = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  }

  function evaluateInstantSeverity(channel, value, thresholds) {
    const t = thresholds[channel];
    if (!t || typeof value !== 'number' || !Number.isFinite(value)) return 'ok';
    if (t.critHigh !== undefined && (t.critInclusive ? value >= t.critHigh : value > t.critHigh)) return 'critical';
    if (t.critLow !== undefined && value < t.critLow) return 'critical';
    if (t.warnHigh !== undefined && value > t.warnHigh) return 'warning';
    if (t.warnLow !== undefined && value < t.warnLow) return 'warning';
    return 'ok';
  }

  class TelemetryStore {
    constructor(opts) {
      const o = opts || {};
      this.capacity = o.capacity || 17280; // 24h at 5s intervals
      this.thresholds = Config.getEffectiveThresholds(o.thresholdOverrides);
      this.stations = {};
      this.events = [];
    }

    setThresholds(overrides) {
      this.thresholds = Config.getEffectiveThresholds(overrides);
    }

    _ensureStation(stationId) {
      if (!this.stations[stationId]) {
        this.stations[stationId] = {
          buffers: {},
          latest: {},
          alertState: {},
          lastLiveAtSec: 0,
          inFallback: stationId !== Config.PHYSICAL_STATION_ID,
          lastSource: null,
          geofenceOutside: false,
          geofenceStreak: 0
        };
      }
      return this.stations[stationId];
    }

    _pushPoint(st, channel, ts, value) {
      if (!st.buffers[channel]) {
        st.buffers[channel] = { ts: [], val: [] };
      }
      const b = st.buffers[channel];
      b.ts.push(ts);
      b.val.push(value);
      if (b.ts.length > this.capacity) {
        b.ts.shift();
        b.val.shift();
      }
      st.latest[channel] = { ts, value };
    }

    _updateAlertState(stationId, st, channel, ts, value) {
      const raw = evaluateInstantSeverity(channel, value, this.thresholds);
      const t = this.thresholds[channel] || {};
      if (!st.alertState[channel]) {
        st.alertState[channel] = { active: 'ok', badStreak: 0, goodStreak: 0, pendingLevel: 'ok' };
      }
      const a = st.alertState[channel];
      const isOverHigh = (t.warnHigh !== undefined && value > t.warnHigh) || (t.critHigh !== undefined && value > t.critHigh);
      const immediate =
        (channel === 'pack_temp' && raw === 'critical') ||
        (channel === 'pack_v' && t.immediateHigh && isOverHigh);

      if (raw === 'ok') {
        a.badStreak = 0;
        if (a.active !== 'ok') {
          a.goodStreak++;
          if (a.goodStreak >= 3) {
            const prev = a.active;
            a.active = 'ok';
            a.goodStreak = 0;
            this._recordEvent(ts, stationId, 'alert_cleared', channel, `Cleared ${prev} on ${channel}`);
          }
        }
      } else {
        a.goodStreak = 0;
        a.badStreak++;
        a.pendingLevel = raw;
        if (immediate || a.badStreak >= 3) {
          if (a.active !== raw) {
            a.active = raw;
            this._recordEvent(ts, stationId, 'alert_raised', channel, `${raw.toUpperCase()} on ${channel}: ${value}`);
          }
        }
      }
    }

    _recordEvent(ts, stationId, type, channel, detail) {
      this.events.unshift({ ts, station_id: stationId, type, channel, detail });
      if (this.events.length > 200) this.events.length = 200;
    }

    _updateDerivedPower(stationId, st, ts, vKey, iKey, wKey) {
      const v = st.latest[vKey];
      const cur = st.latest[iKey];
      if (v && cur && (v.ts === ts || cur.ts === ts)) {
        const w = Math.round(v.value * cur.value * 100) / 100;
        this._pushPoint(st, wKey, ts, w);
        this._updateAlertState(stationId, st, wKey, ts, w);
      }
    }

    pushReadings(rows, opts) {
      if (!Array.isArray(rows) || !rows.length) return;
      const isLive = !!(opts && opts.isLive);
      const byStation = {};
      rows.forEach(r => {
        if (!r || !r.station_id || !r.channel) return;
        const st = this._ensureStation(r.station_id);
        const ts = typeof r.ts === 'number' ? r.ts : Math.floor(new Date(r.ts).getTime() / 1000);
        if (isLive && ts > st.lastLiveAtSec) {
          st.lastLiveAtSec = ts;
          st.inFallback = false;
        }
        this._pushPoint(st, r.channel, ts, r.value);
        if (typeof r.value === 'number') {
          this._updateAlertState(r.station_id, st, r.channel, ts, r.value);
        }
        if (r.channel === 'source' && st.lastSource && st.lastSource !== r.value) {
          this._recordEvent(ts, r.station_id, 'source_change', 'source', `Source switched ${st.lastSource} -> ${r.value}`);
        }
        if (r.channel === 'source') st.lastSource = r.value;
        if (r.channel === 'lock' || r.channel === 'rfid_last') {
          this._recordEvent(ts, r.station_id, r.channel, r.channel, `${r.channel}: ${r.value}`);
        }
        byStation[r.station_id] = ts;
      });

      // Compute derived channels (solar_w, pack_w, battery_pct) per updated station
      Object.keys(byStation).forEach(stationId => {
        const st = this.stations[stationId];
        const ts = byStation[stationId];
        this._updateDerivedPower(stationId, st, ts, 'solar_v', 'solar_i', 'solar_w');
        this._updateDerivedPower(stationId, st, ts, 'pack_v', 'pack_i', 'pack_w');
        const pv = st.latest.pack_v;
        const pi = st.latest.pack_i;
        if (pv && pv.ts === ts) {
          const pvBuf = st.buffers.pack_v ? st.buffers.pack_v.val.slice(-6) : [pv.value];
          const curPi = pi ? pi.value : 0;
          const est = Config.computeBatteryEstimate(pvBuf, curPi);
          st.batteryMeta = est;
          this._pushPoint(st, 'battery_pct', ts, est.pct);
          this._updateAlertState(stationId, st, 'battery_pct', ts, est.pct);
        }

        // Geofence status with HDOP > 5 ignore & 3-fix hysteresis (display/events)
        const latR = st.latest.tracker_lat;
        const lonR = st.latest.tracker_lon;
        const hdopR = st.latest.tracker_hdop;
        if (latR && lonR && (latR.ts === ts || lonR.ts === ts)) {
          const hdopVal = hdopR ? hdopR.value : 1.0;
          if (hdopVal <= 5) {
            const gf = Config.CAMPUS_GEOFENCE;
            const distM = haversineMeters(latR.value, lonR.value, gf.lat, gf.lon);
            st.trackerDistM = distM;
            const isOut = distM > gf.radiusM;
            if (isOut !== st.geofenceOutside) {
              st.geofenceStreak++;
              if (st.geofenceStreak >= 3) {
                st.geofenceOutside = isOut;
                st.geofenceStreak = 0;
                this._recordEvent(
                  ts,
                  stationId,
                  isOut ? 'geofence_outside' : 'geofence_inside',
                  'tracker_lat',
                  isOut ? `Tracker outside 650m geofence (${distM}m)` : `Tracker returned inside geofence (${distM}m)`
                );
              }
            } else {
              st.geofenceStreak = 0;
            }
          }
        }
      });
    }

    getSeries(stationId, channel, windowSec, nowSec, maxPoints) {
      const st = this.stations[stationId];
      if (!st || !st.buffers[channel]) return { ts: [], val: [] };
      const b = st.buffers[channel];
      const end = nowSec || (b.ts.length ? b.ts[b.ts.length - 1] : Math.floor(Date.now() / 1000));
      const start = end - (windowSec || 300);
      const ts = [];
      const val = [];
      for (let i = 0; i < b.ts.length; i++) {
        if (b.ts[i] >= start && b.ts[i] <= end) {
          ts.push(b.ts[i]);
          val.push(b.val[i]);
        }
      }
      if (maxPoints && ts.length > maxPoints) {
        return downsampleSeries(ts, val, maxPoints);
      }
      return { ts, val };
    }

    getChannelStatus(stationId, channel, nowSec) {
      const st = this.stations[stationId];
      if (!st || !st.latest[channel]) return 'offline';
      const now = nowSec !== undefined ? nowSec : Math.floor(Date.now() / 1000);
      if (now - st.latest[channel].ts > Config.OFFLINE_TIMEOUT_SEC) {
        return 'offline';
      }
      const a = st.alertState[channel];
      return a ? a.active : 'ok';
    }

    shouldFallback(stationId, nowSec, isLiveMode) {
      if (!isLiveMode || stationId !== Config.PHYSICAL_STATION_ID) return false;
      const st = this.stations[stationId];
      if (!st || !st.lastLiveAtSec) return true;
      const now = nowSec !== undefined ? nowSec : Math.floor(Date.now() / 1000);
      return (now - st.lastLiveAtSec) >= Config.FALLBACK_TIMEOUT_SEC;
    }

    getOpenAlerts(stationId, nowSec) {
      const alerts = [];
      Config.CHANNELS.forEach(c => {
        if (c.isEvent) return;
        const status = this.getChannelStatus(stationId, c.id, nowSec);
        if (c.optional && !(this.stations[stationId] && this.stations[stationId].latest[c.id])) return;
        if (status === 'warning' || status === 'critical' || status === 'offline') {
          alerts.push({ channel: c.id, label: c.label, status, sensorErrorOnly: !!c.sensorErrorOnly });
        }
      });
      return alerts;
    }
  }

  return {
    TelemetryStore,
    downsampleSeries,
    evaluateInstantSeverity
  };
}));
