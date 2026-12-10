#ifndef WIFI_MANAGER_H
#define WIFI_MANAGER_H

#include <Arduino.h>

void wifi_init();
void wifi_update(uint32_t now_ms);
bool wifi_is_connected();
const char* wifi_status_str();

#endif  // WIFI_MANAGER_H
