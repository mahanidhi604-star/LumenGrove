# 0003: Single Physical Station Identity and Legacy station_01 Mapping

- **Status**: accepted

We define `PHYSICAL_STATION_ID = 'library'` in one shared config (`js/sensor-config.js`) as the sole physical 1-bay station, while `mm`, `mingoes`, and `cauvery` remain permanently simulated. Station badges (`Library (live hardware)` vs `Simulated` vs `Fallback`) reflect whether a station has real hardware and live data, independent of the global Live/Simulated switch; the 15 s silence fallback applies per station and only to `library`.

## Considered Options

- **Change `DEFAULT_STATION_ID` in `esp32_code/src/main.cpp` to `"library"` (preferred)**: Keeps one canonical ID across firmware, database, and UI.
- **Alias `station_01 -> library` in `ingest-reading` Edge Function only**: Fallback option if the ESP32 is already flashed and cannot be reflashed before the demo; documented with a comment in the Edge Function if chosen.

## Consequences

- No other file may hardcode `'library'` or `'station_01'` as the physical station identifier; everything reads `PHYSICAL_STATION_ID`.
- Before modifying `esp32_code/src/main.cpp` or deploying `ingest-reading`, we will confirm with the user whether to reflash the ESP32 or enable the `station_01 -> library` alias.
