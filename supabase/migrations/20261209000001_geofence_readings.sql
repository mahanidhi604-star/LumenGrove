-- Proposed migration for ESP32 Geofence Tracker (geofence_readings)
-- Apply when ready in Supabase; enables insert-only anon for ESP32 and admin-only SELECT + Realtime.

CREATE TABLE IF NOT EXISTS public.geofence_readings (
  id         bigserial PRIMARY KEY,
  bank_id    text NOT NULL,
  lat        double precision,
  lon        double precision,
  in_zone    boolean NOT NULL DEFAULT false,
  has_fix    boolean NOT NULL DEFAULT true,
  satellites integer,
  fix_time   timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_geofence_readings_bank_created
  ON public.geofence_readings (bank_id, created_at DESC);

REVOKE ALL ON TABLE public.geofence_readings FROM anon, authenticated;
GRANT INSERT ON TABLE public.geofence_readings TO anon;
GRANT SELECT ON TABLE public.geofence_readings TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.geofence_readings_id_seq TO anon;

ALTER TABLE public.geofence_readings ENABLE ROW LEVEL SECURITY;

-- ESP32 device uses anon key with insert-only policy (anon CANNOT read)
CREATE POLICY "geofence_readings_device_insert_only"
  ON public.geofence_readings
  FOR INSERT
  TO anon
  WITH CHECK (true);

-- Signed-in admins and technicians only can read
CREATE POLICY "geofence_readings_admin_select"
  ON public.geofence_readings
  FOR SELECT
  TO authenticated
  USING (public.get_current_role() IN ('super_admin', 'technician'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'geofence_readings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.geofence_readings;
  END IF;
END $$;
