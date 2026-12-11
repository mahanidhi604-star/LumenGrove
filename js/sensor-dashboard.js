// js/sensor-dashboard.js - Live Sensor Dashboard (Live, Overview, Operations, Complaints)
(function () {
  const C = window.LumenSensorConfig;
  const Core = window.LumenSensorCore;
  if (!C || !Core) return;

  const THRESHOLD_STORAGE_KEY = 'lg_sensor_thresholds_override';
  function loadThresholdOverrides() {
    try {
      const raw = localStorage.getItem(THRESHOLD_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  const savedOverrides = loadThresholdOverrides();
  const store = new Core.TelemetryStore({ thresholdOverrides: savedOverrides });
  const sim = new C.LumenSimulator({ seed: 101 });

  const state = {
    stationId: C.PHYSICAL_STATION_ID,
    channel: 'pack_v',
    windowSec: 300, // 5 min default
    paused: false,
    liveMode: false, // Default to Simulated until user switches to Live (requires real auth)
    showTable: false,
    uplot: null,
    lastAlertCount: 0,
    lastTheme: null,
    realtimeSub: null,
    tickTimer: null,
    ratingEdited: !!(savedOverrides && savedOverrides.ratingEdited),
    ratedA: (savedOverrides && savedOverrides.gridChargerRatedA) || C.GRID_CHARGER_RATED_A,
    editChannelId: 'pack_temp',
    customThresholds: (savedOverrides && savedOverrides.channels) || {},
    drawContext: { t: {}, events: [], colors: {} },
    exportChannels: ['solar_v', 'solar_i', 'pack_v', 'pack_i', 'pack_temp', 'wifi_rssi']
  };

  // Seed initial 5 minutes (60 points @ 5s) of realistic history for all 4 stations
  function seedInitialHistory() {
    if (store.stations[C.PHYSICAL_STATION_ID]) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const stationIds = (window.ST || []).map(s => s.id);
    if (!stationIds.includes(C.PHYSICAL_STATION_ID)) stationIds.unshift(C.PHYSICAL_STATION_ID);
    stationIds.forEach(stId => {
      for (let i = 60; i >= 1; i--) {
        const rows = sim.step(stId, nowSec - i * C.SAMPLE_INTERVAL_SEC);
        store.pushReadings(rows, { isLive: false });
      }
    });
  }

  function isRealStaffSession() {
    return !!(window.S && window.S.u && !window.S.isDemo && window.supabaseClient &&
      (window.S.u.role === 'super_admin' || window.S.u.role === 'technician'));
  }

  function getStationBadgeInfo(stId) {
    if (stId !== C.PHYSICAL_STATION_ID) {
      return { key: 'simulated', label: t('sd_simulated'), shape: '◇', cls: 'sd-badge-sim' };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (state.liveMode && !store.shouldFallback(stId, nowSec, true)) {
      return { key: 'live', label: t('sd_live_hardware'), shape: '●', cls: 'sd-badge-live' };
    }
    if (state.liveMode && store.shouldFallback(stId, nowSec, true)) {
      return { key: 'fallback', label: t('sd_fallback'), shape: '▲', cls: 'sd-badge-warn' };
    }
    return { key: 'live_hw_sim', label: t('sd_live_hardware'), shape: '●', cls: 'sd-badge-hw' };
  }

  function statusMeta(status) {
    if (status === 'critical') return { shape: '◆', text: t('sd_status_critical'), cls: 'crit' };
    if (status === 'warning') return { shape: '▲', text: t('sd_status_warning'), cls: 'warn' };
    if (status === 'offline') return { shape: '○', text: t('sd_status_offline'), cls: 'off' };
    return { shape: '●', text: t('sd_status_ok'), cls: 'ok' };
  }

  function formatChannelValue(stId, chObj) {
    const st = store.stations[stId];
    const latest = st && st.latest[chObj.id];
    if (!latest) return '--';
    if (chObj.id === 'battery_pct' && st.batteryMeta) {
      return st.batteryMeta.displayText;
    }
    if (typeof latest.value === 'number') {
      const v = Number.isInteger(latest.value) ? latest.value : latest.value.toFixed(2);
      return chObj.unit ? `${v} ${chObj.unit}` : `${v}`;
    }
    return String(latest.value);
  }

  function getVisibleChannels(stId) {
    const st = store.stations[stId];
    return C.CHANNELS.filter(ch => {
      if (ch.id === 'panel_temp') {
        return !!(st && st.latest.panel_temp);
      }
      return true;
    });
  }

  function getThemeColors() {
    const cs = getComputedStyle(document.documentElement);
    return {
      fg: cs.getPropertyValue('--fg').trim() || '#f3ecd8',
      mut: cs.getPropertyValue('--mut').trim() || '#b9bfa4',
      card: cs.getPropertyValue('--card').trim() || '#27301e',
      ac: cs.getPropertyValue('--ac').trim() || '#f08a24',
      ac2: cs.getPropertyValue('--ac2').trim() || '#c9d86a',
      ln: cs.getPropertyValue('--ln').trim() || '#3b4730',
      ok: cs.getPropertyValue('--ok').trim() || '#4ade80',
      warn: cs.getPropertyValue('--warn').trim() || '#f59e0b',
      crit: cs.getPropertyValue('--crit').trim() || '#f87171'
    };
  }

  function drawSparkline(canvas, tsArr, valArr, status) {
    if (!canvas || !valArr || valArr.length < 2) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const colors = getThemeColors();
    ctx.clearRect(0, 0, w, h);

    const slice = valArr.slice(-36);
    let min = Math.min(...slice);
    let max = Math.max(...slice);
    if (max - min < 0.001) { min -= 1; max += 1; }

    ctx.strokeStyle = status === 'critical' ? colors.crit : status === 'warning' ? colors.warn : status === 'offline' ? colors.mut : colors.ac2;
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    for (let i = 0; i < slice.length; i++) {
      const x = (i / (slice.length - 1)) * (w - 4) + 2;
      const y = h - 3 - ((slice[i] - min) / (max - min)) * (h - 6);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function drawGeofenceMap(canvas, stId) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const colors = getThemeColors();
    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) * 0.36;

    // Fence circle (650m RVCE perimeter)
    ctx.strokeStyle = colors.ac2;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Campus center dot
    ctx.fillStyle = colors.mut;
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fill();

    const st = store.stations[stId];
    const gf = C.CAMPUS_GEOFENCE;
    const lat = st && st.latest.tracker_lat ? st.latest.tracker_lat.value : gf.lat;
    const lon = st && st.latest.tracker_lon ? st.latest.tracker_lon.value : gf.lon;
    const dx = ((lon - gf.lon) * 111320 * Math.cos(gf.lat * Math.PI / 180)) / gf.radiusM;
    const dy = -((lat - gf.lat) * 111320) / gf.radiusM;
    const px = Math.max(10, Math.min(w - 10, cx + dx * r));
    const py = Math.max(10, Math.min(h - 10, cy + dy * r));

    const isOut = st && st.geofenceOutside;
    ctx.fillStyle = isOut ? colors.crit : colors.ok;
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = colors.fg;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  function renderMainChart() {
    const mount = document.getElementById('sd-uplot-mount');
    if (!mount || typeof window.uPlot !== 'function') return;

    const chObj = C.CHANNELS.find(c => c.id === state.channel) || C.CHANNELS[0];
    const nowSec = Math.floor(Date.now() / 1000);
    const maxPts = state.windowSec >= 86400 ? 360 : state.windowSec >= 3600 ? 300 : 240;
    const series = store.getSeries(state.stationId, state.channel, state.windowSec, nowSec, maxPts);

    const colors = getThemeColors();
    const t = store.thresholds[state.channel] || {};
    const events = store.events.filter(e =>
      e.station_id === state.stationId &&
      (e.type === 'source_change' || e.type === 'geofence_outside' || e.type === 'geofence_inside') &&
      e.ts >= (nowSec - state.windowSec)
    );

    const xs = series.ts.length ? series.ts : [nowSec - 5, nowSec];
    const ys = series.val.length ? series.val : [0, 0];

    // Update Min / Max / Avg stats
    const minEl = document.getElementById('sd-stat-min');
    const maxEl = document.getElementById('sd-stat-max');
    const avgEl = document.getElementById('sd-stat-avg');
    if (series.val.length && minEl && maxEl && avgEl) {
      const mn = Math.min(...series.val);
      const mx = Math.max(...series.val);
      const av = series.val.reduce((a, b) => a + b, 0) / series.val.length;
      minEl.textContent = `${mn.toFixed(2)} ${chObj.unit}`;
      maxEl.textContent = `${mx.toFixed(2)} ${chObj.unit}`;
      avgEl.textContent = `${av.toFixed(2)} ${chObj.unit}`;
    }

    const width = Math.max(280, mount.clientWidth || 640);
    const height = 280;
    state.drawContext = { t, events, colors };

    if (state.uplot && state.lastTheme === window.S.th && state.uplotChannel === state.channel) {
      state.uplot.setData([xs, ys]);
      state.uplot.setSize({ width, height });
      return;
    }

    if (state.uplot) {
      try { state.uplot.destroy(); } catch (e) {}
      state.uplot = null;
    }
    mount.innerHTML = '';

    const drawThresholdsAndEvents = (u) => {
      const ctx = u.ctx;
      const { left, top, width: bw, height: bh } = u.bbox;
      const dc = state.drawContext;
      ctx.save();

      // Horizontal threshold lines
      const lines = [
        { val: dc.t.warnHigh, color: dc.colors.warn, label: 'WARN' },
        { val: dc.t.warnLow, color: dc.colors.warn, label: 'WARN' },
        { val: dc.t.critHigh, color: dc.colors.crit, label: 'CRIT' },
        { val: dc.t.critLow, color: dc.colors.crit, label: 'CRIT' }
      ];
      lines.forEach(l => {
        if (l.val === undefined) return;
        const y = u.valToPos(l.val, 'y', true);
        if (y >= top && y <= top + bh) {
          ctx.strokeStyle = l.color;
          ctx.lineWidth = 1.25;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(left, y);
          ctx.lineTo(left + bw, y);
          ctx.stroke();
        }
      });

      // Vertical event markers (source changeover & geofence)
      dc.events.forEach(ev => {
        const x = u.valToPos(ev.ts, 'x', true);
        if (x >= left && x <= left + bw) {
          ctx.strokeStyle = ev.type === 'geofence_outside' ? dc.colors.crit : dc.colors.ac2;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x, top + bh);
          ctx.stroke();
        }
      });

      ctx.restore();
    };

    const opts = {
      width,
      height,
      scales: { x: { time: true } },
      cursor: { drag: { x: false, y: false }, points: { size: 7 } },
      series: [
        { label: 'Time' },
        {
          label: `${chObj.label}${chObj.unit ? ` (${chObj.unit})` : ''}`,
          stroke: colors.ac,
          width: 2.2,
          fill: 'transparent'
        }
      ],
      axes: [
        { stroke: colors.mut, grid: { stroke: colors.ln, width: 1 } },
        { stroke: colors.mut, grid: { stroke: colors.ln, width: 1 } }
      ],
      hooks: {
        draw: [drawThresholdsAndEvents]
      }
    };

    state.uplot = new window.uPlot(opts, [xs, ys], mount);
    state.lastTheme = window.S.th;
    state.uplotChannel = state.channel;
  }

  function updateChannelVisual(ch, prefix, nowSec) {
    const valEl = document.getElementById(`${prefix}-val-${ch.id}`);
    if (valEl) valEl.textContent = formatChannelValue(state.stationId, ch);
    const stEl = document.getElementById(`${prefix}-st-${ch.id}`);
    const status = ch.isEvent ? 'ok' : store.getChannelStatus(state.stationId, ch.id, nowSec);
    if (stEl) {
      const m = statusMeta(status);
      stEl.className = `sd-status-pill ${m.cls}`;
      stEl.textContent = `${m.shape} ${m.text}`;
    }
    if (ch.graph) {
      const spCanvas = document.getElementById(`${prefix}-sp-${ch.id}`);
      const s = store.getSeries(state.stationId, ch.id, 300, nowSec);
      drawSparkline(spCanvas, s.ts, s.val, status);
    }
  }

  function updateAllVisuals() {
    const activeTab = (window.S && window.S.adminTab) || 'live';
    const nowSec = Math.floor(Date.now() / 1000);
    const channels = getVisibleChannels(state.stationId);

    // Announce ONLY new alerts to screen readers
    const openAlerts = store.getOpenAlerts(state.stationId, nowSec);
    const srEl = document.getElementById('sd-sr-alerts');
    if (srEl && openAlerts.length > state.lastAlertCount) {
      const latestAlert = openAlerts[0];
      srEl.textContent = `Alert: ${latestAlert.label} is ${latestAlert.status}`;
    }
    state.lastAlertCount = openAlerts.length;

    // Update station badge
    const badgeEl = document.getElementById('sd-station-badge');
    if (badgeEl) {
      const b = getStationBadgeInfo(state.stationId);
      badgeEl.className = `sd-badge ${b.cls}`;
      badgeEl.textContent = `${b.shape} ${b.label}`;
    }

    if (activeTab === 'live') {
      channels.forEach(ch => { if (ch.graph) updateChannelVisual(ch, 'sd-side', nowSec); });
      renderMainChart();
      if (state.showTable) renderTableAlternative();
    } else if (activeTab === 'overview') {
      channels.forEach(ch => {
        updateChannelVisual(ch, 'sd-tile', nowSec);
        const ageEl = document.getElementById(`sd-tile-age-${ch.id}`);
        const latest = store.stations[state.stationId] && store.stations[state.stationId].latest[ch.id];
        if (ageEl) ageEl.textContent = latest ? `${Math.max(0, nowSec - latest.ts)}${t('sd_ago')}` : t('sd_never');
      });
      drawGeofenceMap(document.getElementById('sd-geofence-canvas'), state.stationId);
      const srcEl = document.getElementById('sd-strip-source');
      const onlEl = document.getElementById('sd-strip-online');
      const alEl = document.getElementById('sd-strip-alerts');
      const stData = store.stations[state.stationId];
      if (srcEl) srcEl.textContent = (stData && stData.latest.source && stData.latest.source.value) || 'solar';
      const graphChs = channels.filter(c => c.graph);
      const onlineCount = graphChs.filter(c => store.getChannelStatus(state.stationId, c.id, nowSec) !== 'offline').length;
      if (onlEl) onlEl.textContent = `${onlineCount} / ${graphChs.length}`;
      if (alEl) alEl.textContent = String(openAlerts.length);
    }
  }

  function renderTableAlternative() {
    const tbody = document.getElementById('sd-table-body');
    if (!tbody) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const s = store.getSeries(state.stationId, state.channel, state.windowSec, nowSec);
    const chObj = C.CHANNELS.find(c => c.id === state.channel) || C.CHANNELS[0];
    const lastRows = [];
    for (let i = Math.max(0, s.ts.length - 12); i < s.ts.length; i++) {
      lastRows.unshift(`<tr><td>${new Date(s.ts[i] * 1000).toLocaleTimeString()}</td><td>${Number(s.val[i]).toFixed(2)} ${chObj.unit}</td></tr>`);
    }
    tbody.innerHTML = lastRows.join('') || '<tr><td colspan="2">No readings in window</td></tr>';
  }

  function startStreamLoop() {
    if (state.tickTimer) return;
    state.tickTimer = setInterval(() => {
      if (state.paused) return;
      if (!location.hash.includes('admin') && !location.hash.includes('tech')) return;
      const nowSec = Math.floor(Date.now() / 1000);
      const stationIds = (window.ST || []).map(s => s.id);
      stationIds.forEach(stId => {
        const shouldSim = !state.liveMode || stId !== C.PHYSICAL_STATION_ID || store.shouldFallback(stId, nowSec, state.liveMode);
        if (shouldSim) {
          const rows = sim.step(stId, nowSec);
          store.pushReadings(rows, { isLive: false });
        }
      });
      updateAllVisuals();
    }, 5000);
  }

  // Public UI controls
  window.sdSelectStation = (id) => {
    state.stationId = id;
    state.uplot = null;
    window.rerAdmin();
  };
  window.sdSelectChannel = (ch) => {
    state.channel = ch;
    window.rerAdmin();
  };
  window.sdSetWindow = (sec) => {
    state.windowSec = Number(sec) || 300;
    if (state.liveMode && isRealStaffSession()) {
      window.sdLoadLiveHistory();
    }
    window.rerAdmin();
  };
  window.sdTogglePause = () => {
    state.paused = !state.paused;
    window.rerAdmin();
  };
  window.sdToggleTable = () => {
    state.showTable = !state.showTable;
    window.rerAdmin();
  };
  window.sdToggleMode = (useLive) => {
    if (useLive && !isRealStaffSession()) {
      toast(t('sd_demo_live_locked'));
      return;
    }
    state.liveMode = !!useLive;
    if (state.liveMode) {
      window.sdStartLiveRealtime();
      window.sdLoadLiveHistory();
    } else if (state.realtimeSub && window.supabaseClient) {
      try { window.supabaseClient.removeChannel(state.realtimeSub); } catch (e) {}
      state.realtimeSub = null;
    }
    window.rerAdmin();
  };
  window.sdTriggerScenario = (scen) => {
    sim.triggerScenario(state.stationId, scen);
    const nowSec = Math.floor(Date.now() / 1000);
    // Push 3 ticks immediately so debounced alerts & hysteresis fire right away for demo!
    for (let i = 0; i < 3; i++) {
      store.pushReadings(sim.step(state.stationId, nowSec + i), { isLive: false });
    }
    toast(`Scenario: ${scen}`);
    window.rerAdmin();
  };
  window.sdSwitchTheme = (th) => {
    if (typeof window.setTheme === 'function') window.setTheme(th);
    else {
      window.S.th = th;
      document.documentElement.setAttribute('data-t', th);
    }
    state.uplot = null;
    window.rerAdmin();
  };

  window.sdSwitchLang = (lang) => {
    window.S.l = lang;
    if (typeof window.sv === 'function') window.sv('l', lang);
    document.documentElement.lang = lang;
    state.uplot = null;
    window.rerAdmin();
  };

  window.sdSelectEditChannel = (chId) => {
    state.editChannelId = chId;
    window.rerAdmin();
  };

  window.sdSaveSensorConfig = () => {
    if (!window.S || !window.S.u || window.S.u.role !== 'super_admin') return;
    const ratedInput = document.getElementById('sd-cfg-rated-a');
    const rated = ratedInput ? Number(ratedInput.value) : C.GRID_CHARGER_RATED_A;
    const chId = state.editChannelId || 'pack_temp';
    const nextCh = Object.assign({}, store.thresholds[chId] || {});
    ['warnLow', 'warnHigh', 'critLow', 'critHigh'].forEach(k => {
      const el = document.getElementById(`sd-cfg-${k}`);
      if (el && el.value !== '') nextCh[k] = Number(el.value);
    });
    state.customThresholds = Object.assign({}, state.customThresholds, { [chId]: nextCh });
    const overrides = {
      ratingEdited: true,
      gridChargerRatedA: rated > 0 ? rated : C.GRID_CHARGER_RATED_A,
      channels: state.customThresholds
    };
    localStorage.setItem(THRESHOLD_STORAGE_KEY, JSON.stringify(overrides));
    state.ratingEdited = true;
    state.ratedA = overrides.gridChargerRatedA;
    store.setThresholds(overrides);
    toast('Threshold & charger rating saved');
    window.rerAdmin();
  };

  window.sdExportRealCsv = () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const checks = Array.from(document.querySelectorAll('.sd-export-ch:checked')).map(el => el.value);
    const channels = checks.length ? checks : [state.channel];
    const winEl = document.getElementById('sd-export-win');
    const winSec = winEl ? Number(winEl.value) : state.windowSec;
    const lines = ['ts_unix,iso_time,station_id,channel,value,unit,status'];
    channels.forEach(chId => {
      const chObj = C.CHANNELS.find(c => c.id === chId) || { unit: '' };
      const s = store.getSeries(state.stationId, chId, winSec, nowSec);
      const status = store.getChannelStatus(state.stationId, chId, nowSec);
      for (let i = 0; i < s.ts.length; i++) {
        lines.push(`${s.ts[i]},${new Date(s.ts[i] * 1000).toISOString()},${state.stationId},${chId},${s.val[i]},${chObj.unit},${status}`);
      }
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lumengrove_${state.stationId}_${winSec}s_${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('Real sensor CSV exported');
  };

  window.sdStartLiveRealtime = () => {
    if (!isRealStaffSession() || state.realtimeSub) return;
    try {
      state.realtimeSub = window.supabaseClient
        .channel(`sensor_readings:${C.PHYSICAL_STATION_ID}`)
        .on('postgres_changes', {
          event: 'INSERT',
          schema: 'public',
          table: 'sensor_readings',
          filter: `station_id=eq.${C.PHYSICAL_STATION_ID}`
        }, (payload) => {
          if (payload && payload.new) {
            const row = payload.new;
            const norm = {
              ts: row.ts,
              station_id: row.station_id,
              device_id: row.device_id,
              channel: row.channel,
              value: row.value !== null && row.value !== undefined ? row.value : row.value_text
            };
            store.pushReadings([norm], { isLive: true });
            updateAllVisuals();
          }
        })
        .subscribe();
    } catch (e) {
      console.warn('Realtime sensor subscription error:', e);
    }
  };

  window.sdLoadLiveHistory = async () => {
    if (!isRealStaffSession()) return;
    try {
      const sinceIso = new Date(Date.now() - state.windowSec * 1000).toISOString();
      if (state.windowSec >= 3600) {
        const bucketSec = state.windowSec >= 86400 ? 300 : 30;
        const { data, error } = await window.supabaseClient.rpc('get_sensor_readings_downsampled', {
          p_station_id: C.PHYSICAL_STATION_ID,
          p_since: sinceIso,
          p_bucket_seconds: bucketSec
        });
        if (!error && Array.isArray(data) && data.length) {
          store.pushReadings(data, { isLive: true });
          updateAllVisuals();
          return;
        }
      }
      const { data, error } = await window.supabaseClient
        .from('sensor_readings')
        .select('ts, station_id, device_id, channel, value, value_text')
        .eq('station_id', C.PHYSICAL_STATION_ID)
        .gte('ts', sinceIso)
        .order('ts', { ascending: true })
        .limit(2000);
      if (!error && Array.isArray(data) && data.length) {
        const normalized = data.map(r => ({
          ts: r.ts,
          station_id: r.station_id,
          device_id: r.device_id,
          channel: r.channel,
          value: r.value !== null && r.value !== undefined ? r.value : r.value_text
        }));
        store.pushReadings(normalized, { isLive: true });
        updateAllVisuals();
      }
    } catch (e) {
      console.warn('Live history query warning:', e);
    }
  };

  window.renderSensorDashboard = function (isExplicitTech = false) {
    seedInitialHistory();
    startStreamLoop();

    const isHashTech = location.hash.includes('tech');
    const isTechMode = !!(isExplicitTech || isHashTech || (window.S && window.S.u && window.S.u.role === 'technician'));
    if (window.S) window.S.isTechMode = isTechMode;

    const isStaff = S.u && (S.u.role === 'super_admin' || S.u.role === 'technician');
    if (!isStaff) {
      S.adminError = 'Staff session required. Please sign in with an authorized Google account.';
      location.hash = 'admin-login';
      return PG['admin-login']();
    }

    const isSuper = S.u.role === 'super_admin' && !isTechMode;
    const validTabs = ['live', 'temperature', 'overview', 'geofence', 'operations', 'complaints'];
    const activeTab = validTabs.includes(window.S.adminTab) ? window.S.adminTab : 'live';
    window.S.adminTab = activeTab;

    const nowSec = Math.floor(Date.now() / 1000);
    const channels = getVisibleChannels(state.stationId);
    const graphChannels = channels.filter(c => c.graph);
    const currentChObj = channels.find(c => c.id === state.channel) || graphChannels[0];
    const stationBadge = getStationBadgeInfo(state.stationId);
    const openComplaintsCount = (window.S.complaints || []).filter(c => c.status === 'OPEN').length;
    const canLive = isRealStaffSession();

    setTimeout(() => updateAllVisuals(), 30);

    const stationOptions = (window.ST || []).map(s => {
      const label = s.id === C.PHYSICAL_STATION_ID ? t('sd_live_hardware') : `${s.n} (${t('sd_simulated')})`;
      return `<option value="${s.id}" ${state.stationId === s.id ? 'selected' : ''}>${label}</option>`;
    }).join('');

    const sidebarRows = graphChannels.map(ch => {
      const st = store.getChannelStatus(state.stationId, ch.id, nowSec);
      const m = statusMeta(st);
      const active = state.channel === ch.id ? 'active' : '';
      return `
        <button type="button" class="sd-side-item ${active}" onclick="sdSelectChannel('${ch.id}')">
          <div class="sd-side-top">
            <span class="sd-side-name">${t(ch.i18nKey) || ch.label}</span>
            <span id="sd-side-st-${ch.id}" class="sd-status-pill ${m.cls}">${m.shape} ${m.text}</span>
          </div>
          <div class="sd-side-bot">
            <b id="sd-side-val-${ch.id}" class="sd-side-val">${formatChannelValue(state.stationId, ch)}</b>
            <canvas id="sd-side-sp-${ch.id}" class="sd-spark" width="84" height="26" aria-hidden="true"></canvas>
          </div>
        </button>`;
    }).join('');

    const mobileChannelOptions = graphChannels.map(ch =>
      `<option value="${ch.id}" ${state.channel === ch.id ? 'selected' : ''}>${t(ch.i18nKey) || ch.label}</option>`
    ).join('');

    const liveTabHtml = `
      <div class="sd-live-layout">
        <aside class="sd-sidebar" aria-label="Sensor channels">
          <div class="sd-mobile-ch-select">
            <select aria-label="Select channel" onchange="sdSelectChannel(this.value)">${mobileChannelOptions}</select>
          </div>
          <div class="sd-side-list">${sidebarRows}</div>
        </aside>
        <section class="sd-main-panel">
          <div class="sd-graph-header">
            <div>
              <h2 class="sd-ch-title">${t(currentChObj.i18nKey) || currentChObj.label}</h2>
              <small class="sd-ch-sub">${currentChObj.source} · ${currentChObj.derived ? 'Derived' : 'Hardware'} ${currentChObj.sensorErrorOnly ? '· Sensor-error check only' : ''}</small>
            </div>
            <div class="sd-graph-controls">
              <div class="sd-win-group" role="group" aria-label="Time window">
                <button type="button" class="btn btn-sm ${state.windowSec === 60 ? '' : 'g'}" onclick="sdSetWindow(60)">1 min</button>
                <button type="button" class="btn btn-sm ${state.windowSec === 300 ? '' : 'g'}" onclick="sdSetWindow(300)">5 min</button>
                <button type="button" class="btn btn-sm ${state.windowSec === 3600 ? '' : 'g'}" onclick="sdSetWindow(3600)">1 h</button>
                <button type="button" class="btn btn-sm ${state.windowSec === 86400 ? '' : 'g'}" onclick="sdSetWindow(86400)">24 h</button>
              </div>
              <button type="button" class="btn btn-sm g" id="sd-pause-btn" onclick="sdTogglePause()">${state.paused ? t('sd_resume') : t('sd_pause')}</button>
              <button type="button" class="btn btn-sm g" id="sd-table-btn" onclick="sdToggleTable()">${t('sd_table_alt')}</button>
            </div>
          </div>
          <div class="sd-stats-strip">
            <div><span>MIN</span><b id="sd-stat-min">--</b></div>
            <div><span>MAX</span><b id="sd-stat-max">--</b></div>
            <div><span>AVG</span><b id="sd-stat-avg">--</b></div>
          </div>
          <div id="sd-uplot-mount" class="sd-uplot-mount" role="img" aria-label="${currentChObj.label} time series chart"></div>
          ${state.showTable ? `
            <div class="sd-table-alt">
              <table><thead><tr><th>Time</th><th>Value</th></tr></thead><tbody id="sd-table-body"></tbody></table>
            </div>
          ` : ''}
          ${(!state.liveMode || state.stationId !== C.PHYSICAL_STATION_ID || store.shouldFallback(state.stationId, nowSec, state.liveMode)) ? `
            <div class="sd-scenarios-bar">
              <span class="sd-scen-label">${t('sd_scenarios')}:</span>
              <button type="button" class="btn btn-sm g" onclick="sdTriggerScenario('normal')">${t('sd_scen_normal')}</button>
              <button type="button" class="btn btn-sm g" onclick="sdTriggerScenario('sunset')">${t('sd_scen_sunset')}</button>
              <button type="button" class="btn btn-sm g" onclick="sdTriggerScenario('overheat')">${t('sd_scen_overheat')}</button>
              <button type="button" class="btn btn-sm g" onclick="sdTriggerScenario('geofence_breach')">${t('sd_scen_geofence')}</button>
              <button type="button" class="btn btn-sm g" onclick="sdTriggerScenario('sensor_offline')">${t('sd_scen_offline')}</button>
              <button type="button" class="btn btn-sm g" onclick="sdTriggerScenario('wifi_drop')">${t('sd_scen_wifi')}</button>
            </div>
          ` : ''}
        </section>
      </div>
    `;

    const overviewTiles = channels.map(ch => {
      const st = ch.isEvent ? 'ok' : store.getChannelStatus(state.stationId, ch.id, nowSec);
      const m = statusMeta(st);
      const latest = store.stations[state.stationId] && store.stations[state.stationId].latest[ch.id];
      const ageTxt = latest ? `${Math.max(0, nowSec - latest.ts)}s ago` : 'never';
      return `
        <div class="card sd-tile" onclick="${ch.graph ? `sdSelectChannel('${ch.id}');switchAdminTab('live')` : ''}">
          <div class="sd-tile-head">
            <span>${t(ch.i18nKey) || ch.label}</span>
            <span id="sd-tile-st-${ch.id}" class="sd-status-pill ${m.cls}">${m.shape} ${m.text}</span>
          </div>
          <div id="sd-tile-val-${ch.id}" class="sd-tile-val">${formatChannelValue(state.stationId, ch)}</div>
          ${ch.graph ? `<canvas id="sd-tile-sp-${ch.id}" class="sd-spark-lg" width="180" height="36" aria-hidden="true"></canvas>` : ''}
          <div class="sd-tile-foot">
            <small>${ch.source}</small>
            <small id="sd-tile-age-${ch.id}">${ageTxt}</small>
          </div>
        </div>`;
    }).join('');

    const eventRows = store.events.filter(e => e.station_id === state.stationId).slice(0, 15).map(e => `
      <tr>
        <td>${new Date(e.ts * 1000).toLocaleTimeString()}</td>
        <td>${e.type}</td>
        <td>${e.channel}</td>
        <td>${escapeHtml(e.detail)}</td>
      </tr>`).join('') || `<tr><td colspan="4">${t('sd_no_events')}</td></tr>`;

    const overviewTabHtml = `
      <div class="sd-overview-strip">
        <div class="card sd-kpi"><span>${t('sd_power_source')}</span><b id="sd-strip-source">--</b></div>
        <div class="card sd-kpi"><span>${t('sd_sensors_online')}</span><b id="sd-strip-online">--</b></div>
        <div class="card sd-kpi"><span>${t('sd_open_alerts')}</span><b id="sd-strip-alerts">0</b></div>
      </div>
      <div class="sd-tile-grid">${overviewTiles}</div>
      <div class="sd-events-grid">
        <div class="card">
          <h3>${t('sd_events_timeline')}</h3>
          <div class="tw"><table><thead><tr><th>Time</th><th>Event</th><th>Channel</th><th>Detail</th></tr></thead><tbody>${eventRows}</tbody></table></div>
        </div>
        <div class="card sd-geofence-card">
          <h3>Campus Geofence (650m RVCE)</h3>
          <canvas id="sd-geofence-canvas" width="240" height="200" aria-label="RVCE 650m Geofence Map"></canvas>
          <small>HDOP &gt; 5 fixes ignored · 3-fix hysteresis</small>
        </div>
      </div>
    `;

    const exportChecks = graphChannels.map(ch => `
      <label class="sd-chk"><input type="checkbox" class="sd-export-ch" value="${ch.id}" ${state.exportChannels.includes(ch.id) ? 'checked' : ''}> ${ch.id}</label>
    `).join('');

    const editCh = state.editChannelId || 'pack_temp';
    const editThr = store.thresholds[editCh] || {};
    const thresholdChannelOpts = graphChannels.map(ch =>
      `<option value="${ch.id}" ${editCh === ch.id ? 'selected' : ''}>${ch.id}</option>`
    ).join('');

    const operationsTabHtml = `
      <div class="sd-ops-grid">
        <div class="card sd-ops-wide">
          <h3>${t('sd_fleet_summary')}</h3>
          ${typeof renderStationTable === 'function' ? renderStationTable() : ''}
        </div>
        <div class="card sd-ops-wide">
          <h3>${t('sd_service_queue')}</h3>
          ${typeof renderTechnicianSlotMatrix === 'function' ? renderTechnicianSlotMatrix(state.stationId) : ''}
        </div>
        <div class="card">
          <h3>${t('sd_export_csv')}</h3>
          <div class="sd-export-box">
            <div class="sd-export-chs">${exportChecks}</div>
            <div class="sd-export-actions">
              <select id="sd-export-win" aria-label="Export window">
                <option value="60">1 min</option>
                <option value="300" selected>5 min</option>
                <option value="3600">1 h</option>
                <option value="86400">24 h</option>
              </select>
              <button type="button" class="btn btn-sm" id="sd-csv-btn" onclick="sdExportRealCsv()">${t('sd_export_csv')}</button>
            </div>
          </div>
          <h3 style="margin-top:18px">${t('sd_security_events')}</h3>
          <div class="tw"><table><thead><tr><th>Time</th><th>Type</th><th>Detail</th></tr></thead><tbody>${
            store.events.slice(0, 8).map(e => `<tr><td>${new Date(e.ts * 1000).toLocaleTimeString()}</td><td>${e.type}</td><td>${escapeHtml(e.detail)}</td></tr>`).join('') ||
            `<tr><td colspan="3">${t('sd_no_events')}</td></tr>`
          }</tbody></table></div>
        </div>
        ${isSuper ? `
          <div class="card">
            <h3>${t('sd_pricing_rules')}</h3>
            <div class="sd-pricing-row"><span>Rate (₹/hr)</span><div><button type="button" class="btn btn-sm g" onclick="adjustPricing('rate',-5)">-</button> <b id="disp-rate">₹ ${PR.rate}</b> <button type="button" class="btn btn-sm g" onclick="adjustPricing('rate',5)">+</button></div></div>
            <div class="sd-pricing-row"><span>Grace (min)</span><div><button type="button" class="btn btn-sm g" onclick="adjustPricing('grace',-5)">-</button> <b id="disp-grace">${PR.grace} m</b> <button type="button" class="btn btn-sm g" onclick="adjustPricing('grace',5)">+</button></div></div>
            <div class="sd-pricing-row"><span>Late Fee (₹/hr)</span><div><button type="button" class="btn btn-sm g" onclick="adjustPricing('late',-5)">-</button> <b id="disp-late">₹ ${PR.late}</b> <button type="button" class="btn btn-sm g" onclick="adjustPricing('late',5)">+</button></div></div>
            <button type="button" class="btn btn-sm" style="margin-top:10px" onclick="commitPricingToSupabase()">Commit Pricing Policy</button>
            <h3 style="margin-top:18px">${t('sd_edit_channel')} &amp; GRID_CHARGER_RATED_A</h3>
            ${!state.ratingEdited ? `<p class="sd-notice-warn" role="note">▲ ${t('sd_placeholder_notice')}</p>` : ''}
            <label>GRID_CHARGER_RATED_A (A) <input id="sd-cfg-rated-a" type="number" step="0.1" value="${state.ratedA}"></label>
            <label>Channel <select id="sd-cfg-ch-select" onchange="sdSelectEditChannel(this.value)">${thresholdChannelOpts}</select></label>
            <div class="sd-thresh-grid">
              <label>Warn Low <input id="sd-cfg-warnLow" type="number" step="0.1" value="${editThr.warnLow ?? ''}"></label>
              <label>Warn High <input id="sd-cfg-warnHigh" type="number" step="0.1" value="${editThr.warnHigh ?? ''}"></label>
              <label>Crit Low <input id="sd-cfg-critLow" type="number" step="0.1" value="${editThr.critLow ?? ''}"></label>
              <label>Crit High <input id="sd-cfg-critHigh" type="number" step="0.1" value="${editThr.critHigh ?? ''}"></label>
            </div>
            <button type="button" class="btn btn-sm" style="margin-top:10px" onclick="sdSaveSensorConfig()">${t('sd_save_thresholds')}</button>
          </div>
        ` : ''}
      </div>
    `;

    const complaintsTabHtml = typeof renderComplaintsHub === 'function' ? renderComplaintsHub() : '<div class="card">Complaints Hub unavailable</div>';

    return `
      <div class="sd-shell" data-station="${state.stationId}">
        <div id="sd-sr-alerts" class="sr-only" role="alert" aria-live="assertive"></div>
        <header class="sd-topbar">
          <div class="sd-brand">
            <b>LumenGrove</b>
            <span class="sd-role-tag">${isSuper ? 'SUPER ADMIN' : 'TECHNICIAN'}</span>
          </div>
          <nav class="sd-tabs" aria-label="Sensor Dashboard Tabs">
            <button type="button" class="sd-tab ${activeTab === 'live' ? 'active' : ''}" onclick="switchAdminTab('live')">${t('sd_tab_live')}</button>
            <button type="button" class="sd-tab ${activeTab === 'temperature' ? 'active' : ''}" onclick="switchAdminTab('temperature')">Temperature <span id="sd-tab-temp-pill" class="sd-temp-pill" style="display:none"></span></button>
            <button type="button" class="sd-tab ${activeTab === 'overview' ? 'active' : ''}" onclick="switchAdminTab('overview')">${t('sd_tab_overview')}</button>
            <button type="button" class="sd-tab ${activeTab === 'geofence' ? 'active' : ''}" onclick="switchAdminTab('geofence')">${t('sd_tab_geofence') || 'Geofence'}</button>
            <button type="button" class="sd-tab ${activeTab === 'operations' ? 'active' : ''}" onclick="switchAdminTab('operations')">${t('sd_tab_operations')}</button>
            <button type="button" class="sd-tab ${activeTab === 'complaints' ? 'active' : ''}" onclick="switchAdminTab('complaints')">${t('sd_tab_complaints')} (${openComplaintsCount})</button>
          </nav>
          <div class="sd-controls">
            <select id="sd-station-select" aria-label="Select Station" onchange="sdSelectStation(this.value)">${stationOptions}</select>
            <span id="sd-station-badge" class="sd-badge ${stationBadge.cls}">${stationBadge.shape} ${stationBadge.label}</span>
            <div class="sd-mode-toggle" title="${canLive ? 'Toggle Live / Simulated' : t('sd_demo_live_locked')}">
              <button type="button" class="btn btn-sm ${!state.liveMode ? '' : 'g'}" onclick="sdToggleMode(false)">${t('sd_sim_badge')}</button>
              <button type="button" class="btn btn-sm ${state.liveMode ? '' : 'g'}" ${canLive ? '' : 'disabled'} onclick="sdToggleMode(true)">${t('sd_live_badge')}</button>
            </div>
            <select aria-label="Theme" onchange="sdSwitchTheme(this.value)">
              <option value="olive" ${window.S.th === 'olive' ? 'selected' : ''}>Olive Night</option>
              <option value="amber" ${window.S.th === 'amber' ? 'selected' : ''}>Amber Sun</option>
            </select>
            <select aria-label="Language" onchange="sdSwitchLang(this.value)">
              <option value="en" ${window.S.l === 'en' ? 'selected' : ''}>EN</option>
              <option value="kn" ${window.S.l === 'kn' ? 'selected' : ''}>KN</option>
              <option value="hi" ${window.S.l === 'hi' ? 'selected' : ''}>HI</option>
            </select>
            <button type="button" class="btn btn-sm g" onclick="location.hash='app-home';go(1);">${t('sd_portal')}</button>
            <button type="button" class="btn btn-sm g" onclick="signOut()">${t('sd_sign_out')}</button>
          </div>
        </header>
        <main class="sd-body">
          ${activeTab === 'live' ? liveTabHtml : activeTab === 'temperature' ? (typeof renderTemperatureTab === 'function' ? renderTemperatureTab() : '') : activeTab === 'overview' ? overviewTabHtml : activeTab === 'geofence' ? (typeof renderGeofenceTab === 'function' ? renderGeofenceTab() : '') : activeTab === 'operations' ? operationsTabHtml : complaintsTabHtml}
        </main>
      </div>
    `;
  };
})();
