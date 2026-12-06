# LumenGrove

A campus solar-powered **Power Bank** rental and microgrid telemetry system for the RVCE campus.

## Hardware & Fleet

**Station**:
A campus kiosk location that houses charging hardware, one or more **Bays**, and telemetry sensors.
_Avoid_: Kiosk, hub, node, dock (when referring to the location as a whole)

**Physical Station**:
The single **Station** backed by real ESP32 hardware (`library` in the station list), capable of streaming live **Readings** and entering fallback simulation if silent.
_Avoid_: Real station, live station, hardware unit

**Simulated Station**:
A **Station** without physical hardware (`mm`, `mingoes`, `cauvery`) whose **Readings** are always generated in the browser.
_Avoid_: Virtual station, fake station, mock station

**Bay**:
An individual locked charging slot inside a **Station** that holds one **Power Bank**.
_Avoid_: Slot, dock, port, locker

**Power Bank**:
A portable rechargeable battery pack rented by a student from a **Bay** and returned to any **Station**.
_Avoid_: Bank, battery, cell, pack (when referring to the rentable unit)

**Tracker**:
A GPS module reporting latitude, longitude, horizontal dilution of precision, and battery percentage for a **Power Bank** or asset.
_Avoid_: GPS unit, locator

## Telemetry & Alerts

**Channel**:
A named stream of telemetry measurements or discrete states emitted by a **Station** (for example, pack voltage or relay state).
_Avoid_: Metric, sensor, signal, feed

**Reading**:
A single timestamped observation for one **Channel** at one **Station**, either numeric or an event state.
_Avoid_: Sample, data point, row, log

**Source**:
The active electrical supply feeding a **Station**'s charger, either solar or grid.
_Avoid_: Power mode, input, supply

**Geofence**:
The circular campus perimeter around RVCE used to classify a **Tracker** position as inside or outside campus after hysteresis.
_Avoid_: Boundary, fence, zone, perimeter

**Alert**:
A threshold or connectivity condition raised when a **Channel** crosses its warning or critical limit, or stops reporting for three intervals.
_Avoid_: Alarm, notification, error, fault
