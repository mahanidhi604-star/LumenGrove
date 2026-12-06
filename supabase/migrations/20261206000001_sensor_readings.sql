-- Proposed migration (DO NOT apply to live Supabase without explicit user confirmation)
-- Creates public.sensor_readings with strict role-based RLS and Realtime publication.

CREATE TABLE IF NOT EXISTS public.sensor_readings (
  id         bigserial PRIMARY KEY,
  ts         timestamptz NOT NULL DEFAULT now(),
  station_id text NOT NULL,
  device_id  text NOT NULL,
  channel    text NOT NULL,
  value      double precision,
  value_text text
);

CREATE INDEX IF NOT EXISTS idx_sensor_readings_station_channel_ts
  ON public.sensor_readings (station_id, channel, ts DESC);

CREATE OR REPLACE FUNCTION public.get_sensor_readings_downsampled(
  p_station_id text,
  p_since timestamptz,
  p_bucket_seconds integer DEFAULT 60
)
RETURNS TABLE (ts timestamptz, station_id text, device_id text, channel text, value double precision)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    to_timestamp(floor(extract(epoch FROM r.ts) / p_bucket_seconds) * p_bucket_seconds) AS ts,
    r.station_id,
    max(r.device_id) AS device_id,
    r.channel,
    avg(r.value) AS value
  FROM public.sensor_readings r
  WHERE r.station_id = p_station_id
    AND r.ts >= p_since
    AND r.value IS NOT NULL
  GROUP BY 1, r.station_id, r.channel
  ORDER BY 1 ASC;
$$;

-- Zero anon access; writes happen strictly via ingest-reading Edge Function (service_role)
REVOKE ALL ON TABLE public.sensor_readings FROM anon, authenticated;
GRANT SELECT ON TABLE public.sensor_readings TO authenticated;

ALTER TABLE public.sensor_readings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sensor_readings_staff_select"
  ON public.sensor_readings
  FOR SELECT
  TO authenticated
  USING (public.get_current_role() IN ('super_admin', 'technician'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'sensor_readings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sensor_readings;
  END IF;
END $$;
