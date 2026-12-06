# LumenGrove Admin Sensor Dashboard — Specification

## Problem Statement

The current admin "Fleet" page displays station cards, a solar chart, busy hours, security events, a service queue, CSV export, and pricing rules driven by a browser-side random-walk timer and hardcoded dark-mode colours (`#030712` / `#00e5ff`). With a physical 1-bay ESP32 hardware demo (`library`) posting sensor readings to Supabase over HTTPS, admins and technicians need a real, responsive, theme-consistent sensor dashboard—and a deterministic simulator backup—before the **Friday 11 Dec 2026** demo.

## Solution

Replace the admin Fleet view with a task-manager-style **Sensor Dashboard** supporting four top-level tabs (**Live** [default], **Overview**, **Operations**, **Complaints**), full **Olive Night** and **Amber Sun** CSS token theming, **English / Kannada / Hindi** i18n, and dual-mode telemetry (**Live** via Supabase Realtime + downsampled history for real authenticated staff, and **Simulated** via an identical-format generator with 15 s automatic fallback for `library`).

## User Stories

1. As a super admin or technician, I want the Live tab to show a sidebar of all sensor channels with current values, units, live sparklines, and accessible status indicators (shape + text + colour), so that I can scan station health at a glance.
2. As a super admin or technician, I want clicking a channel to render a smooth scrolling time-series graph with hover crosshair (exact value and timestamp), warning/critical threshold lines, min/max/average stats, pause/resume, and 1 min / 5 min / 1 h / 24 h windows, so that I can diagnose trends without lag on a low-end laptop.
3. As a super admin or technician, I want a station selector (`Library (live hardware)` plus `Simulated` badges on `M.M Foods`, `Big Mingoes`, and `Cauvery Hostel`) whose badge reflects real hardware vs simulation independently of the global Live/Simulated switch, so that I always know which station is physical.
4. As a super admin or technician, I want `library` to automatically fall back to Simulated mode with a visible `Fallback` badge if no live reading arrives for 15 s, so that a disconnected ESP32 never leaves a blank screen during the demo.
5. As a super admin or technician, I want scenario buttons (`Sunset`, `Overheat`, `Geofence Breach`, `Sensor Offline`, `Wi-Fi Drop`) in Simulated mode, so that I can demonstrate every alert and changeover live.
6. As a super admin or technician, I want an Overview tab showing a top status strip (active power source, sensors online, open alerts) and a tile grid of all channels with value, sparkline, status, and last-update age, so that I can monitor the whole station simultaneously.
7. As a super admin, I want an Operations tab that preserves fleet summary, security events, service queue, and pricing rules, adds a real CSV export for the selected channels and time window, and lets me edit `SENSOR_THRESHOLDS` and `GRID_CHARGER_RATED_A` (showing a placeholder notice until edited).
8. As a technician, I want Operations to keep my existing restricted view (no super-admin-only pricing or threshold mutations) while keeping Complaints accessible as the 4th tab.
9. As a screen-reader or reduced-motion user, I want graphs to provide a text/table alternative, animations to respect `prefers-reduced-motion`, and only alerts (not every 5 s reading) announced via ARIA live regions.

## Implementation Decisions

- **Domain & Naming**: Follow `GLOSSARY.md` (`Station`, `Physical Station`, `Simulated Station`, `Bay`, `Power Bank`, `Tracker`, `Channel`, `Reading`, `Source`, `Geofence`, `Alert`) and ADRs `0001`–`0003`.
- **Single Config**: Put `PHYSICAL_STATION_ID = 'library'`, `GRID_CHARGER_RATED_A = 2.0` (TODO: confirm real rating from charger label), `SENSOR_THRESHOLDS` (per confirmed table, deriving `grid_i` warn at 85% and crit at 100% of `GRID_CHARGER_RATED_A`), and the 4S NMC/NCA SoC curve (`12.0V=0%` to `16.8V=100%`) in one shared UMD config module.
- **Derived Channels & Smoothing**: Compute `solar_w = solar_v * solar_i`, `pack_w = pack_v * pack_i`, and `battery_pct` using a 30 s median-smoothed `pack_v` labelled `approx` (prefixed with `~` when `|pack_i| > 0.3 A`).
- **Alert Debounce & Offline**: Raise an alert after 3 consecutive bad readings (15 s) and clear after 3 consecutive good readings; exception: `pack_temp` critical and `pack_v` over-limit alert on the 1st reading. `solar_i` and `solar_w` alerts are sensor-error checks only. A channel becomes `offline` after 3× its normal 5 s interval (15 s) with no reading.
- **Theme Tokens**: Remove hardcoded `#030712` / `#00e5ff` overrides from the admin dashboard; define `--ok`, `--warn`, `--crit` in both Olive Night (`[data-t=olive]`) and Amber Sun (`[data-t=amber]`), add a theme switcher in admin, and redraw charts on theme change.
- **Charting**: Vendor `uPlot` (`1.6.32`, MIT license) in `vendor/` for the main Live graph and use hand-rolled `<canvas>` for sidebar/Overview sparklines.
- **Data Layer & Auth**: Propose `sensor_readings (ts, station_id, device_id, channel, value)` migration with `(station_id, channel, ts)` index and `ingest-reading` Edge Function (`x-device-key` secret, channel/range allowlist, server-side `ts`, `service_role` insert, `authenticated` `super_admin`/`technician` RLS `SELECT`, zero `anon`). Demo staff logins (`S.isDemo`) stay in Simulated mode; Live mode requires a real Supabase Auth staff session. Do not apply changes to the live Supabase project or reflash `esp32_code/src/main.cpp` without user approval.
- **Testing Seams**: Pure logic modules (`sensor-config`, `sensor-buffer`, `sensor-alerts`, `sensor-sim`) are UMD-exported so `node --test` tests them directly without a bundler. End-to-end UI behaviour is verified in Simulated mode via Playwright.

## Testing Decisions

- **Pure Logic (`node --test`)**: Test external behaviour of ring buffer capacity/eviction, window downsampling, 4S SoC interpolation + 30 s median + `~` flag, threshold debounce (3-bad/3-good and 1-reading exceptions), `grid_i` derived limits, offline detection, and simulator output schema matching ESP32 readings.
- **E2E UI (`Playwright`, Simulated mode)**: Test tab switching (`Live`, `Overview`, `Operations`, `Complaints`), channel selection, window switching (`1 min`, `5 min`, `1 h`, `24 h`), pause/resume, scenario triggers, theme switching (`Olive Night` / `Amber Sun`), i18n (`en`, `kn`, `hi`), and CSV export download.

## Out of Scope

New hardware, payment changes, student-facing pages, hardware control paths from the dashboard (monitoring/alerting only), and modifying the live Supabase project without explicit user approval.

## Further Notes

- TODO: Confirm real AC/grid charger current rating from the charger label to replace `GRID_CHARGER_RATED_A = 2.0`.
- Firmware note: Outside demo, `esp32_code/src/main.cpp` must pin the root CA certificate (`setCACert`) instead of `setInsecure()`, and either update `DEFAULT_STATION_ID` to `"library"` or use the `station_01 -> library` alias in `ingest-reading` (to be confirmed with user).
