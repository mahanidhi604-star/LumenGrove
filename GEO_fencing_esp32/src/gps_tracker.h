#ifndef GPS_TRACKER_H
#define GPS_TRACKER_H

#include <Arduino.h>

struct GpsReading {
    bool has_fix;
    double lat;
    double lon;
    uint32_t satellites;
    double hdop;
    uint32_t fix_age_ms;
    bool has_fix_time;
    char fix_time_iso[32];  // "YYYY-MM-DDTHH:MM:SSZ"
};

void gps_init();
void gps_poll(uint32_t now_ms);
GpsReading gps_get_reading(uint32_t now_ms);

#endif  // GPS_TRACKER_H
