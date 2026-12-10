#ifndef LEDS_H
#define LEDS_H

#include <Arduino.h>

void leds_init();
void leds_run_boot_test();
void leds_update(bool has_fix, bool in_zone, uint32_t now_ms);
const char* leds_l1_str();
const char* leds_l2_str();

#endif  // LEDS_H
