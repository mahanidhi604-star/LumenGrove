# Sensor Dashboard — Primary-Source Technical Research

Concise reference gathered from official Supabase and `leeoniya/uPlot` primary documentation.

---

## 1. Supabase Realtime (Postgres Changes + RLS)

**Primary Sources:**
- <https://supabase.com/docs/guides/realtime/postgres-changes>
- <https://supabase.com/docs/guides/realtime/subscribing-to-database-changes>

### Client Subscription (`@supabase/supabase-js` v2)
Subscribe to `INSERT` events on `public.sensor_readings` with an optional column filter (`column=operator.value`, comma-separated for `AND` conditions):

```ts
const channel = supabase
  .channel('sensor-readings-stream')
  .on(
    'postgres_changes',
    {
      event: 'INSERT',
      schema: 'public',
      table: 'sensor_readings',
      filter: 'sensor_id=eq.00000000-0000-0000-0000-000000000000', // optional
    },
    (payload) => {
      // payload.new contains the inserted row
    },
  )
  .subscribe((status, err) => {
    if (status === 'SUBSCRIBED') { /* connected */ }
    if (err) { /* handle error */ }
  });
```

- Supported filter operators include `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `like`, `ilike`, `is`, and `not.` prefix (or `@supabase/supabase-js`'s `postgresChangesFilter()` builder).

### `supabase_realtime` Publication + RLS Interaction
1. **Publication membership is required:** Realtime does not broadcast tables automatically. Add the table explicitly:
   ```sql
   alter publication supabase_realtime add table public.sensor_readings;
   -- Verify:
   select * from pg_publication_tables where pubname = 'supabase_realtime';
   ```
2. **RLS `SELECT` visibility is enforced per subscriber:** Realtime evaluates Postgres RLS policies using the connected client's role (`authenticated` vs `anon`).
   - If the client reaches `status === 'SUBSCRIBED'` but receives no payloads, check both publication membership and whether a standard `supabase.from('sensor_readings').select('*')` succeeds for that user.
   - Authenticated `super_admin` and `technician` users will only receive `INSERT` events for rows they are permitted to `SELECT` under RLS.

---

## 2. Supabase Edge Functions

**Primary Sources:**
- <https://supabase.com/docs/guides/functions>
- <https://supabase.com/docs/guides/functions/cors>
- <https://supabase.com/docs/guides/functions/secrets>

### `Deno.serve` + Admin Client + Secrets
- Use the built-in `Deno.serve` handler with `import "jsr:@supabase/functions-js/edge-runtime.d.ts"`.
- Read injected system variables (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) and custom secrets via `Deno.env.get(...)`.
- Create an RLS-bypassing admin client (server-side only; never expose `SUPABASE_SERVICE_ROLE_KEY` to browsers):

```ts
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@^2/cors";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      return Response.json(
        { error: "Missing Supabase environment variables" },
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // ... privileged DB operations with supabaseAdmin

    return Response.json(
      { ok: true },
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    return Response.json(
      { error: (err as Error).message },
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
```

- Manual `corsHeaders` equivalent if not importing from `@supabase/supabase-js@^2/cors`:
  `{ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }`. Always attach CORS headers to both `2xx` and error responses.

### CLI Secrets & Deployment
- **Set remote secrets:** `supabase secrets set MY_SECRET=value` or `supabase secrets set --env-file ./supabase/functions/.env`
- **List / unset remote secrets:** `supabase secrets list`, `supabase secrets unset MY_SECRET`
- **Local secrets:** place in `supabase/functions/.env` (must be gitignored); loaded automatically by `supabase start` / `supabase functions serve`.
- **Deploy:** `supabase functions deploy <function-name>`

---

## 3. Supabase RLS (Role-Based `SELECT` & Zero `anon` Access)

**Primary Sources:**
- <https://supabase.com/docs/guides/database/postgres/row-level-security>
- <https://supabase.com/docs/guides/auth/custom-claims-and-role-based-access-control-rbac>

### Two-Layer Access Model (Grants + Policies)
1. **Enable RLS** on the table (default-deny when no matching policy exists):
   ```sql
   alter table public.sensor_readings enable row level security;
   ```
2. **Revoke all grants from `anon`** for true zero access at the Postgres permission layer (returns `42501` permission denied without evaluating RLS):
   ```sql
   revoke all on table public.sensor_readings from anon;
   ```
3. **Scope policies to `TO authenticated`** so `anon` is never evaluated against the policy.

### Role-Based `SELECT` Patterns
- **Option A — `SECURITY DEFINER` helper reading `public.profiles`:**
  Avoids infinite RLS recursion when `profiles` itself has RLS enabled, and uses `SET search_path = ''` to prevent schema-spoofing plus `(select auth.uid())` for Postgres `initPlan` per-statement caching:
  ```sql
  create or replace function public.current_user_role()
  returns text
  language sql
  security definer
  set search_path = ''
  as $$
    select role
    from public.profiles
    where id = (select auth.uid());
  $$;

  create policy "Allow super_admin and technician to read sensor_readings"
  on public.sensor_readings
  for select
  to authenticated
  using (
    public.current_user_role() in ('super_admin', 'technician')
  );
  ```
- **Option B — `auth.jwt()` custom claim (`app_metadata` only):**
  ```sql
  create policy "Allow super_admin and technician via JWT"
  on public.sensor_readings
  for select
  to authenticated
  using (
    (auth.jwt() -> 'app_metadata' ->> 'role') in ('super_admin', 'technician')
  );
  ```
  - **Security note:** Never authorize against `user_metadata` in `auth.jwt()` (end users can mutate `user_metadata` via client SDKs); only `app_metadata` is server-controlled, and changes take effect after JWT refresh.

---

## 4. uPlot (`leeoniya/uPlot`)

**Primary Sources:**
- <https://github.com/leeoniya/uPlot>
- <https://github.com/leeoniya/uPlot/blob/master/LICENSE>
- <https://github.com/leeoniya/uPlot/tree/master/docs>
- <https://cdn.jsdelivr.net/npm/uplot@1.6.32/dist/uPlot.iife.min.js>

### Version, License, and CDN
- **Latest pinned 1.6.x version:** `1.6.32`
- **License:** MIT (`leeoniya/uPlot/blob/master/LICENSE`)
- **CDN assets (jsDelivr):**
  - CSS: `https://cdn.jsdelivr.net/npm/uplot@1.6.32/dist/uPlot.min.css`
  - JS (IIFE): `https://cdn.jsdelivr.net/npm/uplot@1.6.32/dist/uPlot.iife.min.js`
  - (Equivalent unpkg URLs: `https://unpkg.com/uplot@1.6.32/dist/uPlot.min.css` and `https://unpkg.com/uplot@1.6.32/dist/uPlot.iife.min.js`)

### Core API & Configuration
- **Constructor:** `const u = new uPlot(opts, data, targ)`
  - `data` is an array of aligned arrays: `[xValues, series1Values, series2Values, ...]`.
- **Streaming updates:** `u.setData(data, resetScales = true)`
  - Pass `resetScales = false` when appending/sliding streaming windows if you want to preserve user zoom/pan state; otherwise `true` recalculates scale bounds and redraws.
- **Time scale (`scales.x.time`):**
  - `scales: { x: { time: true } }` (default) expects `data[0]` as **Unix timestamps in seconds** (not milliseconds). Set `time: false` for plain numeric X values.
- **Series styling with CSS variables:**
  - uPlot renders onto HTML5 Canvas 2D (`ctx.strokeStyle`, `ctx.fillStyle`), which cannot parse `var(--token)` strings directly.
  - Resolve CSS custom properties via `getComputedStyle(document.documentElement).getPropertyValue('--token').trim()` before passing to `series[i].stroke` / `fill`. On theme toggle, re-read computed values, update `u.series[i].stroke`, and call `u.redraw()`.
- **Cursor crosshair:**
  - Built-in `cursor` tracks `u.cursor.left`, `u.cursor.top`, and `u.cursor.idx` (supports `cursor: { lock: true }`, etc.). Custom crosshairs or overlays can read `u.cursor` inside `hooks.draw` or `hooks.setCursor`.
- **`hooks.draw` for threshold lines & event markers:**
  - `hooks.draw` accepts an array of functions (`draw: [(u) => { ... }]`) executed after grid, axes, series, and cursor are rendered.
  - Use `u.valToPos(value, scaleKey, clampBool)` with `u.bbox` (`left`, `top`, `width`, `height`) and `u.ctx`:
    - **Horizontal threshold line:** `const y = u.valToPos(threshold, 'y', true);` then draw from `bbox.left` to `bbox.left + bbox.width`.
    - **Vertical event marker:** `const x = u.valToPos(eventTsSec, 'x', true);` then draw from `bbox.top` to `bbox.top + bbox.height`.
- **Responsive resize:**
  - Call `u.setSize({ width, height })` (typically inside a `ResizeObserver` callback) to update canvas dimensions, `u.bbox`, `pxRatio`, and trigger the `setSize` hook.
