// js/geofence-ui.js - Live Leaflet Geofence Tracker Tab for LumenGrove Admin
(function () {
  const G = window.LumenGeofenceCore;
  if (!G) return;

  const store = new G.GeofenceStore({
    kioskLat: G.KIOSK_LAT,
    kioskLon: G.KIOSK_LON,
    zoneRadiusM: G.ZONE_RADIUS_M,
    offlineTimeoutMs: G.OFFLINE_TIMEOUT_MS,
    debounceCount: G.DEFAULT_DEBOUNCE_COUNT,
    maxHistory: 50
  });
  const sim = new G.GeofenceSimulator();

  const gfState = {
    sourceMode: 'simulator', // 'live' | 'simulator'
    sourceExplicit: false,
    connState: 'Simulated',  // 'Simulated' | 'Connected' | 'Reconnecting' | 'RLS Denied' | 'Connection Lost'
    loading: true,
    errorMsg: '',
    selectedBankId: null,
    soundOn: false,
    map: null,
    zoneCircle: null,
    laptopMarker: null,
    zoneLat: G.KIOSK_LAT,
    zoneLon: G.KIOSK_LON,
    zoneRadiusM: G.ZONE_RADIUS_M,
    zoneAccuracyM: null,
    zoneSource: 'fallback', // 'mobile' | 'device' | 'fallback'
    zoneUpdatedAt: null,
    geoStatus: 'pending', // 'pending' | 'ready' | 'denied' | 'unsupported'
    geoRequested: false,
    markers: {},
    trails: {},
    animFrames: {},
    realtimeChan: null,
    zoneChan: null,
    livePollTimer: null,
    simTimer: null,
    ageTimer: null,
    qrOpen: false,
    pairingToken: 'lg-beacon-2026',
    beaconWatchId: null,
    beaconLastSentMs: 0,
    beaconPollTimer: null,
    beaconWakeLock: null,
    beaconRadiusM: G.ZONE_RADIUS_M || 25,
    beaconMap: null,
    beaconPhoneMarker: null,
    beaconZoneCircle: null,
    beaconTrackerMarker: null,
    beaconRadiusAnim: null,
    beaconPairStatus: 'Waiting for tracker',
    beaconTrackerDistM: null,
    beaconTrackerInZone: null,
    beaconBadToken: false,
    beaconLat: null,
    beaconLon: null,
    beaconAcc: null,
    beaconStatus: 'Tap below to send your phone GPS to the #admin geofence map.',
    beaconError: ''
  };

  function hasLiveAuth() {
    return !!(window.SUPABASE_URL && window.SUPABASE_ANON_KEY &&
      window.supabaseClient && window.S && window.S.u && !window.S.isDemo &&
      (window.S.u.role === 'super_admin' || window.S.u.role === 'technician'));
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ||
      document.documentElement.classList.contains('rm');
  }

  function playAlertBeep() {
    if (!gfState.soundOn) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      setTimeout(() => { osc.stop(); ctx.close(); }, 180);
    } catch (e) {}
  }

  function statusInfo(status) {
    if (status === 'INSIDE') return { shape: '●', cls: 'ok', colorVar: '--ok' };
    if (status === 'OUTSIDE') return { shape: '◆', cls: 'crit', colorVar: '--crit' };
    if (status === 'NO FIX') return { shape: '▲', cls: 'warn', colorVar: '--warn' };
    return { shape: '○', cls: 'off', colorVar: '--mut' };
  }

  function getCssColor(varName, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return v || fallback;
  }

  function animateMarkerTo(bankId, marker, targetLatLng) {
    if (gfState.animFrames[bankId]) {
      cancelAnimationFrame(gfState.animFrames[bankId]);
      delete gfState.animFrames[bankId];
    }
    if (prefersReducedMotion()) {
      marker.setLatLng(targetLatLng);
      return;
    }
    const start = marker.getLatLng();
    const dLat = targetLatLng[0] - start.lat;
    const dLng = targetLatLng[1] - start.lng;
    if (Math.abs(dLat) < 1e-7 && Math.abs(dLng) < 1e-7) {
      marker.setLatLng(targetLatLng);
      return;
    }
    const t0 = performance.now();
    const dur = 650;
    function step(now) {
      const p = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - p, 3); // ease-out cubic
      marker.setLatLng([start.lat + dLat * ease, start.lng + dLng * ease]);
      if (p < 1) {
        gfState.animFrames[bankId] = requestAnimationFrame(step);
      } else {
        delete gfState.animFrames[bankId];
      }
    }
    gfState.animFrames[bankId] = requestAnimationFrame(step);
  }

  function zoneSourceLabel() {
    if (gfState.zoneSource === 'mobile') return 'Mobile GPS';
    if (gfState.zoneSource === 'device') return 'This Device';
    return 'Fallback';
  }

  function updateZoneOverlayOnMap(recenter) {
    const coordsEl = document.getElementById('gf-zone-coords');
    const r = gfState.zoneRadiusM || G.ZONE_RADIUS_M;
    const srcTxt = zoneSourceLabel();
    if (coordsEl) {
      const accTxt = gfState.zoneAccuracyM != null ? ` (±${gfState.zoneAccuracyM} m)` : '';
      coordsEl.textContent = `Zone (${srcTxt}): ${gfState.zoneLat.toFixed(6)}, ${gfState.zoneLon.toFixed(6)}${accTxt} · R=${r} m`;
    }
    if (!gfState.map) return;

    const center = [gfState.zoneLat, gfState.zoneLon];
    const zonePopup = `<b>${srcTxt} Zone (${r} m)</b><br>${gfState.zoneLat.toFixed(6)}, ${gfState.zoneLon.toFixed(6)}`;

    if (gfState.zoneCircle) {
      gfState.zoneCircle.setLatLng(center);
      gfState.zoneCircle.setRadius(r);
      gfState.zoneCircle.setPopupContent(zonePopup);
    }
    if (gfState.laptopMarker) {
      gfState.laptopMarker.setLatLng(center);
      gfState.laptopMarker.setPopupContent(zonePopup);
    }
    if (recenter) {
      gfState.map.setView(center, 19, { animate: !prefersReducedMotion() });
    }
  }

  function applyRemoteZone(row, recenter) {
    if (!row || typeof row.lat !== 'number' || typeof row.lon !== 'number') return;
    if (!Number.isFinite(row.lat) || !Number.isFinite(row.lon)) return;
    const changed = Math.abs(gfState.zoneLat - row.lat) > 1e-7 ||
      Math.abs(gfState.zoneLon - row.lon) > 1e-7 ||
      gfState.zoneSource !== (row.source || 'mobile');
    gfState.zoneLat = row.lat;
    gfState.zoneLon = row.lon;
    if (typeof row.radius_m === 'number' && Number.isFinite(row.radius_m) && row.radius_m > 0) {
      gfState.zoneRadiusM = row.radius_m;
      store.zoneRadiusM = row.radius_m;
    }
    gfState.zoneAccuracyM = typeof row.accuracy_m === 'number' ? Math.round(row.accuracy_m) : null;
    gfState.zoneSource = row.source || 'mobile';
    gfState.zoneUpdatedAt = row.updated_at || null;
    gfState.geoStatus = gfState.zoneSource === 'mobile' ? 'ready' : gfState.geoStatus;
    store.setZoneCenter(gfState.zoneLat, gfState.zoneLon);
    sim.setZoneCenter(gfState.zoneLat, gfState.zoneLon);
    updateZoneOverlayOnMap(!!(recenter && changed));
  }

  function requestDeviceGeolocation(force) {
    if (gfState.geoRequested && !force) return;
    gfState.geoRequested = true;
    if (!navigator.geolocation) {
      gfState.geoStatus = 'unsupported';
      updateZoneOverlayOnMap(false);
      return;
    }
    gfState.geoStatus = 'pending';
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        gfState.geoStatus = 'ready';
        // Laptop geolocation is view-only: never overwrite the phone-beacon zone in Supabase.
        if (gfState.map) {
          gfState.map.setView([pos.coords.latitude, pos.coords.longitude], 17, { animate: !prefersReducedMotion() });
        }
        if (typeof window.toast === 'function') {
          window.toast('Centered map on this device (zone center unchanged — use Phone Beacon)');
        }
        if (window.S && window.S.adminTab === 'geofence') {
          renderGeofenceLiveRegions();
        }
      },
      (err) => {
        gfState.geoStatus = 'denied';
        if (!gfState.errorMsg) {
          gfState.errorMsg = `Device location unavailable (${err.message}); using ${zoneSourceLabel()} zone center.`;
        }
        updateZoneOverlayOnMap(false);
        if (window.S && window.S.adminTab === 'geofence') {
          renderGeofenceLiveRegions();
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }

  function initOrUpdateMap() {
    const mapEl = document.getElementById('gf-leaflet-map');
    if (!mapEl || typeof window.L === 'undefined') return;

    if (!gfState.map || gfState.map._container !== mapEl) {
      if (gfState.map) {
        try { gfState.map.remove(); } catch (e) {}
        gfState.markers = {};
        gfState.trails = {};
        gfState.zoneCircle = null;
        gfState.laptopMarker = null;
      }
      gfState.map = window.L.map(mapEl, { zoomControl: true, maxZoom: 22 }).setView([gfState.zoneLat, gfState.zoneLon], 19);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxNativeZoom: 19,
        maxZoom: 22,
        attribution: '&copy; OpenStreetMap'
      }).addTo(gfState.map);

      gfState.zoneCircle = window.L.circle([gfState.zoneLat, gfState.zoneLon], {
        radius: G.ZONE_RADIUS_M,
        color: getCssColor('--ac', '#f08a24'),
        fillColor: getCssColor('--ac2', '#c9d86a'),
        fillOpacity: 0.25,
        weight: 2
      }).addTo(gfState.map).bindPopup(`<b>Laptop Zone (${G.ZONE_RADIUS_M} m)</b>`);

      gfState.laptopMarker = window.L.circleMarker([gfState.zoneLat, gfState.zoneLon], {
        radius: 5,
        color: getCssColor('--ac', '#f08a24'),
        fillColor: getCssColor('--fg', '#fff'),
        fillOpacity: 1,
        weight: 2
      }).addTo(gfState.map).bindPopup(`<b>Laptop Zone (${G.ZONE_RADIUS_M} m)</b>`);

      updateZoneOverlayOnMap(false);
    }

    const banks = store.getBankList(Date.now());
    banks.forEach(b => {
      let plotLat = b.lat;
      let plotLon = b.lon;
      let isLastKnown = false;
      if (typeof plotLat !== 'number' || typeof plotLon !== 'number') {
        const prevFix = store.getBankHistory(b.bank_id).find(r => typeof r.lat === 'number' && typeof r.lon === 'number' && Number.isFinite(r.lat) && Number.isFinite(r.lon));
        if (!prevFix) return;
        plotLat = prevFix.lat;
        plotLon = prevFix.lon;
        isLastKnown = true;
      }
      const meta = statusInfo(b.status);
      const color = getCssColor(meta.colorVar, '#4ade80');

      const popupHtml = `<b>${b.bank_id}</b><br>${meta.shape} ${b.status}${isLastKnown ? ' (last known fix)' : ''}${b.distanceM != null ? ` (${b.distanceM} m)` : ''}`;
      if (!gfState.markers[b.bank_id]) {
        const marker = window.L.circleMarker([plotLat, plotLon], {
          radius: 9,
          color: getCssColor('--fg', '#fff'),
          fillColor: color,
          fillOpacity: isLastKnown ? 0.6 : 0.95,
          weight: 2
        }).addTo(gfState.map).bindPopup(popupHtml);
        marker.on('click', () => window.gfSelectBank(b.bank_id));
        gfState.markers[b.bank_id] = marker;
      } else {
        const m = gfState.markers[b.bank_id];
        m.setStyle({ fillColor: color, fillOpacity: isLastKnown ? 0.6 : 0.95 });
        m.setPopupContent(popupHtml);
        animateMarkerTo(b.bank_id, m, [plotLat, plotLon]);
      }
    });
  }

  function ingestAndNotify(rows) {
    gfState.loading = false;
    const { newAlerts } = store.ingest(rows);
    if (!gfState.selectedBankId) {
      const list = store.getBankList(Date.now());
      if (list.length) gfState.selectedBankId = list[0].bank_id;
    }
    if (newAlerts.length) {
      const a = newAlerts[0];
      if (typeof window.toast === 'function') {
        window.toast(`◆ OUTSIDE ALERT: ${a.bank_id} (${a.lat.toFixed(5)}, ${a.lon.toFixed(5)})`);
      }
      playAlertBeep();
    }
    if (window.S && window.S.adminTab === 'geofence') {
      renderGeofenceLiveRegions();
    }
  }

  function clearMapBanks() {
    store.clear();
    gfState.selectedBankId = null;
    if (gfState.map) {
      Object.values(gfState.markers).forEach(m => { try { gfState.map.removeLayer(m); } catch (e) {} });
      Object.values(gfState.trails).forEach(t => { try { gfState.map.removeLayer(t); } catch (e) {} });
    }
    Object.values(gfState.animFrames).forEach(id => cancelAnimationFrame(id));
    gfState.markers = {};
    gfState.trails = {};
    gfState.animFrames = {};
  }

  function startSimulatorLoop() {
    if (gfState.simTimer) return;
    // Seed initial ticks immediately so demo starts smoothly
    const now = Date.now();
    for (let i = 3; i >= 1; i--) {
      ingestAndNotify(sim.step(now - i * 5000));
    }
    gfState.simTimer = setInterval(() => {
      if (gfState.sourceMode !== 'simulator') return;
      ingestAndNotify(sim.step(Date.now()));
    }, 4000);
  }

  async function fetchZoneFromSupabase() {
    if (!window.supabaseClient) return;
    try {
      const { data, error } = await window.supabaseClient
        .from('geofence_zones')
        .select('lat, lon, radius_m, accuracy_m, source, updated_at')
        .eq('id', 'default')
        .maybeSingle();
      if (error) {
        gfState.errorMsg = `Zone sync error (${error.code || error.status || 'err'}): ${error.message}`;
      } else if (data) {
        applyRemoteZone(data, true);
      }
    } catch (e) {
      gfState.errorMsg = `Zone sync error: ${e.message || e}`;
    }
  }

  async function fetchGeofenceReadings(limitCount) {
    let res = await window.supabaseClient
      .from('geofence_readings')
      .select('bank_id, lat, lon, in_zone, has_fix, fix_time, created_at')
      .order('created_at', { ascending: false })
      .limit(limitCount);
    if (res.error && (res.error.status === 401 || /jwt/i.test(res.error.message || ''))) {
      try {
        await window.supabaseClient.auth.refreshSession();
        res = await window.supabaseClient
          .from('geofence_readings')
          .select('bank_id, lat, lon, in_zone, has_fix, fix_time, created_at')
          .order('created_at', { ascending: false })
          .limit(limitCount);
      } catch (e) {}
    }
    return res;
  }

  async function startLiveSource() {
    if (!hasLiveAuth()) {
      gfState.sourceMode = 'simulator';
      gfState.connState = 'Simulated';
      gfState.errorMsg = 'Live Supabase mode requires an authenticated admin session; running Simulator.';
      return;
    }
    gfState.loading = true;
    gfState.errorMsg = '';
    gfState.connState = 'Reconnecting';
    try {
      await fetchZoneFromSupabase();
      const { data, error } = await fetchGeofenceReadings(100);
      if (error) {
        gfState.loading = false;
        gfState.connState = error.code === '42501' || error.status === 401 || error.status === 403 ? 'RLS Denied' : 'Connection Lost';
        gfState.errorMsg = `Supabase error (${error.code || error.status || 'err'}): ${error.message}`;
        renderGeofenceLiveRegions();
        return;
      }
      gfState.connState = 'Connected';
      if (Array.isArray(data) && data.length) {
        ingestAndNotify(data.slice().reverse());
      } else {
        gfState.loading = false;
      }

      if (gfState.realtimeChan) {
        try { window.supabaseClient.removeChannel(gfState.realtimeChan); } catch (e) {}
      }
      if (gfState.zoneChan) {
        try { window.supabaseClient.removeChannel(gfState.zoneChan); } catch (e) {}
      }
      if (gfState.livePollTimer) {
        clearInterval(gfState.livePollTimer);
        gfState.livePollTimer = null;
      }
      gfState.livePollTimer = setInterval(async () => {
        if (gfState.sourceMode !== 'live' || !hasLiveAuth()) return;
        try {
          await fetchZoneFromSupabase();
          const { data: pollData, error: pollErr } = await fetchGeofenceReadings(20);
          if (!pollErr) {
            if (gfState.connState !== 'Connected') {
              gfState.connState = 'Connected';
              gfState.errorMsg = '';
            }
            if (Array.isArray(pollData) && pollData.length) {
              ingestAndNotify(pollData.slice().reverse());
            }
          }
        } catch (e) {}
      }, 2000);
      gfState.zoneChan = window.supabaseClient
        .channel('geofence_zones_live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'geofence_zones', filter: 'id=eq.default' }, payload => {
          if (payload && payload.new) {
            applyRemoteZone(payload.new, true);
            if (window.S && window.S.adminTab === 'geofence') renderGeofenceLiveRegions();
          }
        })
        .subscribe();
      gfState.realtimeChan = window.supabaseClient
        .channel('geofence_readings_live')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'geofence_readings' }, payload => {
          if (payload && payload.new) ingestAndNotify([payload.new]);
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') gfState.connState = 'Connected';
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') gfState.connState = 'Reconnecting';
          const badge = document.getElementById('gf-conn-badge');
          if (badge) badge.textContent = gfState.connState;
        });
    } catch (e) {
      gfState.loading = false;
      gfState.connState = 'Connection Lost';
      gfState.errorMsg = e.message || 'Connection lost';
    }
    renderGeofenceLiveRegions();
  }

  function renderGeofenceLiveRegions() {
    const listEl = document.getElementById('gf-bank-list');
    const alertsEl = document.getElementById('gf-alerts-list');
    const histEl = document.getElementById('gf-history-body');
    const badgeEl = document.getElementById('gf-conn-badge');
    if (badgeEl) badgeEl.textContent = gfState.connState;
    if (!listEl) return;

    const nowMs = Date.now();
    const banks = store.getBankList(nowMs);

    if (gfState.loading && !banks.length) {
      listEl.innerHTML = `<div class="sk" style="height:56px;margin-bottom:8px"></div><div class="sk" style="height:56px;margin-bottom:8px"></div><div class="sk" style="height:56px"></div>`;
    } else if (!banks.length) {
      listEl.innerHTML = `<p class="gf-empty">${t('gf_empty') || 'No trackers reporting yet'}</p>`;
    } else {
      listEl.innerHTML = banks.map(b => {
        const m = statusInfo(b.status);
        const sel = gfState.selectedBankId === b.bank_id ? 'active' : '';
        const distTxt = b.distanceM != null ? `${b.distanceM} m` : '--';
        const ageTxt = b.ageSec != null ? `${b.ageSec} s ago` : '--';
        const satTxt = b.satellites != null ? ` · ${b.satellites} sats` : '';
        const mismatchHtml = b.mismatch ? `<span class="gf-mismatch">⚠ Mismatch</span>` : '';
        return `
          <div class="gf-bank-row ${sel}" role="option" tabindex="0" aria-selected="${sel ? 'true' : 'false'}"
               data-bank="${b.bank_id}"
               onclick="gfSelectBank('${b.bank_id}')"
               onkeydown="gfHandleListKey(event, '${b.bank_id}')">
            <div class="gf-row-top">
              <b>${b.bank_id}</b>
              <span class="sd-status-pill ${m.cls}">${m.shape} ${b.status}</span>
            </div>
            <div class="gf-row-meta">
              <span class="gf-roll-num">${distTxt}</span>
              <span>${ageTxt}${satTxt}</span>
              ${mismatchHtml}
            </div>
          </div>`;
      }).join('');
    }

    if (alertsEl) {
      const alerts = store.getAlerts();
      alertsEl.innerHTML = alerts.length ? alerts.map(a => `
        <div class="gf-alert-row ${a.acknowledged ? 'ack' : ''}">
          <div>
            <b>◆ ${a.bank_id} OUTSIDE</b>
            <small>${new Date(a.ts).toLocaleTimeString()} · ${a.lat.toFixed(5)}, ${a.lon.toFixed(5)}</small>
          </div>
          <div class="gf-alert-actions">
            ${!a.acknowledged ? `<button type="button" class="btn btn-sm g" onclick="gfAckAlert('${a.id}')">${t('gf_ack') || 'Acknowledge'}</button>` : '<span class="gf-ack-tag">ACK</span>'}
            <button type="button" class="btn btn-sm g" onclick="gfClearAlert('${a.id}')">${t('gf_clear') || 'Clear'}</button>
          </div>
        </div>
      `).join('') : `<p class="gf-empty">${t('gf_no_alerts') || 'No active geofence alerts'}</p>`;
    }

    if (histEl && gfState.selectedBankId) {
      const hist = store.getBankHistory(gfState.selectedBankId);
      const deriveOpts = {
        kioskLat: gfState.zoneLat,
        kioskLon: gfState.zoneLon,
        zoneRadiusM: gfState.zoneRadiusM || G.ZONE_RADIUS_M
      };
      histEl.innerHTML = hist.map(r => {
        const d = G.deriveBankStatus(r, nowMs, deriveOpts);
        return `<tr>
          <td>${new Date(r.created_at || r.fix_time).toLocaleTimeString()}</td>
          <td>${d.status}${d.mismatch ? ' ⚠' : ''}</td>
          <td>${d.distanceM != null ? `${d.distanceM} m` : '--'}</td>
          <td>${r.lat != null ? `${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}` : 'NO FIX'}</td>
        </tr>`;
      }).join('') || '<tr><td colspan="4">No history</td></tr>';
    }

    initOrUpdateMap();
  }

  window.gfSelectBank = (bankId) => {
    gfState.selectedBankId = bankId;
    renderGeofenceLiveRegions();
  };

  window.gfCentreOnBank = () => {
    const b = store.getBankList(Date.now()).find(x => x.bank_id === gfState.selectedBankId);
    if (b && typeof b.lat === 'number' && typeof b.lon === 'number' && gfState.map) {
      gfState.map.setView([b.lat, b.lon], 20, { animate: !prefersReducedMotion() });
    } else if (gfState.map) {
      gfState.map.setView([gfState.zoneLat, gfState.zoneLon], 19);
    }
  };

  window.gfLocateDevice = () => {
    gfState.errorMsg = '';
    requestDeviceGeolocation(true);
  };
  window.gfLocateLaptop = window.gfLocateDevice;

  function buildBeaconUrl() {
    const base = `${location.origin}${location.pathname}`;
    return `${base}#gf-beacon?t=${encodeURIComponent(gfState.pairingToken || 'lg-beacon-2026')}`;
  }

  function renderQrIntoModal() {
    const box = document.getElementById('gf-phone-qr-box');
    const urlEl = document.getElementById('gf-phone-qr-url');
    const url = buildBeaconUrl();
    if (urlEl) urlEl.value = url;
    if (!box) return;
    box.innerHTML = '';
    if (typeof window.QRCode === 'function') {
      try {
        new window.QRCode(box, {
          text: url,
          width: 200,
          height: 200,
          colorDark: '#0f172a',
          colorLight: '#ffffff'
        });
      } catch (e) {
        box.textContent = url;
      }
    } else {
      box.textContent = url;
    }
  }

  window.gfOpenPhoneQr = async () => {
    gfState.qrOpen = true;
    if (window.supabaseClient && hasLiveAuth()) {
      try {
        const { data } = await window.supabaseClient.rpc('get_geofence_pairing_token');
        if (typeof data === 'string' && data.trim()) {
          gfState.pairingToken = data.trim();
        }
      } catch (e) {}
    }
    if (typeof window.rerAdmin === 'function') window.rerAdmin();
    setTimeout(renderQrIntoModal, 30);
  };

  window.gfClosePhoneQr = () => {
    gfState.qrOpen = false;
    if (typeof window.rerAdmin === 'function') window.rerAdmin();
  };

  window.gfCopyBeaconUrl = async () => {
    const url = buildBeaconUrl();
    try {
      await navigator.clipboard.writeText(url);
      if (typeof window.toast === 'function') window.toast('Phone GPS link copied');
    } catch (e) {}
  };

  window.gfSetSource = (mode) => {
    if (mode === 'live' && !hasLiveAuth()) {
      if (typeof window.toast === 'function') window.toast('Live mode requires signed-in Supabase admin');
      return;
    }
    gfState.sourceExplicit = true;
    if (gfState.sourceMode !== mode) {
      clearMapBanks();
    }
    gfState.sourceMode = mode;
    if (mode === 'live') {
      startLiveSource();
    } else {
      if (gfState.livePollTimer) {
        clearInterval(gfState.livePollTimer);
        gfState.livePollTimer = null;
      }
      if (gfState.realtimeChan) {
        try { window.supabaseClient.removeChannel(gfState.realtimeChan); } catch (e) {}
        gfState.realtimeChan = null;
      }
      if (gfState.zoneChan) {
        try { window.supabaseClient.removeChannel(gfState.zoneChan); } catch (e) {}
        gfState.zoneChan = null;
      }
      gfState.connState = 'Simulated';
      gfState.errorMsg = '';
      startSimulatorLoop();
      renderGeofenceLiveRegions();
    }
  };

  window.gfToggleSound = () => {
    gfState.soundOn = !gfState.soundOn;
    window.rerAdmin();
  };

  window.gfAckAlert = (id) => {
    store.acknowledgeAlert(id);
    renderGeofenceLiveRegions();
  };

  window.gfClearAlert = (id) => {
    store.clearAlert(id);
    renderGeofenceLiveRegions();
  };

  window.gfHandleListKey = (e, bankId) => {
    const rows = Array.from(document.querySelectorAll('#gf-bank-list .gf-bank-row'));
    const idx = rows.findIndex(r => r.dataset.bank === bankId);
    if (e.key === 'ArrowDown' && idx < rows.length - 1) {
      e.preventDefault();
      rows[idx + 1].focus();
    } else if (e.key === 'ArrowUp' && idx > 0) {
      e.preventDefault();
      rows[idx - 1].focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      window.gfSelectBank(bankId);
    }
  };

  window.renderGeofenceTab = () => {
    if (!gfState.sourceExplicit && hasLiveAuth() && gfState.sourceMode !== 'live') {
      gfState.sourceMode = 'live';
      clearMapBanks();
      startLiveSource();
    } else if (gfState.sourceMode === 'live' && !gfState.livePollTimer && !gfState.realtimeChan) {
      startLiveSource();
    } else if (!gfState.simTimer && gfState.sourceMode === 'simulator') {
      startSimulatorLoop();
      fetchZoneFromSupabase();
    }
    if (!gfState.ageTimer) {
      gfState.ageTimer = setInterval(() => {
        if (window.S && window.S.adminTab === 'geofence') renderGeofenceLiveRegions();
      }, 5000);
    }
    setTimeout(() => renderGeofenceLiveRegions(), 40);

    const canLive = hasLiveAuth();
    return `
      <div class="gf-toolbar card">
        <div class="gf-toolbar-left">
          <span id="gf-conn-badge" class="sd-badge">${gfState.connState}</span>
          <div class="sd-mode-toggle">
            <button type="button" class="btn btn-sm ${gfState.sourceMode === 'simulator' ? '' : 'g'}" onclick="gfSetSource('simulator')">${t('gf_sim') || 'Simulator'}</button>
            <button type="button" class="btn btn-sm ${gfState.sourceMode === 'live' ? '' : 'g'}" ${canLive ? '' : 'disabled title="Requires authenticated Supabase admin session"'} onclick="gfSetSource('live')">${t('gf_live') || 'Live'}</button>
          </div>
          <button type="button" class="btn btn-sm g" onclick="gfToggleSound()">${gfState.soundOn ? 'Sound: On' : 'Sound: Off'}</button>
          <button type="button" class="btn btn-sm g" id="gf-centre-btn" onclick="gfCentreOnBank()">${t('gf_centre') || 'Centre map on bank'}</button>
          <button type="button" class="btn btn-sm" id="gf-phone-btn" onclick="gfOpenPhoneQr()">📱 Phone GPS</button>
          <button type="button" class="btn btn-sm g" id="gf-locate-btn" onclick="gfLocateDevice()">Use This Device GPS</button>
        </div>
        <small id="gf-zone-coords">Zone (${zoneSourceLabel()}): ${gfState.zoneLat.toFixed(6)}, ${gfState.zoneLon.toFixed(6)}${gfState.zoneAccuracyM != null ? ` (±${gfState.zoneAccuracyM} m)` : ''} · R=${gfState.zoneRadiusM || G.ZONE_RADIUS_M} m</small>
      </div>
      ${gfState.qrOpen ? `
        <div class="card" style="margin-bottom:12px;display:flex;gap:16px;align-items:center;flex-wrap:wrap;justify-content:space-between">
          <div>
            <h3 style="margin:0 0 6px">📱 Set Zone Center from Mobile Phone</h3>
            ${(location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.protocol !== 'https:') ? `
              <div class="sd-notice-warn" role="alert" style="margin-bottom:8px">
                ⚠ Phone GPS requires HTTPS and a reachable URL (not <b>${location.protocol}//${location.hostname}</b>). Open the deployed HTTPS site before scanning.
              </div>
            ` : ''}
            <p style="margin:0 0 8px;opacity:.85;font-size:.9rem">Scan this QR code with your phone (no login needed) and tap <b>Start beacon</b>. The map and ESP32 will sync to your phone's GPS.</p>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <input id="gf-phone-qr-url" type="text" readonly value="${buildBeaconUrl()}" style="min-width:260px;max-width:420px;padding:6px 8px;font-size:.8rem" onclick="this.select()">
              <button type="button" class="btn btn-sm g" onclick="gfCopyBeaconUrl()">Copy Link</button>
              <button type="button" class="btn btn-sm g" onclick="gfClosePhoneQr()">Close</button>
            </div>
          </div>
          <div id="gf-phone-qr-box" style="background:#fff;padding:10px;border-radius:8px"></div>
        </div>
      ` : ''}
      ${gfState.errorMsg ? `<div class="sd-notice-warn" role="alert">${gfState.errorMsg}</div>` : ''}
      <div class="gf-layout">
        <aside class="card gf-sidebar" aria-label="Tracked Power Banks">
          <h3>${t('gf_banks') || 'Tracked Banks'}</h3>
          <div id="gf-bank-list" role="listbox" aria-label="Power banks"></div>
        </aside>
        <section class="card gf-map-card">
          <div id="gf-leaflet-map" class="gf-leaflet-map" aria-label="Campus Geofence Live Map"></div>
        </section>
      </div>
      <div class="gf-bottom-grid">
        <div class="card">
          <h3>${t('gf_alerts') || 'Geofence Alerts'}</h3>
          <div id="gf-alerts-list"></div>
        </div>
        <div class="card">
          <h3>${t('gf_history') || 'Selected Bank History (Last 50)'}</h3>
          <div class="tw gf-history-wrap">
            <table><thead><tr><th>Time</th><th>Status</th><th>Dist</th><th>Position</th></tr></thead><tbody id="gf-history-body"></tbody></table>
          </div>
        </div>
      </div>
    `;
  };

  function getBeaconTokenFromHash() {
    const q = (location.hash.split('?')[1] || '');
    const params = new URLSearchParams(q);
    return params.get('t') || gfState.pairingToken || 'lg-beacon-2026';
  }

  function animateBeaconRadius(targetRadius) {
    if (!gfState.beaconZoneCircle) return;
    if (gfState.beaconRadiusAnim) {
      cancelAnimationFrame(gfState.beaconRadiusAnim);
      gfState.beaconRadiusAnim = null;
    }
    if (prefersReducedMotion()) {
      gfState.beaconZoneCircle.setRadius(targetRadius);
      return;
    }
    const startR = gfState.beaconZoneCircle.getRadius();
    const dR = targetRadius - startR;
    if (Math.abs(dR) < 0.2) {
      gfState.beaconZoneCircle.setRadius(targetRadius);
      return;
    }
    const t0 = performance.now();
    const dur = 360;
    function step(now) {
      const p = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - p, 3);
      if (gfState.beaconZoneCircle) {
        gfState.beaconZoneCircle.setRadius(startR + dR * ease);
      }
      if (p < 1) {
        gfState.beaconRadiusAnim = requestAnimationFrame(step);
      } else {
        gfState.beaconRadiusAnim = null;
      }
    }
    gfState.beaconRadiusAnim = requestAnimationFrame(step);
  }

  function updateBeaconMap(trackerReading) {
    const el = document.getElementById('gf-beacon-map');
    if (!el || typeof window.L === 'undefined') return;
    const pLat = gfState.beaconLat != null ? gfState.beaconLat : gfState.zoneLat;
    const pLon = gfState.beaconLon != null ? gfState.beaconLon : gfState.zoneLon;

    if (!gfState.beaconMap || gfState.beaconMap._container !== el) {
      if (gfState.beaconMap) { try { gfState.beaconMap.remove(); } catch (e) {} }
      gfState.beaconMap = window.L.map(el, { zoomControl: true }).setView([pLat, pLon], 17);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 20,
        attribution: '&copy; OpenStreetMap'
      }).addTo(gfState.beaconMap);
      gfState.beaconZoneCircle = window.L.circle([pLat, pLon], {
        radius: gfState.beaconRadiusM,
        color: getCssColor('--ac', '#f08a24'),
        fillColor: getCssColor('--ac2', '#c9d86a'),
        fillOpacity: 0.2,
        weight: 2
      }).addTo(gfState.beaconMap);
      gfState.beaconPhoneMarker = window.L.circleMarker([pLat, pLon], {
        radius: 8,
        color: getCssColor('--fg', '#fff'),
        fillColor: getCssColor('--ac', '#f08a24'),
        fillOpacity: 1,
        weight: 2
      }).addTo(gfState.beaconMap).bindPopup('Phone Beacon');
      gfState.beaconTrackerMarker = null;
    } else {
      if (gfState.beaconPhoneMarker) gfState.beaconPhoneMarker.setLatLng([pLat, pLon]);
      if (gfState.beaconZoneCircle) {
        gfState.beaconZoneCircle.setLatLng([pLat, pLon]);
        animateBeaconRadius(gfState.beaconRadiusM);
      }
    }

    if (trackerReading && trackerReading.has_fix !== false && typeof trackerReading.lat === 'number' && typeof trackerReading.lon === 'number') {
      const tColor = trackerReading.in_zone ? getCssColor('--ok', '#4ade80') : getCssColor('--crit', '#f87171');
      if (!gfState.beaconTrackerMarker) {
        gfState.beaconTrackerMarker = window.L.circleMarker([trackerReading.lat, trackerReading.lon], {
          radius: 8,
          color: getCssColor('--fg', '#fff'),
          fillColor: tColor,
          fillOpacity: 1,
          weight: 2
        }).addTo(gfState.beaconMap).bindPopup('ESP32 Tracker');
      } else {
        gfState.beaconTrackerMarker.setLatLng([trackerReading.lat, trackerReading.lon]);
        gfState.beaconTrackerMarker.setStyle({ fillColor: tColor });
      }
    }
  }

  function updateBeaconUi() {
    const coordsEl = document.getElementById('gf-beacon-coords');
    const statusEl = document.getElementById('gf-beacon-status');
    const errEl = document.getElementById('gf-beacon-error');
    const pairEl = document.getElementById('gf-beacon-pair-badge');
    const distEl = document.getElementById('gf-beacon-dist');
    const radiusValEl = document.getElementById('gf-beacon-radius-val');
    const watchBtn = document.getElementById('gf-beacon-watch-btn');

    if (radiusValEl) radiusValEl.textContent = `${gfState.beaconRadiusM} m`;
    if (coordsEl) {
      if (gfState.beaconLat != null && gfState.beaconLon != null) {
        const accTxt = gfState.beaconAcc != null ? ` (±${gfState.beaconAcc} m)` : '';
        coordsEl.textContent = `${gfState.beaconLat.toFixed(6)}, ${gfState.beaconLon.toFixed(6)}${accTxt}`;
      } else {
        coordsEl.textContent = 'Waiting for phone GPS fix…';
      }
    }
    if (pairEl) {
      pairEl.textContent = gfState.beaconPairStatus;
      pairEl.className = 'sd-badge ' + (
        gfState.beaconBadToken ? 'sd-badge-crit' :
        gfState.beaconPairStatus === 'Paired' ? 'sd-badge-live' : 'sd-badge-warn'
      );
    }
    if (distEl) {
      if (gfState.beaconTrackerDistM != null) {
        distEl.textContent = `${gfState.beaconTrackerDistM} m · ${gfState.beaconTrackerInZone ? 'INSIDE' : 'OUTSIDE'}`;
      } else {
        distEl.textContent = '--';
      }
    }
    if (statusEl) statusEl.textContent = gfState.beaconStatus || '';
    if (errEl) {
      errEl.textContent = gfState.beaconError || '';
      errEl.style.display = gfState.beaconError ? 'block' : 'none';
    }
    if (watchBtn) {
      watchBtn.textContent = gfState.beaconWatchId != null ? '⏹ Stop beacon' : '▶ Start beacon';
    }
  }

  async function acquireWakeLock() {
    try {
      if (navigator.wakeLock && navigator.wakeLock.request && !gfState.beaconWakeLock) {
        gfState.beaconWakeLock = await navigator.wakeLock.request('screen');
        gfState.beaconWakeLock.addEventListener('release', () => { gfState.beaconWakeLock = null; });
      }
    } catch (e) {}
  }

  async function releaseWakeLock() {
    try {
      if (gfState.beaconWakeLock) {
        await gfState.beaconWakeLock.release();
        gfState.beaconWakeLock = null;
      }
    } catch (e) {}
  }

  async function pushPhoneLocation(pos) {
    const lat = pos.coords.latitude;
    const lon = pos.coords.longitude;
    const acc = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;

    if (acc != null && acc > 20) {
      gfState.beaconError = `Ignored fix (±${acc} m): accuracy worse than 20 m — step outdoors for a stronger GPS lock.`;
      updateBeaconUi();
      return;
    }

    gfState.beaconLat = lat;
    gfState.beaconLon = lon;
    gfState.beaconAcc = acc;
    gfState.beaconError = '';
    updateBeaconMap(null);

    if (!window.supabaseClient) {
      gfState.beaconError = 'Supabase client not initialized.';
      updateBeaconUi();
      return;
    }

    const token = getBeaconTokenFromHash();
    gfState.beaconStatus = 'Sending to Supabase…';
    updateBeaconUi();

    try {
      const { error } = await window.supabaseClient.rpc('set_mobile_geofence_zone', {
        p_token: token,
        p_lat: lat,
        p_lon: lon,
        p_radius_m: Number(gfState.beaconRadiusM) || 25,
        p_accuracy_m: acc
      });
      if (error) {
        gfState.beaconError = error.message.includes('Invalid pairing token')
          ? 'Bad QR, scan again'
          : `Sync failed (${error.code || 'err'}): ${error.message}`;
        gfState.beaconStatus = 'Failed to update zone.';
      } else {
        gfState.beaconLastSentMs = Date.now();
        gfState.beaconStatus = `✓ Synced at ${new Date().toLocaleTimeString()} (R=${gfState.beaconRadiusM} m)`;
      }
    } catch (e) {
      gfState.beaconError = e.message || 'Network error';
      gfState.beaconStatus = 'Failed to update zone.';
    }
    updateBeaconUi();
  }

  async function pollBeaconStatus() {
    if (!window.supabaseClient) return;
    const token = getBeaconTokenFromHash();
    try {
      const { data, error } = await window.supabaseClient.rpc('get_beacon_status', { p_token: token });
      if (error) {
        if (error.message && error.message.includes('Invalid pairing token')) {
          gfState.beaconBadToken = true;
          gfState.beaconPairStatus = 'Bad QR, scan again';
          gfState.beaconError = 'Bad QR, scan again';
        }
        updateBeaconUi();
        return;
      }
      gfState.beaconBadToken = false;
      const reading = data && data.reading;
      const zone = data && data.zone;
      if (!reading) {
        gfState.beaconPairStatus = 'Waiting for tracker';
        gfState.beaconTrackerDistM = null;
        gfState.beaconTrackerInZone = null;
      } else {
        const ageMs = Math.max(0, Date.now() - Date.parse(reading.created_at));
        const hasCoords = reading.has_fix !== false && typeof reading.lat === 'number' && typeof reading.lon === 'number';
        if (ageMs >= 15000) {
          gfState.beaconPairStatus = 'Waiting for tracker';
        } else if (!hasCoords) {
          gfState.beaconPairStatus = 'Tracker has no GPS fix';
        } else {
          gfState.beaconPairStatus = 'Paired';
          const zLat = gfState.beaconLat != null ? gfState.beaconLat : (zone ? zone.lat : G.KIOSK_LAT);
          const zLon = gfState.beaconLon != null ? gfState.beaconLon : (zone ? zone.lon : G.KIOSK_LON);
          gfState.beaconTrackerDistM = G.haversineMeters(zLat, zLon, reading.lat, reading.lon);
          gfState.beaconTrackerInZone = !!reading.in_zone;
        }
      }
      updateBeaconMap(reading);
      updateBeaconUi();
    } catch (e) {}
  }

  window.gfBeaconRadiusChange = (val) => {
    const r = Math.max(10, Math.min(100, Number(val) || 25));
    gfState.beaconRadiusM = r;
    animateBeaconRadius(r);
    updateBeaconUi();
  };

  window.gfBeaconToggleWatch = async () => {
    if (gfState.beaconWatchId != null) {
      navigator.geolocation.clearWatch(gfState.beaconWatchId);
      gfState.beaconWatchId = null;
      await releaseWakeLock();
      gfState.beaconStatus = 'Beacon stopped.';
      updateBeaconUi();
      return;
    }
    if (!navigator.geolocation) {
      gfState.beaconError = 'Geolocation is not supported by this browser.';
      updateBeaconUi();
      return;
    }
    await acquireWakeLock();
    gfState.beaconError = '';
    gfState.beaconStatus = 'Starting high-accuracy GPS beacon…';
    updateBeaconUi();
    gfState.beaconWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        const now = Date.now();
        if (now - gfState.beaconLastSentMs >= 2000) {
          pushPhoneLocation(pos);
        } else if (Number.isFinite(pos.coords.accuracy) && pos.coords.accuracy <= 20) {
          gfState.beaconLat = pos.coords.latitude;
          gfState.beaconLon = pos.coords.longitude;
          gfState.beaconAcc = Math.round(pos.coords.accuracy);
          updateBeaconMap(null);
          updateBeaconUi();
        }
      },
      (err) => {
        gfState.beaconError = `GPS error: ${err.message}`;
        updateBeaconUi();
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  window.renderMobileBeaconPage = () => {
    if (!gfState.beaconPollTimer) {
      pollBeaconStatus();
      gfState.beaconPollTimer = setInterval(pollBeaconStatus, 2000);
    }
    setTimeout(() => {
      updateBeaconMap(null);
      updateBeaconUi();
    }, 40);
    return `
      <div class="wrap gf-beacon-wrap">
        <div class="card gf-beacon-card">
          <div class="gf-beacon-head">
            <div>
              <span class="k">LumenGrove · Mobile GPS Beacon</span>
              <h1 tabindex="-1">📱 Phone Geofence Center</h1>
            </div>
            <span id="gf-beacon-pair-badge" class="sd-badge sd-badge-warn">Waiting for tracker</span>
          </div>
          <div class="gf-beacon-info">
            <div>
              <small>Phone GPS</small>
              <div id="gf-beacon-coords" class="gf-beacon-mono">Waiting for phone GPS fix…</div>
            </div>
            <div>
              <small>Tracker Distance</small>
              <div id="gf-beacon-dist" class="gf-beacon-mono">--</div>
            </div>
          </div>
          <div id="gf-beacon-error" class="sd-notice-warn" role="alert" style="display:none"></div>
          <div class="gf-beacon-radius">
            <label for="gf-beacon-slider">Zone Radius: <b id="gf-beacon-radius-val">${gfState.beaconRadiusM} m</b></label>
            <input id="gf-beacon-slider" type="range" min="10" max="100" step="1" value="${gfState.beaconRadiusM}" oninput="gfBeaconRadiusChange(this.value)">
          </div>
          <button type="button" id="gf-beacon-watch-btn" class="btn plug gf-beacon-btn" onclick="gfBeaconToggleWatch()">▶ Start beacon</button>
          <p id="gf-beacon-status" class="gf-beacon-status"></p>
          <div id="gf-beacon-map" class="gf-beacon-map" aria-label="Phone beacon and ESP32 tracker map"></div>
        </div>
      </div>
    `;
  };
})();
