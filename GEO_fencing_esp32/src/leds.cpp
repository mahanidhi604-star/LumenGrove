#include "leds.h"
#include "config.h"

static bool s_blink_state = false;
static uint32_t s_last_blink_ms = 0;
static bool s_l1_solid = false;
static bool s_l1_pin_high = false;
static bool s_l2_pin_high = false;

void leds_init() {
    pinMode(PIN_LED_GPS, OUTPUT);
    pinMode(PIN_LED_ZONE, OUTPUT);
    digitalWrite(PIN_LED_GPS, LOW);
    digitalWrite(PIN_LED_ZONE, LOW);
}

void leds_run_boot_test() {
#if TEST_LEDS
    Serial.println(F("[TEST_LEDS] Starting LED boot check (GPIO25=Green, GPIO26=Red)..."));
    for (int i = 0; i < 3; ++i) {
        digitalWrite(PIN_LED_GPS, HIGH);
        digitalWrite(PIN_LED_ZONE, LOW);
        Serial.printf("[TEST_LEDS] step=%d/3 L1(Green)=ON  L2(Red)=OFF\n", i + 1);
        delay(150);
        digitalWrite(PIN_LED_GPS, LOW);
        digitalWrite(PIN_LED_ZONE, HIGH);
        Serial.printf("[TEST_LEDS] step=%d/3 L1(Green)=OFF L2(Red)=ON\n", i + 1);
        delay(150);
    }
    digitalWrite(PIN_LED_GPS, LOW);
    digitalWrite(PIN_LED_ZONE, LOW);
    Serial.println(F("[TEST_LEDS] Done."));
#endif
}

void leds_update(bool has_fix, bool in_zone, uint32_t now_ms) {
    // L1 (Green, GPIO25): solid ON on valid fix, ~2 Hz blink while searching
    s_l1_solid = has_fix;
    if (has_fix) {
        s_l1_pin_high = true;
    } else {
        if ((uint32_t)(now_ms - s_last_blink_ms) >= LED_BLINK_HALF_MS) {
            s_last_blink_ms = now_ms;
            s_blink_state = !s_blink_state;
        }
        s_l1_pin_high = s_blink_state;
    }
    digitalWrite(PIN_LED_GPS, s_l1_pin_high ? HIGH : LOW);

    // L2 (Red, GPIO26): solid ON when outside zone, OFF when inside zone
    const bool new_l2 = !in_zone;
    if (new_l2 != s_l2_pin_high) {
        Serial.printf("[LED] L2(Red,GPIO26) -> %s\n", new_l2 ? "ON (OUTSIDE)" : "OFF (INSIDE)");
    }
    s_l2_pin_high = new_l2;
    digitalWrite(PIN_LED_ZONE, s_l2_pin_high ? HIGH : LOW);
}

const char* leds_l1_str() {
    if (s_l1_solid) {
        return "SOLID_ON";
    }
    return s_l1_pin_high ? "BLINK_ON" : "BLINK_OFF";
}

const char* leds_l2_str() {
    return s_l2_pin_high ? "ON(OUT)" : "OFF(IN)";
}
