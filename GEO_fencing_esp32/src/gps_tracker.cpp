#include "gps_tracker.h"
#include "config.h"
#include <TinyGPSPlus.h>

static TinyGPSPlus gps;

void gps_init() {
#if !SIMULATE_GPS
    // ESP32 HardwareSerial(2): RX2 = GPIO16, TX2 = GPIO17 (9600 baud for NEO-6M)
    Serial2.begin(GPS_BAUD, SERIAL_8N1, PIN_GPS_RX, PIN_GPS_TX);
#endif
}

void gps_poll(uint32_t now_ms) {
    (void)now_ms;
#if !SIMULATE_GPS
    while (Serial2.available() > 0) {
        gps.encode(Serial2.read());
    }
#endif
}

#if SIMULATE_GPS
static GpsReading simulated_reading(uint32_t now_ms) {
    // 45-second loop:
    //   0-12 s:  inside (0.0 m from kiosk)
    //  12-28 s:  outside (~66.7 m from kiosk -> triggers outside after 5 s debounce)
    //  28-45 s:  back inside (0.0 m from kiosk -> triggers inside after 5 s debounce)
    const uint32_t cycle_s = (now_ms / 1000UL) % 45UL;
    double d_lat = 0.0;
    if (cycle_s >= 12 && cycle_s < 28) {
        d_lat = 0.00060;
    }

    GpsReading r{};
    r.has_fix = true;
    r.lat = ZONE_LAT + d_lat;
    r.lon = ZONE_LON;
    r.satellites = 8;
    r.hdop = 1.1;
    r.fix_age_ms = 200;
    r.has_fix_time = true;

    const uint32_t total_s = now_ms / 1000UL;
    const uint32_t sec = total_s % 60UL;
    const uint32_t min = (total_s / 60UL) % 60UL;
    const uint32_t hr = (10UL + (total_s / 3600UL)) % 24UL;
    snprintf(r.fix_time_iso, sizeof(r.fix_time_iso),
             "2026-12-11T%02lu:%02lu:%02luZ",
             (unsigned long)hr, (unsigned long)min, (unsigned long)sec);
    return r;
}
#endif

GpsReading gps_get_reading(uint32_t now_ms) {
#if SIMULATE_GPS
    return simulated_reading(now_ms);
#else
    (void)now_ms;
    GpsReading r{};
    r.satellites = gps.satellites.isValid() ? gps.satellites.value() : 0;
    r.hdop = gps.hdop.isValid() ? gps.hdop.hdop() : 99.9;
    r.fix_age_ms = gps.location.isValid() ? gps.location.age() : 0xFFFFFFFFUL;
    r.has_fix = gps.location.isValid() && (gps.location.age() < GPS_FIX_MAX_AGE_MS);

    if (r.has_fix) {
        r.lat = gps.location.lat();
        r.lon = gps.location.lng();
    }

    if (gps.date.isValid() && gps.time.isValid() && gps.date.year() >= 2020) {
        r.has_fix_time = true;
        snprintf(r.fix_time_iso, sizeof(r.fix_time_iso),
                 "%04d-%02d-%02dT%02d:%02d:%02dZ",
                 gps.date.year(), gps.date.month(), gps.date.day(),
                 gps.time.hour(), gps.time.minute(), gps.time.second());
    } else {
        r.has_fix_time = false;
        r.fix_time_iso[0] = '\0';
    }

    return r;
#endif
}
