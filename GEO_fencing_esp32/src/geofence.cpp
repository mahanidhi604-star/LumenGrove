#include "geofence.h"
#include <math.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static constexpr double EARTH_RADIUS_M = 6371000.0;

static double deg_to_rad(double deg) {
    return deg * (M_PI / 180.0);
}

double geofence_haversine_m(double lat1, double lon1, double lat2, double lon2) {
    const double d_lat = deg_to_rad(lat2 - lat1);
    const double d_lon = deg_to_rad(lon2 - lon1);
    const double r_lat1 = deg_to_rad(lat1);
    const double r_lat2 = deg_to_rad(lat2);

    const double sin_dlat = sin(d_lat * 0.5);
    const double sin_dlon = sin(d_lon * 0.5);

    const double a = (sin_dlat * sin_dlat) +
                     cos(r_lat1) * cos(r_lat2) * (sin_dlon * sin_dlon);
    const double clamped_a = (a > 1.0) ? 1.0 : ((a < 0.0) ? 0.0 : a);
    const double c = 2.0 * atan2(sqrt(clamped_a), sqrt(1.0 - clamped_a));
    return EARTH_RADIUS_M * c;
}

void geofence_init(GeofenceState* state, bool initial_in_zone) {
    state->in_zone = initial_in_zone;
    state->has_pending_change = false;
    state->pending_in_zone = initial_in_zone;
    state->pending_since_ms = 0;
    state->last_distance_m = 0.0;
}

bool geofence_update(GeofenceState* state,
                     const GeofenceConfig* cfg,
                     bool has_fix,
                     double lat,
                     double lon,
                     uint32_t now_ms) {
    if (!has_fix) {
        // Keep last known zone state; clear pending transition so stale timers do not carry over.
        state->has_pending_change = false;
        return false;
    }

    const double dist = geofence_haversine_m(cfg->center_lat, cfg->center_lon, lat, lon);
    state->last_distance_m = dist;

    // Hysteresis: require a larger radius to exit than to re-enter.
    const bool raw_in_zone = state->in_zone
                                 ? (dist <= cfg->exit_radius_m)
                                 : (dist <= cfg->enter_radius_m);

    if (raw_in_zone == state->in_zone) {
        state->has_pending_change = false;
        return false;
    }

    if (!state->has_pending_change || state->pending_in_zone != raw_in_zone) {
        state->has_pending_change = true;
        state->pending_in_zone = raw_in_zone;
        state->pending_since_ms = now_ms;
        return false;
    }

    if ((uint32_t)(now_ms - state->pending_since_ms) >= cfg->debounce_ms) {
        state->in_zone = raw_in_zone;
        state->has_pending_change = false;
        return true;
    }

    return false;
}
