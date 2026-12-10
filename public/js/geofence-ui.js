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
    zoneAccuracyM: null,
    geoStatus: 'pending', // 'pending' | 'ready' | 'denied' | 'unsupported'
    geoRequested: false,
    markers: {},
    trails: {},
    animFrames: {},
    realtimeChan: null,
    livePollTimer: null,
    simTimer: null,
    ageTimer: null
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

  function updateZoneOverlayOnMap(recenter) {
    const coordsEl = document.getElementById('gf-zone-coords');
    if (coordsEl) {
      const accTxt = gfState.zoneAccuracyM != null ? ` (±${gfState.zoneAccuracyM} m)` : '';
      const srcTxt = gfState.geoStatus === 'ready' ? 'Laptop GPS' : 'Fallback';
      coordsEl.textContent = `Zone (${srcTxt}): ${gfState.zoneLat.toFixed(6)}, ${gfState.zoneLon.toFixed(6)}${accTxt} · R=${G.ZONE_RADIUS_M} m`;
    }
    if (!gfState.map) return;

    const center = [gfState.zoneLat, gfState.zoneLon];
    const zonePopup = gfState.geoStatus === 'ready'
      ? `<b>Laptop Zone (${G.ZONE_RADIUS_M} m)</b><br>${gfState.zoneLat.toFixed(6)}, ${gfState.zoneLon.toFixed(6)}`
      : `<b>Kiosk Zone (${G.ZONE_RADIUS_M} m)</b>`;

    if (gfState.zoneCircle) {
      gfState.zoneCircle.setLatLng(center);
      gfState.zoneCircle.setRadius(G.ZONE_RADIUS_M);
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

  function requestLaptopGeolocation(force) {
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
        gfState.zoneLat = pos.coords.latitude;
        gfState.zoneLon = pos.coords.longitude;
        gfState.zoneAccuracyM = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
        gfState.geoStatus = 'ready';
        store.setZoneCenter(gfState.zoneLat, gfState.zoneLon);
        sim.setZoneCenter(gfState.zoneLat, gfState.zoneLon);
        updateZoneOverlayOnMap(true);
        if (window.S && window.S.adminTab === 'geofence') {
          renderGeofenceLiveRegions();
        }
      },
      (err) => {
        gfState.geoStatus = 'denied';
        if (!gfState.errorMsg) {
          gfState.errorMsg = `Browser location unavailable (${err.message}); using fallback zone center.`;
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

    requestLaptopGeolocation(false);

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
      if (typeof b.lat !== 'number' || typeof b.lon !== 'number') return;
      const meta = statusInfo(b.status);
      const color = getCssColor(meta.colorVar, '#4ade80');

      const popupHtml = `<b>${b.bank_id}</b><br>${meta.shape} ${b.status}${b.distanceM != null ? ` (${b.distanceM} m)` : ''}`;
      if (!gfState.markers[b.bank_id]) {
        const marker = window.L.circleMarker([b.lat, b.lon], {
          radius: 9,
          color: getCssColor('--fg', '#fff'),
          fillColor: color,
          fillOpacity: 0.95,
          weight: 2
        }).addTo(gfState.map).bindPopup(popupHtml);
        marker.on('click', () => window.gfSelectBank(b.bank_id));
        gfState.markers[b.bank_id] = marker;
      } else {
        const m = gfState.markers[b.bank_id];
        m.setStyle({ fillColor: color });
        m.setPopupContent(popupHtml);
        animateMarkerTo(b.bank_id, m, [b.lat, b.lon]);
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
      if (gfState.livePollTimer) {
        clearInterval(gfState.livePollTimer);
        gfState.livePollTimer = null;
      }
      gfState.livePollTimer = setInterval(async () => {
        if (gfState.sourceMode !== 'live' || !hasLiveAuth()) return;
        try {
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
        zoneRadiusM: G.ZONE_RADIUS_M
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

  window.gfLocateLaptop = () => {
    gfState.errorMsg = '';
    requestLaptopGeolocation(true);
  };

  window.gfSetSource = (mode) => {
    if (mode === 'live' && !hasLiveAuth()) {
      if (typeof window.toast === 'function') window.toast('Live mode requires signed-in Supabase admin');
      return;
    }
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
    if (!gfState.simTimer && gfState.sourceMode === 'simulator') {
      startSimulatorLoop();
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
          <button type="button" class="btn btn-sm g" id="gf-locate-btn" onclick="gfLocateLaptop()">Locate Laptop</button>
        </div>
        <small id="gf-zone-coords">Zone (${gfState.geoStatus === 'ready' ? 'Laptop GPS' : 'Fallback'}): ${gfState.zoneLat.toFixed(6)}, ${gfState.zoneLon.toFixed(6)} · R=${G.ZONE_RADIUS_M} m</small>
      </div>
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
})();
