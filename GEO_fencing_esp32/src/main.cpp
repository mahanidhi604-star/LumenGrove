#include <Arduino.h>
#include <esp_task_wdt.h>

#include "config.h"
#include "geofence.h"
#include "gps_tracker.h"
#include "leds.h"
#include "supabase_client.h"
#include "wifi_manager.h"

static GeofenceConfig s_fence_cfg = {
    ZONE_LAT,
    ZONE_LON,
    ZONE_RADIUS_M,
    ZONE_EXIT_RADIUS_M,
    ZONE_DEBOUNCE_MS
};

static GeofenceState s_fence_state;
static uint32_t s_last_report_ms = 0;
static uint32_t s_last_zone_sync_ms = 0;
static uint32_t s_last_log_ms = 0;

static void init_watchdog() {
#if defined(ESP_ARDUINO_VERSION) && (ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 0, 0))
    esp_task_wdt_config_t wdt_cfg = {
        .timeout_ms = WDT_TIMEOUT_S * 1000U,
        .idle_core_mask = 0,
        .trigger_panic = true
    };
    esp_task_wdt_init(&wdt_cfg);
#else
    esp_task_wdt_init(WDT_TIMEOUT_S, true);
#endif
    esp_task_wdt_add(NULL);
}

static TelemetryRecord make_record(const GpsReading& gps, bool in_zone) {
    TelemetryRecord rec{};
    rec.has_fix = gps.has_fix;
    rec.lat = gps.lat;
    rec.lon = gps.lon;
    rec.satellites = gps.satellites;
    rec.in_zone = in_zone;
    rec.has_fix_time = gps.has_fix_time;
    snprintf(rec.fix_time_iso, sizeof(rec.fix_time_iso), "%s", gps.fix_time_iso);
    return rec;
}

void setup() {
    Serial.begin(115200);
    Serial.println();
    Serial.println(F("[BOOT] LumenGrove Geofence Tracker starting..."));

    leds_init();
    leds_run_boot_test();

    geofence_init(&s_fence_state, true);
    gps_init();
    wifi_init();
    supabase_init();
    init_watchdog();
}

void loop() {
    const uint32_t now_ms = millis();

    gps_poll(now_ms);
    const GpsReading gps = gps_get_reading(now_ms);

    const bool zone_changed = geofence_update(
        &s_fence_state, &s_fence_cfg,
        gps.has_fix, gps.lat, gps.lon, now_ms);

    leds_update(gps.has_fix, s_fence_state.in_zone, now_ms);
    wifi_update(now_ms);

    if (zone_changed) {
        supabase_enqueue(make_record(gps, s_fence_state.in_zone));
        s_last_report_ms = now_ms;
    } else if ((uint32_t)(now_ms - s_last_report_ms) >= REPORT_INTERVAL_MS) {
        s_last_report_ms = now_ms;
        supabase_enqueue(make_record(gps, s_fence_state.in_zone));
    }

    supabase_process(now_ms);
    esp_task_wdt_reset();

    if (wifi_is_connected() && (uint32_t)(now_ms - s_last_zone_sync_ms) >= ZONE_SYNC_INTERVAL_MS) {
        s_last_zone_sync_ms = now_ms;
        double z_lat = s_fence_cfg.center_lat;
        double z_lon = s_fence_cfg.center_lon;
        double z_rad = s_fence_cfg.enter_radius_m;
        if (supabase_fetch_zone(&z_lat, &z_lon, &z_rad)) {
            s_fence_cfg.center_lat = z_lat;
            s_fence_cfg.center_lon = z_lon;
            if (z_rad > 0.0) {
                s_fence_cfg.enter_radius_m = z_rad;
                s_fence_cfg.exit_radius_m = z_rad * 1.2;
            }
        }
    }

    if ((uint32_t)(now_ms - s_last_log_ms) >= SERIAL_LOG_MS) {
        s_last_log_ms = now_ms;
        Serial.printf(
            "[STATUS]%s sats=%lu hdop=%.1f age=%lums fix=%s lat=%.6f lon=%.6f "
            "dist=%.1fm in_zone=%s L1=%s L2=%s wifi=%s http=%d q=%u\n",
            SIMULATE_GPS ? "[SIM]" : "",
            (unsigned long)gps.satellites,
            gps.hdop,
            (unsigned long)gps.fix_age_ms,
            gps.has_fix ? "YES" : "NO_FIX",
            gps.has_fix ? gps.lat : 0.0,
            gps.has_fix ? gps.lon : 0.0,
            s_fence_state.last_distance_m,
            s_fence_state.in_zone ? "YES" : "NO",
            leds_l1_str(),
            leds_l2_str(),
            wifi_status_str(),
            supabase_last_http_code(),
            (unsigned int)supabase_queue_count());
    }

    esp_task_wdt_reset();
}
