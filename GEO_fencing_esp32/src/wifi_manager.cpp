#include "wifi_manager.h"
#include "config.h"
#include "secrets.h"
#include <WiFi.h>

static uint32_t s_backoff_ms = WIFI_BACKOFF_MIN_MS;
static uint32_t s_last_attempt_ms = 0;
static bool s_was_connected = false;

void wifi_init() {
    WiFi.mode(WIFI_STA);
    // Keep Wi-Fi modem awake so power bank USB-A load stays active and latency stays low.
    WiFi.setSleep(false);
    WiFi.setAutoReconnect(false);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    s_last_attempt_ms = millis();
}

void wifi_update(uint32_t now_ms) {
    const wl_status_t st = WiFi.status();
    if (st == WL_CONNECTED) {
        if (!s_was_connected) {
            s_was_connected = true;
            s_backoff_ms = WIFI_BACKOFF_MIN_MS;
        }
        return;
    }

    s_was_connected = false;

    if ((uint32_t)(now_ms - s_last_attempt_ms) >= s_backoff_ms) {
        s_last_attempt_ms = now_ms;
        WiFi.disconnect(false);
        WiFi.begin(WIFI_SSID, WIFI_PASS);

        uint32_t next_backoff = s_backoff_ms * 2;
        if (next_backoff > WIFI_BACKOFF_MAX_MS) {
            next_backoff = WIFI_BACKOFF_MAX_MS;
        }
        s_backoff_ms = next_backoff;
    }
}

bool wifi_is_connected() {
    return WiFi.status() == WL_CONNECTED;
}

const char* wifi_status_str() {
    switch (WiFi.status()) {
        case WL_CONNECTED:       return "CONNECTED";
        case WL_IDLE_STATUS:     return "IDLE";
        case WL_NO_SSID_AVAIL:   return "NO_SSID";
        case WL_SCAN_COMPLETED:  return "SCAN_DONE";
        case WL_CONNECT_FAILED:  return "AUTH_FAIL";
        case WL_CONNECTION_LOST: return "CONN_LOST";
        case WL_DISCONNECTED:    return "DISCONNECTED";
        default:                 return "UNKNOWN";
    }
}
