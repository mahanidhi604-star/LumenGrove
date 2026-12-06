# 0001: Supabase Edge Function Ingestion and Role-Based RLS

- **Status**: accepted

We ingest ESP32 telemetry through a Supabase Edge Function (`ingest-reading`) that validates an `x-device-key` secret header, checks a channel/range allowlist, stamps `ts` server-side, and inserts into `sensor_readings` using `service_role`. Direct `SELECT` and Realtime subscriptions on `sensor_readings` are restricted via RLS to `authenticated` users whose profile role is `super_admin` or `technician`.

## Considered Options

- **Edge Function + `service_role` (chosen)**: Keeps admin/service keys off the ESP32, supports per-device key rotation, ignores untrusted device clocks, and leaves zero `anon` write surface.
- **Direct ESP32 REST insert with `anon` key**: Rejected because `anon` would need `INSERT` privileges on `sensor_readings`, exposing the table to unauthenticated writes from any browser.
- **Open `SELECT` for `anon` to support demo mode**: Rejected because `loginDemoStaff()` is a local mock with no Supabase Auth session; opening `SELECT` to `anon` would leak real telemetry publicly.

## Consequences

- Demo staff accounts (`S.isDemo === true`) operate strictly in **Simulated** mode and never query live `sensor_readings`.
- **Live** mode requires a real Supabase Auth session (`@rvce.edu.in` / allowlisted Google OAuth) with `super_admin` or `technician` role.
- No changes are applied to the live Supabase project until explicitly approved by the user.
