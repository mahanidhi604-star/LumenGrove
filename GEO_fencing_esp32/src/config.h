#ifndef CONFIG_H
#define CONFIG_H

#include <Arduino.h>

// ============================================================================
// LumenGrove Geofence Tracker - Configuration
// ============================================================================
// Board: ESP32-WROOM-32D DevKit (DOIT DevKit v1 pinout)
// NOTE on silkscreen labels:
//   - GPIO16 is often labeled "RX2"
//   - GPIO17 is often labeled "TX2"
//   - GPIO25 is often labeled "D25" or "25"
//   - GPIO26 is often labeled "D26" or "26"
// ============================================================================

// --- Compile-time Demo & Debug Flags ----------------------------------------
// Set to 1 (or pass -DSIMULATE_GPS=1 in platformio.ini) to replay fake GPS
// coordinates indoors (inside -> outside -> back inside).
#ifndef SIMULATE_GPS
#define SIMULATE_GPS 0
#endif

// Set to 1 to blink both LEDs at boot as a hardware wiring check.
#ifndef TEST_LEDS
#define TEST_LEDS 1
#endif

// DEBUG ONLY: Set to 1 to skip TLS root CA verification (setInsecure()).
// Keep 0 for normal operation so TLS verifies Supabase's certificate.
#ifndef SUPABASE_INSECURE_DEBUG
#define SUPABASE_INSECURE_DEBUG 0
#endif

// --- Hardware Pinout (do not change) ----------------------------------------
constexpr int PIN_GPS_RX   = 16;  // ESP32 RX2 <- NEO-6M TX
constexpr int PIN_GPS_TX   = 17;  // ESP32 TX2 -> NEO-6M RX
constexpr uint32_t GPS_BAUD = 9600;

constexpr int PIN_LED_GPS  = 25;  // L1: Green LED (GPS status) via 330 ohm -> GND
constexpr int PIN_LED_ZONE = 26;  // L2: Red LED (Zone status) via 330 ohm -> GND

// --- Power Bank Identity ----------------------------------------------------
// Must match the RFID tag ID on the power bank.
// Replace "BANK_001" with your <<BANK_ID>>.
constexpr const char* BANK_ID = "BANK_001";

// --- Geofence Zone (Kiosk Centre) -------------------------------------------
// Initialized from laptop Windows Location Services (accuracy ~55 m).
constexpr double ZONE_LAT           = 12.923454;  // <<KIOSK_LAT>>
constexpr double ZONE_LON           = 77.501199;  // <<KIOSK_LON>>
constexpr double ZONE_RADIUS_M      = 1.0;        // Enter radius (meters)
constexpr double ZONE_EXIT_RADIUS_M = 1.2;        // Exit radius for hysteresis (meters)
constexpr uint32_t ZONE_DEBOUNCE_MS = 5000;       // New state must hold for 5 s

// --- GPS & LED Timings ------------------------------------------------------
constexpr uint32_t GPS_FIX_MAX_AGE_MS  = 3000;    // Fix valid if age < 3 s
constexpr uint32_t LED_BLINK_HALF_MS   = 250;     // 250 ms on / 250 ms off (~2 Hz)
constexpr uint32_t SERIAL_LOG_MS       = 1000;    // 1 Hz diagnostic log

// --- Supabase REST Endpoint -------------------------------------------------
// Replace <<PROJECT_REF>> and <<TABLE_NAME>> with your Supabase project/table.
// Note: Only the anon key (in secrets.h) goes on the device; RLS is insert-only.
constexpr const char* SUPABASE_HOST       = "jbwwlyebmpamangwlgog.supabase.co";
constexpr const char* SUPABASE_TABLE      = "geofence_readings";             // <<TABLE_NAME>>
constexpr const char* SUPABASE_ZONE_TABLE = "geofence_zones";
constexpr uint32_t    HTTP_TIMEOUT_MS     = 5000;
constexpr uint32_t    REPORT_INTERVAL_MS  = 5000;   // Send every 5 s while fix is valid
constexpr uint32_t    ZONE_SYNC_INTERVAL_MS = 2500; // Poll mobile-set zone center every 2.5 s
constexpr size_t      REPORT_QUEUE_SIZE   = 20;     // Ring buffer capacity for offline retries

// --- Wi-Fi & Watchdog -------------------------------------------------------
constexpr uint32_t WIFI_BACKOFF_MIN_MS = 2000;
constexpr uint32_t WIFI_BACKOFF_MAX_MS = 60000;
constexpr uint32_t WDT_TIMEOUT_S       = 15;      // Hardware watchdog timeout (seconds)

#endif  // CONFIG_H
