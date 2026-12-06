const test = require('node:test');
const assert = require('node:assert/strict');

const Config = require('../js/sensor-config.js');
const Core = require('../js/sensor-core.js');

test('Ticket 01: shared constants and grid_i derived limits', () => {
  assert.equal(Config.PHYSICAL_STATION_ID, 'library');
  assert.equal(Config.GRID_CHARGER_RATED_A, 2.0);
  const t = Config.getEffectiveThresholds();
  assert.equal(t.grid_i.warnHigh, 1.7);
  assert.equal(t.grid_i.critHigh, 2.0);

  const custom = Config.getEffectiveThresholds({ gridChargerRatedA: 3.0 });
  assert.equal(custom.grid_i.warnHigh, 2.55);
  assert.equal(custom.grid_i.critHigh, 3.0);
});

test('Ticket 01: 4S piecewise battery_pct interpolation and load/charge ~ flag', () => {
  assert.equal(Config.estimateBatteryPct(12.0), 0);
  assert.equal(Config.estimateBatteryPct(14.8), 50);
  assert.equal(Config.estimateBatteryPct(16.8), 100);
  // Halfway between 14.4 (30%) and 14.8 (50%) -> 40%
  assert.equal(Math.round(Config.estimateBatteryPct(14.6)), 40);
  assert.equal(Config.estimateBatteryPct(11.0), 0);
  assert.equal(Config.estimateBatteryPct(17.5), 100);

  // 30s median smoothing & approx ~ flag when |pack_i| > 0.3A
  const packVSeries = [14.8, 14.8, 14.4, 14.8, 14.8, 14.8];
  const estIdle = Config.computeBatteryEstimate(packVSeries, 0.2);
  assert.equal(estIdle.pct, 50);
  assert.equal(estIdle.approxLabel, 'approx');
  assert.equal(estIdle.underLoadOrCharge, false);

  const estLoad = Config.computeBatteryEstimate(packVSeries, 1.2);
  assert.equal(estLoad.underLoadOrCharge, true);
  assert.match(estLoad.displayText, /^~50%/);
});

test('Ticket 01: simulator emits ESP32-identical reading objects and supports scenarios', () => {
  const sim = new Config.LumenSimulator({ seed: 42 });
  const ts = 1765000000;
  const rows = sim.step('library', ts);
  assert.ok(Array.isArray(rows) && rows.length >= 10);
  const sample = rows[0];
  assert.equal(typeof sample.ts, 'number');
  assert.equal(sample.station_id, 'library');
  assert.ok(typeof sample.device_id === 'string' && sample.device_id.length > 0);
  assert.ok(typeof sample.channel === 'string');
  assert.ok(sample.value !== undefined);

  // Sunset scenario drops solar and switches source to grid
  sim.triggerScenario('library', 'sunset');
  const sunsetRows = sim.step('library', ts + 5);
  const src = sunsetRows.find(r => r.channel === 'source');
  const sv = sunsetRows.find(r => r.channel === 'solar_v');
  assert.equal(src.value, 'grid');
  assert.ok(sv.value < 5);

  // Overheat pushes pack_temp above 55C
  sim.triggerScenario('library', 'overheat');
  const hotRows = sim.step('library', ts + 10);
  const pt = hotRows.find(r => r.channel === 'pack_temp');
  assert.ok(pt.value > 55);
});

test('Ticket 02: ring buffer capacity, window query, and downsampling', () => {
  const store = new Core.TelemetryStore({ capacity: 100 });
  const baseTs = 1765000000;
  for (let i = 0; i < 120; i++) {
    store.pushReadings([{ ts: baseTs + i * 5, station_id: 'library', device_id: 'esp32', channel: 'solar_v', value: i }]);
  }
  const all = store.getSeries('library', 'solar_v', 3600, baseTs + 119 * 5);
  assert.equal(all.ts.length, 100);
  assert.equal(all.val[0], 20);
  assert.equal(all.val[99], 119);

  const win1m = store.getSeries('library', 'solar_v', 60, baseTs + 119 * 5);
  assert.ok(win1m.ts.length <= 13);
  assert.ok(win1m.ts[0] >= baseTs + 119 * 5 - 60);

  const ds = Core.downsampleSeries(all.ts, all.val, 20);
  assert.equal(ds.ts.length, 20);
  assert.equal(ds.val[0], 20);
  assert.equal(ds.val[19], 119);
});

test('Ticket 02: alert debounce (3 bad / 3 good) and 1-reading critical exceptions', () => {
  const store = new Core.TelemetryStore();
  const baseTs = 1765000000;
  // wifi_rssi warning (< -80) requires 3 consecutive bad readings
  store.pushReadings([{ ts: baseTs, station_id: 'library', device_id: 'd', channel: 'wifi_rssi', value: -82 }]);
  assert.equal(store.getChannelStatus('library', 'wifi_rssi', baseTs), 'ok');
  store.pushReadings([{ ts: baseTs + 5, station_id: 'library', device_id: 'd', channel: 'wifi_rssi', value: -83 }]);
  assert.equal(store.getChannelStatus('library', 'wifi_rssi', baseTs + 5), 'ok');
  store.pushReadings([{ ts: baseTs + 10, station_id: 'library', device_id: 'd', channel: 'wifi_rssi', value: -84 }]);
  assert.equal(store.getChannelStatus('library', 'wifi_rssi', baseTs + 10), 'warning');

  // Clears after 3 consecutive good readings
  store.pushReadings([{ ts: baseTs + 15, station_id: 'library', device_id: 'd', channel: 'wifi_rssi', value: -65 }]);
  assert.equal(store.getChannelStatus('library', 'wifi_rssi', baseTs + 15), 'warning');
  store.pushReadings([{ ts: baseTs + 20, station_id: 'library', device_id: 'd', channel: 'wifi_rssi', value: -65 }]);
  assert.equal(store.getChannelStatus('library', 'wifi_rssi', baseTs + 20), 'warning');
  store.pushReadings([{ ts: baseTs + 25, station_id: 'library', device_id: 'd', channel: 'wifi_rssi', value: -65 }]);
  assert.equal(store.getChannelStatus('library', 'wifi_rssi', baseTs + 25), 'ok');

  // Exception 1: pack_temp critical alerts on 1st reading (> 55)
  store.pushReadings([{ ts: baseTs + 30, station_id: 'library', device_id: 'd', channel: 'pack_temp', value: 58 }]);
  assert.equal(store.getChannelStatus('library', 'pack_temp', baseTs + 30), 'critical');

  // Exception 2: pack_v over-limit (> 17.1 critical, > 16.9 warning) alerts on 1st reading
  store.pushReadings([{ ts: baseTs + 35, station_id: 'library', device_id: 'd', channel: 'pack_v', value: 17.2 }]);
  assert.equal(store.getChannelStatus('library', 'pack_v', baseTs + 35), 'critical');
});

test('Ticket 02: 15s offline detection and library-only live fallback', () => {
  const store = new Core.TelemetryStore();
  const t0 = 1765000000;
  store.pushReadings([{ ts: t0, station_id: 'library', device_id: 'd', channel: 'solar_v', value: 14.5 }]);
  assert.equal(store.getChannelStatus('library', 'solar_v', t0 + 10), 'ok');
  assert.equal(store.getChannelStatus('library', 'solar_v', t0 + 16), 'offline');
  assert.equal(store.shouldFallback('library', t0 + 16, true), true);
  assert.equal(store.shouldFallback('mm', t0 + 16, true), false);
});

test('Ticket 02: geofence ignores HDOP > 5 and uses 3-fix hysteresis', () => {
  const store = new Core.TelemetryStore();
  const t0 = 1765000000;
  // Outside campus (~850m away) but HDOP > 5 should be ignored
  for (let i = 0; i < 4; i++) {
    store.pushReadings([
      { ts: t0 + i * 5, station_id: 'library', device_id: 'd', channel: 'tracker_lat', value: 12.9314 },
      { ts: t0 + i * 5, station_id: 'library', device_id: 'd', channel: 'tracker_lon', value: 77.4987 },
      { ts: t0 + i * 5, station_id: 'library', device_id: 'd', channel: 'tracker_hdop', value: 6.5 }
    ]);
  }
  assert.equal(store.stations.library.geofenceOutside, false);

  // Valid HDOP <= 5 requires 3 consecutive outside fixes
  for (let i = 4; i < 6; i++) {
    store.pushReadings([
      { ts: t0 + i * 5, station_id: 'library', device_id: 'd', channel: 'tracker_lat', value: 12.9314 },
      { ts: t0 + i * 5, station_id: 'library', device_id: 'd', channel: 'tracker_lon', value: 77.4987 },
      { ts: t0 + i * 5, station_id: 'library', device_id: 'd', channel: 'tracker_hdop', value: 1.5 }
    ]);
  }
  assert.equal(store.stations.library.geofenceOutside, false);
  store.pushReadings([
    { ts: t0 + 30, station_id: 'library', device_id: 'd', channel: 'tracker_lat', value: 12.9314 },
    { ts: t0 + 30, station_id: 'library', device_id: 'd', channel: 'tracker_lon', value: 77.4987 },
    { ts: t0 + 30, station_id: 'library', device_id: 'd', channel: 'tracker_hdop', value: 1.5 }
  ]);
  assert.equal(store.stations.library.geofenceOutside, true);
});
