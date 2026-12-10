-- Migration: Mobile-calibrated geofence zone center + one-tap pairing token RPC
-- Enables:
--   1. Admin (#admin) & ESP32 to read the active zone center (lat, lon, radius_m)
--   2. Mobile Phone (#gf-beacon) to update the zone center via one-tap pairing token (no login required)
--   3. Authenticated admins/technicians to update directly
--   4. Supabase Realtime updates for the #admin Geofence map

CREATE TABLE IF NOT EXISTS public.geofence_zones (
  id            text PRIMARY KEY DEFAULT 'default',
  lat           double precision NOT NULL,
  lon           double precision NOT NULL,
  radius_m      double precision NOT NULL DEFAULT 1.0,
  accuracy_m    integer,
  source        text NOT NULL DEFAULT 'mobile',
  pairing_token text NOT NULL DEFAULT 'lg-beacon-2026',
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Seed default row matching GEO_fencing_esp32/src/config.h fallback
INSERT INTO public.geofence_zones (id, lat, lon, radius_m, source)
VALUES ('default', 12.923454, 77.501199, 1.0, 'fallback')
ON CONFLICT (id) DO NOTHING;

REVOKE ALL ON TABLE public.geofence_zones FROM anon, authenticated;
GRANT SELECT (id, lat, lon, radius_m, accuracy_m, source, updated_at)
  ON TABLE public.geofence_zones TO anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.geofence_zones TO authenticated;

ALTER TABLE public.geofence_zones ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "geofence_zones_read_all" ON public.geofence_zones;
CREATE POLICY "geofence_zones_read_all"
  ON public.geofence_zones
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "geofence_zones_admin_write" ON public.geofence_zones;
CREATE POLICY "geofence_zones_admin_write"
  ON public.geofence_zones
  FOR ALL
  TO authenticated
  USING (public.get_current_role() IN ('super_admin', 'technician'))
  WITH CHECK (public.get_current_role() IN ('super_admin', 'technician'));

-- One-tap mobile beacon RPC (validates pairing_token without requiring Google login on phone)
CREATE OR REPLACE FUNCTION public.set_mobile_geofence_zone(
  p_token      text,
  p_lat        double precision,
  p_lon        double precision,
  p_accuracy_m integer DEFAULT NULL,
  p_radius_m   double precision DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.geofence_zones%ROWTYPE;
BEGIN
  IF p_lat IS NULL OR p_lon IS NULL OR p_lat < -90 OR p_lat > 90 OR p_lon < -180 OR p_lon > 180 THEN
    RAISE EXCEPTION 'Invalid coordinates' USING ERRCODE = '22023';
  END IF;

  UPDATE public.geofence_zones
  SET
    lat        = p_lat,
    lon        = p_lon,
    accuracy_m = p_accuracy_m,
    radius_m   = COALESCE(NULLIF(p_radius_m, 0), radius_m),
    source     = 'mobile',
    updated_at = now()
  WHERE id = 'default'
    AND pairing_token = p_token
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid pairing token' USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'lat', v_row.lat,
    'lon', v_row.lon,
    'radius_m', v_row.radius_m,
    'accuracy_m', v_row.accuracy_m,
    'source', v_row.source,
    'updated_at', v_row.updated_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_mobile_geofence_zone(text, double precision, double precision, integer, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_mobile_geofence_zone(text, double precision, double precision, integer, double precision) TO anon, authenticated;

-- Admin-only helper to rotate or read the pairing token for the QR code
CREATE OR REPLACE FUNCTION public.get_geofence_pairing_token()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tok text;
BEGIN
  IF public.get_current_role() NOT IN ('super_admin', 'technician') THEN
    RAISE EXCEPTION 'Admin role required' USING ERRCODE = '42501';
  END IF;
  SELECT pairing_token INTO v_tok FROM public.geofence_zones WHERE id = 'default';
  RETURN v_tok;
END;
$$;

REVOKE ALL ON FUNCTION public.get_geofence_pairing_token() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_geofence_pairing_token() TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'geofence_zones'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.geofence_zones;
  END IF;
END $$;
