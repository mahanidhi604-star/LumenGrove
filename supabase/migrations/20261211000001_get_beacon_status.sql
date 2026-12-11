-- New migration: get_beacon_status RPC and default radius_m = 25
-- Does NOT modify any previous migration files or change table RLS policies.

ALTER TABLE public.geofence_zones
  ALTER COLUMN radius_m SET DEFAULT 25;

UPDATE public.geofence_zones
  SET radius_m = 25
  WHERE id = 'default';

CREATE OR REPLACE FUNCTION public.get_beacon_status(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_zone public.geofence_zones%ROWTYPE;
  v_reading public.geofence_readings%ROWTYPE;
  v_has_reading boolean := false;
BEGIN
  SELECT * INTO v_zone
  FROM public.geofence_zones
  WHERE id = 'default'
    AND pairing_token = p_token;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid pairing token';
  END IF;

  SELECT * INTO v_reading
  FROM public.geofence_readings
  ORDER BY created_at DESC
  LIMIT 1;

  v_has_reading := FOUND;

  RETURN jsonb_build_object(
    'zone', jsonb_build_object(
      'lat', v_zone.lat,
      'lon', v_zone.lon,
      'radius_m', v_zone.radius_m,
      'updated_at', v_zone.updated_at
    ),
    'reading', CASE
      WHEN v_has_reading THEN jsonb_build_object(
        'lat', v_reading.lat,
        'lon', v_reading.lon,
        'has_fix', v_reading.has_fix,
        'satellites', v_reading.satellites,
        'in_zone', v_reading.in_zone,
        'created_at', v_reading.created_at
      )
      ELSE NULL
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_beacon_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_beacon_status(text) TO anon, authenticated;
