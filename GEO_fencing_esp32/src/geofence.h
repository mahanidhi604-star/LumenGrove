#ifndef GEOFENCE_H
#define GEOFENCE_H

#include <stdbool.h>
#include <stdint.h>

// Pure geofence logic (no Arduino/hardware dependencies so it can be unit-tested).

struct GeofenceConfig {
    double center_lat;
    double center_lon;
    double enter_radius_m;
    double exit_radius_m;
    uint32_t debounce_ms;
};

struct GeofenceState {
    bool in_zone;
    bool has_pending_change;
    bool pending_in_zone;
    uint32_t pending_since_ms;
    double last_distance_m;
};

// Returns great-circle distance in meters between two WGS-84 coordinates.
double geofence_haversine_m(double lat1, double lon1, double lat2, double lon2);

// Initializes state with an assumed starting zone state (default: inside kiosk).
void geofence_init(GeofenceState* state, bool initial_in_zone);

// Updates geofence state using hysteresis + time debounce.
// If has_fix is false, preserves last known in_zone and clears any pending transition.
// Returns true if in_zone flipped on this update.
bool geofence_update(GeofenceState* state,
                     const GeofenceConfig* cfg,
                     bool has_fix,
                     double lat,
                     double lon,
                     uint32_t now_ms);

#endif  // GEOFENCE_H
