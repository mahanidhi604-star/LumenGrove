// Proposed Supabase Edge Function: ingest-reading
// Deploy only after user confirms whether to reflash ESP32 station_id='library'
// or enable the legacy 'station_01' -> 'library' alias below.

import { createClient } from 'npm:@supabase/supabase-js@^2';
import { corsHeaders } from 'npm:@supabase/supabase-js@^2/cors';

const CHANNEL_RANGES: Record<string, [number, number]> = {
  solar_v: [0, 30],
  solar_i: [0, 5],
  pack_v: [0, 20],
  pack_i: [-5, 10],
  grid_i: [0, 10],
  pack_temp: [-20, 120],
  panel_temp: [-20, 120],
  wifi_rssi: [-120, 0],
  tracker_lat: [-90, 90],
  tracker_lon: [-180, 180],
  tracker_hdop: [0, 100],
  tracker_batt: [0, 100]
};

const EVENT_ALLOWLIST: Record<string, string[]> = {
  source: ['solar', 'grid'],
  lock: ['locked', 'unlocked']
};

function parseDeviceKeys(): Record<string, string> {
  // Supports rotated/per-device JSON map in DEVICE_KEYS_JSON or single DEVICE_INGEST_KEY
  const mapRaw = Deno.env.get('DEVICE_KEYS_JSON');
  if (mapRaw) {
    try { return JSON.parse(mapRaw); } catch (_) {}
  }
  const single = Deno.env.get('DEVICE_INGEST_KEY');
  return single ? { default: single } : {};
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const deviceKey = req.headers.get('x-device-key') || '';
  const allowedKeys = Object.values(parseDeviceKeys());
  if (!deviceKey || !allowedKeys.includes(deviceKey)) {
    return new Response(JSON.stringify({ error: 'Unauthorized device key' }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const readings = Array.isArray(body) ? body : (body && Array.isArray((body as any).readings) ? (body as any).readings : []);
  if (!readings.length || readings.length > 50) {
    return new Response(JSON.stringify({ error: 'Expected 1..50 readings' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const serverTs = new Date().toISOString(); // Ignore untrusted ESP32 clock
  const rows: Array<{ ts: string; station_id: string; device_id: string; channel: string; value: number | null; value_text: string | null }> = [];

  for (const r of readings) {
    if (!r || typeof r.channel !== 'string') continue;
    // Optional alias if board is already flashed with legacy station_01 ID:
    // const stationId = r.station_id === 'station_01' ? 'library' : String(r.station_id || 'library');
    const stationId = String(r.station_id || 'library');
    const deviceId = String(r.device_id || 'esp32');

    if (typeof r.value === 'number' && Number.isFinite(r.value)) {
      const range = CHANNEL_RANGES[r.channel];
      if (!range || r.value < range[0] || r.value > range[1]) continue;
      rows.push({ ts: serverTs, station_id: stationId, device_id: deviceId, channel: r.channel, value: r.value, value_text: null });
    } else if (typeof r.value === 'string') {
      const allowedVals = EVENT_ALLOWLIST[r.channel];
      if (r.channel === 'rfid_last' && r.value.length > 0 && r.value.length <= 64) {
        rows.push({ ts: serverTs, station_id: stationId, device_id: deviceId, channel: r.channel, value: null, value_text: r.value });
      } else if (allowedVals && allowedVals.includes(r.value)) {
        rows.push({ ts: serverTs, station_id: stationId, device_id: deviceId, channel: r.channel, value: null, value_text: r.value });
      }
    }
  }

  if (!rows.length) {
    return new Response(JSON.stringify({ error: 'No valid readings after allowlist check' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  const { error } = await supabase.from('sensor_readings').insert(rows);
  if (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  return new Response(JSON.stringify({ inserted: rows.length, ts: serverTs }), {
    status: 201,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
});
