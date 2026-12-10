#include "supabase_client.h"
#include "wifi_manager.h"
#include "secrets.h"

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>

// GlobalSign ECC Root CA - R4 (Google Trust Services WE1) + ISRG Root X1 (Let's Encrypt)
// Used by Supabase / Cloudflare TLS edges.
// If your region uses a different root CA and TLS fails, verify the chain or
// temporarily enable SUPABASE_INSECURE_DEBUG=1 for local debugging only.
static const char* SUPABASE_ROOT_CA =
    "-----BEGIN CERTIFICATE-----\n"
    "MIIB3DCCAYOgAwIBAgINAgPlfvU/k/2lCSGypjAKBggqhkjOPQQDAjBQMSQwIgYD\n"
    "VQQLExtHbG9iYWxTaWduIEVDQyBSb290IENBIC0gUjQxEzARBgNVBAoTCkdsb2Jh\n"
    "bFNpZ24xEzARBgNVBAMTCkdsb2JhbFNpZ24wHhcNMTIxMTEzMDAwMDAwWhcNMzgw\n"
    "MTE5MDMxNDA3WjBQMSQwIgYDVQQLExtHbG9iYWxTaWduIEVDQyBSb290IENBIC0g\n"
    "UjQxEzARBgNVBAoTCkdsb2JhbFNpZ24xEzARBgNVBAMTCkdsb2JhbFNpZ24wWTAT\n"
    "BgcqhkjOPQIBBggqhkjOPQMBBwNCAAS4xnnTj2wlDp8uORkcA6SumuU5BwkWymOx\n"
    "uYb4ilfBV85C+nOh92VC/x7BALJucw7/xyHlGKSq2XE/qNS5zowdo0IwQDAOBgNV\n"
    "HQ8BAf8EBAMCAYYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4EFgQUVLB7rUW44kB/\n"
    "+wpu+74zyTyjhNUwCgYIKoZIzj0EAwIDRwAwRAIgIk90crlgr/HmnKAWBVBfw147\n"
    "bmF0774BxL4YSFlhgjICICadVGNA3jdgUM/I2O2dgq43mLyjj0xMqTQrbO/7lZsm\n"
    "-----END CERTIFICATE-----\n"
    "-----BEGIN CERTIFICATE-----\n"
    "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\n"
    "-----END CERTIFICATE-----\n";

static TelemetryRecord s_queue[REPORT_QUEUE_SIZE];
static size_t s_head = 0;
static size_t s_count = 0;
static int s_last_http_code = 0;
static uint32_t s_last_send_ms = 0;
static uint32_t s_retry_wait_ms = 0;

void supabase_init() {
    s_head = 0;
    s_count = 0;
    s_last_http_code = 0;
    s_last_send_ms = 0;
    s_retry_wait_ms = 0;
}

void supabase_enqueue(const TelemetryRecord& rec) {
    if (s_count == REPORT_QUEUE_SIZE) {
        // Ring buffer full: drop oldest to retain most recent readings.
        s_head = (s_head + 1) % REPORT_QUEUE_SIZE;
        s_count--;
    }
    const size_t tail = (s_head + s_count) % REPORT_QUEUE_SIZE;
    s_queue[tail] = rec;
    s_count++;
}

static void configure_tls(WiFiClientSecure& client) {
#if SUPABASE_INSECURE_DEBUG
    client.setInsecure();
#elif defined(ESP_ARDUINO_VERSION) && (ESP_ARDUINO_VERSION >= ESP_ARDUINO_VERSION_VAL(3, 1, 0))
    client.useBuiltinCACertBundle();
#else
    client.setCACert(SUPABASE_ROOT_CA);
#endif
}

static bool post_record(const TelemetryRecord& rec) {
    WiFiClientSecure client;
    configure_tls(client);

    HTTPClient http;
    char url[160];
    snprintf(url, sizeof(url), "https://%s/rest/v1/%s", SUPABASE_HOST, SUPABASE_TABLE);

    http.setConnectTimeout(HTTP_TIMEOUT_MS);
    http.setTimeout(HTTP_TIMEOUT_MS);

    if (!http.begin(client, url)) {
        s_last_http_code = -1;
        return false;
    }

    http.addHeader("apikey", SUPABASE_ANON_KEY);
    if (strncmp(SUPABASE_ANON_KEY, "eyJ", 3) == 0) {
        http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
    }
    http.addHeader("Content-Type", "application/json");
    http.addHeader("Prefer", "return=minimal");

    JsonDocument doc;
    doc["bank_id"] = BANK_ID;
    doc["in_zone"] = rec.in_zone;
    doc["has_fix"] = rec.has_fix;

    if (rec.has_fix) {
        doc["lat"] = rec.lat;
        doc["lon"] = rec.lon;
    } else {
        doc["lat"] = nullptr;
        doc["lon"] = nullptr;
    }

    if (rec.has_fix && rec.has_fix_time) {
        doc["fix_time"] = rec.fix_time_iso;
    } else {
        doc["fix_time"] = nullptr;
    }

    String body;
    serializeJson(doc, body);

    const int code = http.POST(body);
    s_last_http_code = code;
    if (code < 0) {
        char tls_err[128] = {0};
        client.lastError(tls_err, sizeof(tls_err));
        Serial.printf("[SUPABASE] POST failed: http=%d err=%s tls=%s\n",
                      code, http.errorToString(code).c_str(), tls_err);
    }
    http.end();

    return (code >= 200 && code < 300);
}

void supabase_process(uint32_t now_ms) {
    if (s_count == 0 || !wifi_is_connected()) {
        return;
    }
    if ((uint32_t)(now_ms - s_last_send_ms) < s_retry_wait_ms) {
        return;
    }

    s_last_send_ms = now_ms;
    if (post_record(s_queue[s_head])) {
        s_head = (s_head + 1) % REPORT_QUEUE_SIZE;
        s_count--;
        s_retry_wait_ms = 0;
    } else {
        s_retry_wait_ms = 2000;
    }
}

size_t supabase_queue_count() {
    return s_count;
}

int supabase_last_http_code() {
    return s_last_http_code;
}

bool supabase_fetch_zone(double* lat, double* lon, double* radius_m) {
    if (!wifi_is_connected() || !lat || !lon) {
        return false;
    }

    WiFiClientSecure client;
    configure_tls(client);

    HTTPClient http;
    char url[192];
    snprintf(url, sizeof(url),
             "https://%s/rest/v1/%s?id=eq.default&select=lat,lon,radius_m",
             SUPABASE_HOST, SUPABASE_ZONE_TABLE);

    http.setConnectTimeout(HTTP_TIMEOUT_MS);
    http.setTimeout(HTTP_TIMEOUT_MS);

    if (!http.begin(client, url)) {
        return false;
    }

    http.addHeader("apikey", SUPABASE_ANON_KEY);
    if (strncmp(SUPABASE_ANON_KEY, "eyJ", 3) == 0) {
        http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
    }

    const int code = http.GET();
    if (code < 0) {
        char tls_err[128] = {0};
        client.lastError(tls_err, sizeof(tls_err));
        Serial.printf("[ZONE] GET failed: http=%d err=%s tls=%s\n",
                      code, http.errorToString(code).c_str(), tls_err);
        http.end();
        return false;
    }
    if (code < 200 || code >= 300) {
        Serial.printf("[ZONE] GET failed: http=%d\n", code);
        http.end();
        return false;
    }

    String payload = http.getString();
    http.end();

    JsonDocument doc;
    if (deserializeJson(doc, payload) != DeserializationError::Ok) {
        return false;
    }
    if (!doc.is<JsonArray>() || doc.size() == 0) {
        return false;
    }

    JsonObject row = doc[0];
    if (row["lat"].isNull() || row["lon"].isNull()) {
        return false;
    }

    const double new_lat = row["lat"].as<double>();
    const double new_lon = row["lon"].as<double>();
    if (!isfinite(new_lat) || !isfinite(new_lon)) {
        return false;
    }

    *lat = new_lat;
    *lon = new_lon;
    if (radius_m && !row["radius_m"].isNull()) {
        const double new_r = row["radius_m"].as<double>();
        if (isfinite(new_r) && new_r > 0.0) {
            *radius_m = new_r;
        }
    }
    return true;
}
