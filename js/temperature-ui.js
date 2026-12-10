// js/temperature-ui.js - Real-Time Thermal Probe Telemetry Tab for LumenGrove Admin
(function () {
  const TEMP_STATE = {
    readings: [],
    loading: false,
    error: null,
    realtimeStatus: 'CONNECTING',
    realtimeSubscribed: false,
    pollTimer: null,
    channel: null,
    lastFetchAt: 0
  };

  function toFahrenheit(c) {
    return (Number(c) * 9) / 5 + 32;
  }

  function getThermalStatus(tempC) {
    const c = Number(tempC);
    if (!Number.isFinite(c)) return { label: 'WAITING', cls: 'warn', color: '#94a3b8' };
    if (c >= 45) return { label: 'OVERHEAT_WARN', cls: 'crit', color: '#ef4444' };
    if (c >= 38) return { label: 'WARM', cls: 'warn', color: '#f59e0b' };
    return { label: 'NORMAL', cls: 'ok', color: '#34d399' };
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch (e) {
      return String(iso);
    }
  }

  function fmtAgo(iso) {
    if (!iso) return 'No data yet';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 3) return 'Just now';
    if (diffSec < 60) return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    return `${Math.floor(mins / 60)}h ago`;
  }

  async function fetchLatestTemperatureReadings() {
    if (!window.supabaseClient) return;
    TEMP_STATE.loading = TEMP_STATE.readings.length === 0;
    try {
      const { data, error } = await window.supabaseClient
        .from('station_telemetry')
        .select('id, station_id, panel_temp_c, created_at')
        .order('created_at', { ascending: false })
        .limit(25);

      if (error) {
        TEMP_STATE.error = error.message || 'Failed to query station_telemetry';
      } else if (Array.isArray(data)) {
        TEMP_STATE.readings = data;
        TEMP_STATE.error = null;
        TEMP_STATE.lastFetchAt = Date.now();
      }
    } catch (e) {
      TEMP_STATE.error = e.message || 'Network error';
    } finally {
      TEMP_STATE.loading = false;
      updateTemperatureLiveRegions();
    }
  }

  function initTemperatureRealtime() {
    if (!window.supabaseClient) {
      setTimeout(initTemperatureRealtime, 800);
      return;
    }
    if (TEMP_STATE.realtimeSubscribed) return;
    TEMP_STATE.realtimeSubscribed = true;

    try {
      const channel = window.supabaseClient
        .channel('station_telemetry_live')
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'station_telemetry' },
          payload => {
            const row = payload && payload.new;
            if (!row || row.panel_temp_c === undefined || row.panel_temp_c === null) return;
            // Prepend new reading and deduplicate by id
            const filtered = TEMP_STATE.readings.filter(r => r.id !== row.id);
            TEMP_STATE.readings = [row, ...filtered].slice(0, 25);
            TEMP_STATE.error = null;
            TEMP_STATE.lastFetchAt = Date.now();
            updateTemperatureLiveRegions();
          }
        )
        .subscribe(status => {
          TEMP_STATE.realtimeStatus = status === 'SUBSCRIBED' ? 'LIVE' : status;
          updateTemperatureLiveRegions();
        });
      TEMP_STATE.channel = channel;
    } catch (e) {
      TEMP_STATE.realtimeStatus = 'POLLING';
    }
  }

  function ensureAutoPolling() {
    if (TEMP_STATE.pollTimer) return;
    TEMP_STATE.pollTimer = setInterval(() => {
      const onAdmin = location.hash === '#admin' || location.hash === '#technician' || location.hash === '#tech';
      if (!onAdmin) return;
      fetchLatestTemperatureReadings();
    }, 2500);
  }

  function updateTemperatureLiveRegions() {
    const latest = TEMP_STATE.readings[0] || null;
    const hasData = !!(latest && latest.panel_temp_c !== null && latest.panel_temp_c !== undefined);
    const tempC = hasData ? Number(latest.panel_temp_c) : null;
    const tempF = hasData ? toFahrenheit(tempC) : null;
    const status = getThermalStatus(tempC);

    // Update navbar tab pill if present
    const navPill = document.getElementById('sd-tab-temp-pill');
    if (navPill) {
      navPill.textContent = hasData ? `${tempC.toFixed(1)}°C` : '';
      navPill.style.display = hasData ? 'inline-block' : 'none';
    }

    const root = document.getElementById('temp-live-root');
    if (!root) return;

    const cEl = document.getElementById('temp-val-c');
    const fEl = document.getElementById('temp-val-f');
    const badgeEl = document.getElementById('temp-status-badge');
    const metaEl = document.getElementById('temp-meta-info');
    const syncEl = document.getElementById('temp-sync-badge');
    const tbodyEl = document.getElementById('temp-history-body');

    if (cEl) cEl.textContent = hasData ? `${tempC.toFixed(2)} °C` : '--.-- °C';
    if (fEl) fEl.textContent = hasData ? `${tempF.toFixed(2)} °F` : '--.-- °F';

    if (badgeEl) {
      badgeEl.textContent = status.label;
      badgeEl.className = `sd-status-pill ${status.cls}`;
    }

    if (syncEl) {
      const isLive = TEMP_STATE.realtimeStatus === 'LIVE';
      syncEl.textContent = isLive ? '● REALTIME STREAM ACTIVE' : '● AUTO-POLLING (2.5s)';
    }

    if (metaEl) {
      if (TEMP_STATE.error) {
        metaEl.textContent = `Query notice: ${TEMP_STATE.error}`;
      } else if (hasData) {
        metaEl.textContent = `Station: ${latest.station_id || 'library'} · Updated ${fmtTime(latest.created_at)} (${fmtAgo(latest.created_at)})`;
      } else {
        metaEl.textContent = TEMP_STATE.loading
          ? 'Fetching latest DS18B20 readings from Supabase...'
          : 'Waiting for ESP32 DS18B20 temperature telemetry...';
      }
    }

    if (tbodyEl) {
      if (TEMP_STATE.readings.length === 0) {
        tbodyEl.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--mut)">No temperature telemetry rows recorded yet. Power on the ESP32 probe to stream readings.</td></tr>`;
      } else {
        tbodyEl.innerHTML = TEMP_STATE.readings
          .map((row, idx) => {
            const c = Number(row.panel_temp_c);
            const f = toFahrenheit(c);
            const st = getThermalStatus(c);
            return `<tr class="${idx === 0 ? 'temp-row-latest' : ''}">
              <td>${fmtTime(row.created_at)} <small style="color:var(--mut)">(${fmtAgo(row.created_at)})</small></td>
              <td><b>${row.station_id || 'library'}</b></td>
              <td><b style="font-family:'Barlow Condensed',monospace;font-size:1.05rem">${c.toFixed(2)} °C</b></td>
              <td><b style="font-family:'Barlow Condensed',monospace;font-size:1.05rem;color:var(--ac)">${f.toFixed(2)} °F</b></td>
              <td><span class="sd-status-pill ${st.cls}">${st.label}</span></td>
            </tr>`;
          })
          .join('');
      }
    }
  }

  window.renderTemperatureTab = () => {
    initTemperatureRealtime();
    ensureAutoPolling();
    if (Date.now() - TEMP_STATE.lastFetchAt > 1500) {
      setTimeout(() => fetchLatestTemperatureReadings(), 20);
    } else {
      setTimeout(() => updateTemperatureLiveRegions(), 20);
    }

    const latest = TEMP_STATE.readings[0] || null;
    const hasData = !!(latest && latest.panel_temp_c !== null && latest.panel_temp_c !== undefined);
    const tempC = hasData ? Number(latest.panel_temp_c) : null;
    const tempF = hasData ? toFahrenheit(tempC) : null;
    const status = getThermalStatus(tempC);

    return `
      <div id="temp-live-root" class="temp-tab-wrap">
        <div class="temp-toolbar card">
          <div class="temp-toolbar-left">
            <span class="badge" style="background:rgba(52,211,153,0.14);color:#34d399;border:1px solid rgba(52,211,153,0.4)">DS18B20 HARDWARE PROBE · GPIO 15</span>
            <span id="temp-sync-badge" class="temp-sync-pill">${TEMP_STATE.realtimeStatus === 'LIVE' ? '● REALTIME STREAM ACTIVE' : '● AUTO-POLLING (2.5s)'}</span>
          </div>
          <div id="temp-meta-info" class="temp-meta-info">
            ${hasData ? `Station: ${latest.station_id || 'library'} · Updated ${fmtTime(latest.created_at)} (${fmtAgo(latest.created_at)})` : 'Connecting to Supabase station_telemetry stream...'}
          </div>
        </div>

        <div class="temp-hero-grid">
          <div class="card temp-metric-card">
            <div class="temp-metric-head">
              <span class="k">Celsius Readout</span>
              <span id="temp-status-badge" class="sd-status-pill ${status.cls}">${status.label}</span>
            </div>
            <div id="temp-val-c" class="temp-big-value">${hasData ? `${tempC.toFixed(2)} °C` : '--.-- °C'}</div>
            <small class="temp-sub-note">Direct DS18B20 1-Wire sensor reading from ESP32</small>
          </div>

          <div class="card temp-metric-card">
            <div class="temp-metric-head">
              <span class="k">Fahrenheit Readout</span>
              <span class="badge">LIVE CONVERTED</span>
            </div>
            <div id="temp-val-f" class="temp-big-value temp-val-f">${hasData ? `${tempF.toFixed(2)} °F` : '--.-- °F'}</div>
            <small class="temp-sub-note">Auto-syncs every reading via Supabase Realtime &amp; 2.5s stream</small>
          </div>
        </div>

        <div class="card temp-history-card">
          <div class="temp-history-head">
            <h3 style="margin:0">Real-Time Thermal Telemetry Log</h3>
            <small style="color:var(--mut)">Latest 25 readings from <code>station_telemetry</code></small>
          </div>
          <div class="tw">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Station</th>
                  <th>Temp (°C)</th>
                  <th>Temp (°F)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody id="temp-history-body">
                <tr><td colspan="5" style="text-align:center;padding:24px;color:var(--mut)">Loading telemetry stream...</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  };

  // Start background listener immediately when admin dashboard loads so the navbar pill stays live too
  if (typeof window !== 'undefined') {
    setTimeout(() => {
      const onAdmin = location.hash === '#admin' || location.hash === '#technician' || location.hash === '#tech';
      if (onAdmin) {
        initTemperatureRealtime();
        fetchLatestTemperatureReadings();
        ensureAutoPolling();
      }
    }, 600);
  }
})();
