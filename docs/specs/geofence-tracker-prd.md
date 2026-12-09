# LumenGrove Live Geofence Tracker — Product Requirements Document (PRD)

## Domain Terms
- **Bank**: A portable power bank unit identified by `bank_id` (matching its RFID tag).
- **Tracker**: The ESP32 + GPS module inside a **Bank** that posts **Reports** to Supabase.
- **Zone**: The circular campus geofence centred at `(KIOSK_LAT, KIOSK_LON)` with radius `ZONE_RADIUS_M`.
- **Report**: A single row in `geofence_readings`: `{ bank_id, lat, lon, in_zone, fix_time, created_at, has_fix?, satellites? }`.
- **Status**: Derived state of a **Bank**: `INSIDE`, `OUTSIDE`, `NO FIX`, or `OFFLINE`.
- **Alert**: A debounced notification raised when a **Bank** transitions to `OUTSIDE`, with Acknowledge and Clear actions.

## Assumptions (No-Interview Decisions)
1. **Firmware Alignment (`GEO_fencing_esp32/src/config.h`)**: The ESP32 firmware currently uses `ZONE_LAT = 12.923454`, `ZONE_LON = 77.501199`, `ZONE_RADIUS_M = 0.25`, and table `geofence_readings`. We expose `KIOSK_LAT`, `KIOSK_LON`, and `ZONE_RADIUS_M` in one top config block (`js/geofence-core.js` / `js/config.js`) matching those constants, and allow overriding them easily if the bench radius changes before Friday.
2. **Admin Auth & Role Policy**: Existing `#admin-login` supports Supabase Auth (Google OAuth + email/password) with `profiles.role IN ('super_admin', 'technician')`, plus local Demo Staff (`S.isDemo`). LIVE mode requires a real authenticated Supabase session (`authenticated` role); Demo Staff or missing credentials default to **SIMULATOR** mode.
3. **Offline & Debounce Thresholds**: `OFFLINE_TIMEOUT_MS = 30000` (configurable); `OUTSIDE` alert triggers after **3 consecutive** `OUTSIDE` reports so a single GPS spike does not fire a false alarm.
4. **Haversine Mismatch Flag**: Client recomputes Haversine distance from `(KIOSK_LAT, KIOSK_LON)` to `(lat, lon)`. If `(dist <= ZONE_RADIUS_M) !== in_zone`, the Bank row and popup display a visible `Zone Mismatch` badge.
5. **Single Deliverable Compatibility**: `Index.html` + `build.js` (`public/`) remains the single-site deliverable; non-UI logic lives in plain DOM-free UMD JS (`js/geofence-core.js`) testable directly via `node --test`.

## Functional Requirements
1. **Geofence Tab**: Top-level tab `"Geofence"` in the Admin Sensor Dashboard alongside `Live`, `Overview`, `Operations`, and `Complaints`.
2. **Live Map (Leaflet + OSM)**:
   - OpenStreetMap tiles styled to match **Olive Night** and **Amber Sun** themes.
   - Kiosk **Zone** circle drawn with `KIOSK_LAT`, `KIOSK_LON`, `ZONE_RADIUS_M`.
   - One marker per `bank_id`, coloured + labelled by **Status**, smoothly animated (`requestAnimationFrame`, ease-out, interruptible, respects `prefers-reduced-motion`), plus a short fading trail of recent positions.
3. **Bank List Panel**:
   - Keyboard-navigable list (ArrowUp/ArrowDown/Enter) with `bank_id`, shape+text **Status** chip (`INSIDE`, `OUTSIDE`, `NO FIX`, `OFFLINE`), mismatch flag, distance in metres, `"x s ago"`, and `satellites` count if present.
   - Smooth reorder transitions and rolling numeric updates (respecting `prefers-reduced-motion`).
4. **Alerts & Optional Sound**:
   - Debounced `OUTSIDE` **Alert** triggers toast + persistent alert row (time + last position) with **Acknowledge** and **Clear** buttons, plus an optional sound toggle (off by default).
5. **Bank History & Map Centering**:
   - Timeline of the last 50 **Reports** for the selected **Bank** + `"Centre map on bank"` button.
6. **Unified Data Sources (`LIVE` / `SIMULATOR`)**:
   - `LIVE`: Initial fetch of latest **Reports** + Supabase Realtime `INSERT` subscription on `geofence_readings` with auto-reconnect and connection status badge (`Connected`, `Reconnecting`, `RLS Denied`, `Offline`).
   - `SIMULATOR`: Built-in fake **Banks** walking in and out of the **Zone**; visible toggle; defaults to `SIMULATOR` when credentials/auth are absent.
7. **States & Accessibility**:
   - Skeleton loader on initial load, empty state (`"No trackers reporting yet"`), error states (connection lost, RLS denied), `en`/`kn`/`hi` i18n labels, never colour-only status.
