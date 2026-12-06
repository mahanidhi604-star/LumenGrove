// js/sensor-config.js - Shared sensor configuration, 4S SoC estimator, and scenario simulator (UMD)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LumenSensorConfig = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const PHYSICAL_STATION_ID = 'library';
  // TODO: Confirm real AC/grid charger current rating from the charger label.
  const GRID_CHARGER_RATED_A = 2.0;
  const SAMPLE_INTERVAL_SEC = 5;
  const OFFLINE_TIMEOUT_SEC = SAMPLE_INTERVAL_SEC * 3; // 15 s
  const FALLBACK_TIMEOUT_SEC = 15;
  const CAMPUS_GEOFENCE = { lat: 12.9237, lon: 77.4987, radiusM: 650 };

  const SOC_CURVE_4S = [
    [12.0, 0],
    [13.2, 5],
    [14.0, 15],
    [14.4, 30],
    [14.8, 50],
    [15.2, 62],
    [15.6, 75],
    [16.0, 86],
    [16.4, 94],
    [16.8, 100]
  ];

  const CHANNELS = [
    { id: 'solar_v', i18nKey: 'ch_solar_v', label: 'Solar Charger Voltage', unit: 'V', source: 'INA3221 CH1', min: 0, max: 18, graph: true },
    { id: 'solar_i', i18nKey: 'ch_solar_i', label: 'Solar Charger Current', unit: 'A', source: 'INA3221 CH1', min: 0, max: 1.2, graph: true, sensorErrorOnly: true },
    { id: 'solar_w', i18nKey: 'ch_solar_w', label: 'Solar Power', unit: 'W', source: 'Derived (V×I)', min: 0, max: 16, graph: true, derived: true, sensorErrorOnly: true },
    { id: 'pack_v', i18nKey: 'ch_pack_v', label: 'Pack Voltage (4S)', unit: 'V', source: 'INA3221 CH2', min: 11.5, max: 17.5, graph: true },
    { id: 'pack_i', i18nKey: 'ch_pack_i', label: 'Pack Load Current', unit: 'A', source: 'INA3221 CH2', min: 0, max: 3.3, graph: true },
    { id: 'pack_w', i18nKey: 'ch_pack_w', label: 'Pack Power', unit: 'W', source: 'Derived (V×I)', min: 0, max: 55, graph: true, derived: true },
    { id: 'battery_pct', i18nKey: 'ch_battery_pct', label: 'Battery SoC (approx)', unit: '%', source: 'Est. 4S curve', min: 0, max: 100, graph: true, derived: true, approx: true },
    { id: 'grid_i', i18nKey: 'ch_grid_i', label: 'Grid Charger Current', unit: 'A', source: 'INA3221 CH3', min: 0, max: 2.5, graph: true, optional: true },
    { id: 'pack_temp', i18nKey: 'ch_pack_temp', label: 'Pack Temperature', unit: '°C', source: 'DS18B20', min: 0, max: 65, graph: true },
    { id: 'panel_temp', i18nKey: 'ch_panel_temp', label: 'Panel Temperature', unit: '°C', source: 'Extra sensor', min: 0, max: 90, graph: true, optional: true },
    { id: 'wifi_rssi', i18nKey: 'ch_wifi_rssi', label: 'Wi-Fi RSSI', unit: 'dBm', source: 'ESP32', min: -95, max: -25, graph: true },
    { id: 'tracker_batt', i18nKey: 'ch_tracker_batt', label: 'Tracker Battery', unit: '%', source: 'GPS tracker', min: 0, max: 100, graph: true },
    { id: 'tracker_hdop', i18nKey: 'ch_tracker_hdop', label: 'Tracker HDOP', unit: '', source: 'GPS tracker', min: 0, max: 12, graph: true },
    { id: 'source', i18nKey: 'ch_source', label: 'Power Source', unit: '', source: 'Relay state', graph: false, isEvent: true },
    { id: 'lock', i18nKey: 'ch_lock', label: 'Bay Lock', unit: '', source: 'Relay CH2', graph: false, isEvent: true },
    { id: 'rfid_last', i18nKey: 'ch_rfid_last', label: 'Last RFID Tag', unit: '', source: 'RC522', graph: false, isEvent: true }
  ];

  const BASE_THRESHOLDS = {
    solar_v: { warnHigh: 16.9, critHigh: 17.1 },
    solar_i: { warnHigh: 0.85, critHigh: 1.0, sensorErrorOnly: true },
    solar_w: { warnHigh: 11.0, critHigh: 13.0, sensorErrorOnly: true },
    pack_v: { warnLow: 12.8, warnHigh: 16.9, critLow: 12.2, critHigh: 17.1, immediateHigh: true },
    pack_i: { warnHigh: 2.6, critHigh: 3.0, critInclusive: true },
    pack_w: { warnHigh: 40.0, critHigh: 48.0 },
    battery_pct: { warnLow: 20, critLow: 10 },
    pack_temp: { warnLow: 10, warnHigh: 45, critLow: 5, critHigh: 55, immediateCrit: true },
    panel_temp: { warnHigh: 75, critHigh: 85 },
    wifi_rssi: { warnLow: -80, critLow: -88 },
    tracker_batt: { warnLow: 25, critLow: 12 },
    tracker_hdop: { warnHigh: 5, critHigh: 10 }
  };

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function getEffectiveThresholds(overrides) {
    const opts = overrides || {};
    const ratedA = Number(opts.gridChargerRatedA) > 0 ? Number(opts.gridChargerRatedA) : GRID_CHARGER_RATED_A;
    const out = {};
    Object.keys(BASE_THRESHOLDS).forEach(k => {
      out[k] = Object.assign({}, BASE_THRESHOLDS[k], (opts.channels && opts.channels[k]) || {});
    });
    out.grid_i = Object.assign(
      {
        warnHigh: round2(ratedA * 0.85),
        critHigh: round2(ratedA * 1.0)
      },
      (opts.channels && opts.channels.grid_i) || {}
    );
    return out;
  }

  function estimateBatteryPct(packV) {
    const v = Number(packV);
    if (!Number.isFinite(v)) return 0;
    if (v <= SOC_CURVE_4S[0][0]) return SOC_CURVE_4S[0][1];
    const last = SOC_CURVE_4S[SOC_CURVE_4S.length - 1];
    if (v >= last[0]) return last[1];
    for (let i = 0; i < SOC_CURVE_4S.length - 1; i++) {
      const [v0, p0] = SOC_CURVE_4S[i];
      const [v1, p1] = SOC_CURVE_4S[i + 1];
      if (v >= v0 && v <= v1) {
        const frac = (v - v0) / (v1 - v0);
        return round2(p0 + frac * (p1 - p0));
      }
    }
    return 0;
  }

  function median(nums) {
    if (!nums || !nums.length) return 0;
    const sorted = nums.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  function computeBatteryEstimate(recentPackV, currentPackI) {
    const medV = median(recentPackV);
    const pct = Math.round(estimateBatteryPct(medV));
    const underLoadOrCharge = Math.abs(Number(currentPackI) || 0) > 0.3;
    return {
      pct,
      medianPackV: round2(medV),
      approxLabel: 'approx',
      underLoadOrCharge,
      displayText: `${underLoadOrCharge ? '~' : ''}${pct}% (approx)`
    };
  }

  class LumenSimulator {
    constructor(opts) {
      const o = opts || {};
      this._seed = Number(o.seed) || 1;
      this._scenarios = {};
      this._tickCount = 0;
    }

    _rand() {
      this._seed = (this._seed * 1664525 + 1013904223) % 4294967296;
      return this._seed / 4294967296;
    }

    triggerScenario(stationId, scenario) {
      if (!scenario || scenario === 'normal') {
        delete this._scenarios[stationId];
      } else {
        this._scenarios[stationId] = scenario;
      }
    }

    getScenario(stationId) {
      return this._scenarios[stationId] || 'normal';
    }

    step(stationId, tsSec) {
      this._tickCount++;
      const ts = typeof tsSec === 'number' ? Math.floor(tsSec) : Math.floor(Date.now() / 1000);
      const scen = this.getScenario(stationId);
      const deviceId = stationId === PHYSICAL_STATION_ID ? 'esp32-sim-fallback' : `sim-${stationId}`;

      if (scen === 'sensor_offline') {
        // Drop pack_temp & solar_i to simulate offline sensors while keeping wifi alive
        return [
          { ts, station_id: stationId, device_id: deviceId, channel: 'wifi_rssi', value: -62 }
        ];
      }

      const wave = Math.sin(this._tickCount / 6);
      const jitter = (this._rand() - 0.5) * 0.08;

      let solarV = round2(15.2 + wave * 0.4 + jitter);
      let solarI = round2(0.42 + wave * 0.08 + jitter * 0.5);
      let packV = round2(15.1 + wave * 0.15 + jitter * 0.3);
      let packI = round2(1.1 + wave * 0.25 + jitter);
      let gridI = 0.0;
      let packTemp = round2(31.5 + wave * 1.2);
      let panelTemp = round2(42.0 + wave * 2.0);
      let wifiRssi = Math.round(-61 + wave * 3);
      let source = 'solar';
      let lock = 'locked';
      let rfidLast = 'TAG_LG1042';
      let lat = 12.9238 + (this._rand() - 0.5) * 0.0001;
      let lon = 77.4988 + (this._rand() - 0.5) * 0.0001;
      let hdop = 1.2;
      let trackerBatt = 86;

      if (scen === 'sunset') {
        solarV = round2(2.1 + Math.abs(jitter));
        solarI = 0.02;
        source = 'grid';
        gridI = round2(1.25 + jitter * 0.2);
        panelTemp = 26.4;
      } else if (scen === 'overheat') {
        packTemp = round2(58.4 + Math.abs(jitter) * 5);
        panelTemp = round2(78.2 + Math.abs(jitter) * 5);
      } else if (scen === 'geofence_breach') {
        // ~850m north of RVCE campus center (outside 650m geofence)
        lat = 12.9314 + (this._rand() - 0.5) * 0.0001;
        lon = 77.4987 + (this._rand() - 0.5) * 0.0001;
        hdop = 1.4;
      } else if (scen === 'wifi_drop') {
        wifiRssi = -91;
      }

      return [
        { ts, station_id: stationId, device_id: deviceId, channel: 'solar_v', value: solarV },
        { ts, station_id: stationId, device_id: deviceId, channel: 'solar_i', value: solarI },
        { ts, station_id: stationId, device_id: deviceId, channel: 'pack_v', value: packV },
        { ts, station_id: stationId, device_id: deviceId, channel: 'pack_i', value: packI },
        { ts, station_id: stationId, device_id: deviceId, channel: 'grid_i', value: gridI },
        { ts, station_id: stationId, device_id: deviceId, channel: 'pack_temp', value: packTemp },
        { ts, station_id: stationId, device_id: deviceId, channel: 'panel_temp', value: panelTemp },
        { ts, station_id: stationId, device_id: deviceId, channel: 'wifi_rssi', value: wifiRssi },
        { ts, station_id: stationId, device_id: deviceId, channel: 'source', value: source },
        { ts, station_id: stationId, device_id: deviceId, channel: 'lock', value: lock },
        { ts, station_id: stationId, device_id: deviceId, channel: 'rfid_last', value: rfidLast },
        { ts, station_id: stationId, device_id: deviceId, channel: 'tracker_lat', value: Number(lat.toFixed(6)) },
        { ts, station_id: stationId, device_id: deviceId, channel: 'tracker_lon', value: Number(lon.toFixed(6)) },
        { ts, station_id: stationId, device_id: deviceId, channel: 'tracker_hdop', value: hdop },
        { ts, station_id: stationId, device_id: deviceId, channel: 'tracker_batt', value: trackerBatt }
      ];
    }
  }

  return {
    PHYSICAL_STATION_ID,
    GRID_CHARGER_RATED_A,
    SAMPLE_INTERVAL_SEC,
    OFFLINE_TIMEOUT_SEC,
    FALLBACK_TIMEOUT_SEC,
    CAMPUS_GEOFENCE,
    SOC_CURVE_4S,
    CHANNELS,
    BASE_THRESHOLDS,
    getEffectiveThresholds,
    estimateBatteryPct,
    computeBatteryEstimate,
    LumenSimulator
  };
}));
