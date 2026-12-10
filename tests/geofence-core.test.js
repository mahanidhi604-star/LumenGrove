const test = require('node:test');
const assert = require('node:assert/strict');

const Geo = require('../js/geofence-core.js');

test('Geofence constants match firmware config and Haversine computes accurate metres', () => {
  assert.equal(Geo.KIOSK_LAT, 12.923454);
  assert.equal(Geo.KIOSK_LON, 77.501199);
  assert.equal(Geo.ZONE_RADIUS_M, 1.0);

  assert.equal(Geo.haversineMeters(Geo.KIOSK_LAT, Geo.KIOSK_LON, Geo.KIOSK_LAT, Geo.KIOSK_LON), 0);
  const d = Geo.haversineMeters(Geo.KIOSK_LAT, Geo.KIOSK_LON, Geo.KIOSK_LAT + 0.005, Geo.KIOSK_LON);
  assert.ok(d > 540 && d < 570, `Expected ~556m, got ${d}`);
});

test('deriveBankStatus handles OFFLINE (>30s), NO FIX, INSIDE, OUTSIDE, and Haversine mismatch', () => {
  const nowMs = 1765000100000;
  const freshIso = new Date(nowMs - 5000).toISOString();
  const staleIso = new Date(nowMs - 35000).toISOString();

  // Offline > 30s
  const off = Geo.deriveBankStatus({ bank_id: 'BANK_001', lat: Geo.KIOSK_LAT, lon: Geo.KIOSK_LON, in_zone: true, created_at: staleIso }, nowMs);
  assert.equal(off.status, 'OFFLINE');

  // No fix (null lat/lon or has_fix=false)
  const noFix1 = Geo.deriveBankStatus({ bank_id: 'BANK_001', lat: null, lon: null, in_zone: false, created_at: freshIso }, nowMs);
  assert.equal(noFix1.status, 'NO FIX');
  const noFix2 = Geo.deriveBankStatus({ bank_id: 'BANK_001', lat: Geo.KIOSK_LAT, lon: Geo.KIOSK_LON, has_fix: false, in_zone: true, created_at: freshIso }, nowMs);
  assert.equal(noFix2.status, 'NO FIX');

  // Inside + matching
  const inside = Geo.deriveBankStatus({ bank_id: 'BANK_001', lat: Geo.KIOSK_LAT, lon: Geo.KIOSK_LON, has_fix: true, in_zone: true, created_at: freshIso }, nowMs);
  assert.equal(inside.status, 'INSIDE');
  assert.equal(inside.mismatch, false);

  // Outside + mismatch (device says in_zone=true, client Haversine says ~556m > radius)
  const mismatch = Geo.deriveBankStatus({ bank_id: 'BANK_001', lat: Geo.KIOSK_LAT + 0.005, lon: Geo.KIOSK_LON, has_fix: true, in_zone: true, created_at: freshIso }, nowMs);
  assert.equal(mismatch.status, 'INSIDE');
  assert.equal(mismatch.clientInZone, false);
  assert.equal(mismatch.mismatch, true);
});

test('GeofenceStore debounces OUTSIDE alert (3 consecutive) and supports Acknowledge/Clear + 50-row history', () => {
  const store = new Geo.GeofenceStore({ debounceCount: 3, maxHistory: 50 });
  const t0 = 1765000000000;

  // Single GPS OUTSIDE spike does NOT fire an alert
  const r1 = store.ingest([
    { bank_id: 'BANK_001', lat: Geo.KIOSK_LAT + 0.005, lon: Geo.KIOSK_LON, has_fix: true, in_zone: false, created_at: new Date(t0).toISOString() },
    { bank_id: 'BANK_001', lat: Geo.KIOSK_LAT, lon: Geo.KIOSK_LON, has_fix: true, in_zone: true, created_at: new Date(t0 + 5000).toISOString() }
  ]);
  assert.equal(r1.newAlerts.length, 0);
  assert.equal(store.getAlerts().length, 0);

  // 3 consecutive OUTSIDE reports DO fire one persistent alert
  const r2 = store.ingest([
    { bank_id: 'BANK_001', lat: Geo.KIOSK_LAT + 0.005, lon: Geo.KIOSK_LON, has_fix: true, in_zone: false, created_at: new Date(t0 + 10000).toISOString() },
    { bank_id: 'BANK_001', lat: Geo.KIOSK_LAT + 0.006, lon: Geo.KIOSK_LON, has_fix: true, in_zone: false, created_at: new Date(t0 + 15000).toISOString() },
    { bank_id: 'BANK_001', lat: Geo.KIOSK_LAT + 0.007, lon: Geo.KIOSK_LON, has_fix: true, in_zone: false, created_at: new Date(t0 + 20000).toISOString() }
  ]);
  assert.equal(r2.newAlerts.length, 1);
  const alert = store.getAlerts()[0];
  assert.equal(alert.bank_id, 'BANK_001');
  assert.equal(alert.acknowledged, false);

  store.acknowledgeAlert(alert.id);
  assert.equal(store.getAlerts()[0].acknowledged, true);
  store.clearAlert(alert.id);
  assert.equal(store.getAlerts().length, 0);

  // 50-row history cap
  const bulk = [];
  for (let i = 0; i < 65; i++) {
    bulk.push({ bank_id: 'BANK_002', lat: Geo.KIOSK_LAT, lon: Geo.KIOSK_LON, has_fix: true, in_zone: true, created_at: new Date(t0 + i * 1000).toISOString() });
  }
  store.ingest(bulk);
  assert.equal(store.getBankHistory('BANK_002').length, 50);

  // Updating zone center recalculates distance against the new laptop coordinates
  store.setZoneCenter(Geo.KIOSK_LAT + 0.005, Geo.KIOSK_LON);
  const bank2 = store.getBankList(t0 + 65000).find(b => b.bank_id === 'BANK_002');
  assert.ok(bank2.distanceM > 540 && bank2.distanceM < 570, `Expected ~556m after setZoneCenter, got ${bank2.distanceM}`);
  assert.equal(bank2.clientInZone, false);
});

test('GeofenceSimulator walks fake banks inside and outside zone', () => {
  const sim = new Geo.GeofenceSimulator();
  const seenOutside = new Set();
  const seenInside = new Set();
  for (let i = 0; i < 30; i++) {
    const batch = sim.step(1765000000000 + i * 5000);
    assert.ok(batch.length >= 3);
    batch.forEach(r => {
      if (r.in_zone) seenInside.add(r.bank_id);
      else seenOutside.add(r.bank_id);
    });
  }
  assert.ok(seenInside.size >= 1 && seenOutside.size >= 1, 'Simulator must produce both inside and outside reports');
});
