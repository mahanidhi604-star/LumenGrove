#ifndef SUPABASE_CLIENT_H
#define SUPABASE_CLIENT_H

#include <Arduino.h>
#include "config.h"

struct TelemetryRecord {
    bool has_fix;
    double lat;
    double lon;
    uint32_t satellites;
    bool in_zone;
    bool has_fix_time;
    char fix_time_iso[32];
};

void supabase_init();
void supabase_enqueue(const TelemetryRecord& rec);
void supabase_process(uint32_t now_ms);
bool supabase_fetch_zone(double* lat, double* lon, double* radius_m);
size_t supabase_queue_count();
int supabase_last_http_code();

#endif  // SUPABASE_CLIENT_H
