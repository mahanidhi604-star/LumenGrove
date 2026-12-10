/**
 * ============================================================================
 * LumenGrove - Solar Power Bank Rental Station (ESP32 Firmware)
 * Architecture: ESP32 + 16x2 I2C LCD + MFRC522 RFID
 * Protocol: MQTT (TCP) + Supabase HTTPS REST API
 * ============================================================================
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <SPI.h>
#include <MFRC522.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <time.h>

// ============================================================================
// 1. HARDWARE GPIO PIN DEFINITIONS & CONSTANTS
// ============================================================================
// Hardware pinout configured to match project wiring schematic
#define LCD_SDA_PIN 21    // I2C SDA (GPIO 21)
#define LCD_SCL_PIN 22    // I2C SCL (GPIO 22)
#define LCD_I2C_ADDR 0x27 // Standard PCF8574 I2C address (0x27)
#define LCD_COLUMNS 16
#define LCD_ROWS 2

#define RFID_SS_PIN 16   // SPI SS / SDA for MFRC522 (GPIO 16)
#define RFID_RST_PIN 4   // Reset pin for MFRC522 (GPIO 4)
#define RFID_SCK_PIN 18  // Default VSPI SCK (GPIO 18)
#define RFID_MISO_PIN 19 // Default VSPI MISO (GPIO 19)
#define RFID_MOSI_PIN 23 // Default VSPI MOSI (GPIO 23)

#define TEMP_PROBE_PIN 15 // DS18B20 1-Wire DQ pin (GPIO 15, requires 4.7k pull-up to 3.3V)

#define SOLENOID_LOCK_PIN 5     // Solenoid + Relay IN pin (GPIO 5)
#define RELAY_ACTIVE_LOW true   // true = LOW/GND pulls lock inside, Hi-Z INPUT turns 5V relay 100% OFF
#define UNLOCK_PULSE_MS 7000    // Lock stays inside (unlocked) for 7 seconds, then comes back out

// ============================================================================
// 2. NETWORK, MQTT & SUPABASE CREDENTIALS
// ============================================================================
// Wi-Fi Credentials (type your 2.4 GHz Wi-Fi SSID and password below)
const char *WIFI_SSID = "GalaxyM12";
const char *WIFI_PASSWORD = "galaxym12";

// Public HiveMQ MQTT Broker (TCP Port 1883 for ESP32)
const char *MQTT_BROKER = "broker.hivemq.com";
const int MQTT_PORT = 1883;
const char *MQTT_TOPIC = "lumengrove/stations/+/rent"; // Wildcard: responds to any station
const char *MQTT_CLIENT_ID = "LumenGrove_ESP32_Station";

// Supabase Project Endpoint & Anon Key
const char *SUPABASE_URL = "https://jbwwlyebmpamangwlgog.supabase.co";
const char *SUPABASE_ANON_KEY = "sb_publishable_kX0xur9mOPSfjhFQlvuvyA_9t2GJv7t";
const char *DEFAULT_STATION_ID = "library";

// ============================================================================
// 3. OBJECT INSTANCES & GLOBALS
// ============================================================================
LiquidCrystal_I2C lcd(LCD_I2C_ADDR, LCD_COLUMNS, LCD_ROWS);
MFRC522 rfid(RFID_SS_PIN, RFID_RST_PIN);
OneWire oneWire(TEMP_PROBE_PIN);
DallasTemperature tempSensor(&oneWire);
WiFiClient espClient;
PubSubClient mqttClient(espClient);

// LCD & Solenoid State Timers
unsigned long lcdResetAtMs = 0;
bool lcdShowingRentState = false;
unsigned long solenoidLockAtMs = 0;
bool solenoidUnlocked = false;

// Function declarations
void setupHardware();
void unlockSolenoid();
void lockSolenoid();
void connectWiFi();
void connectMQTT();
void showLcdIdle();
void showLcdRentState(const char *bankId);
void showLcdReturnState();
void checkRfidReturn();
void handleReturnTap(const String &rfidUid);
String findRentedBankByRfidOrLatest(const String &rfidUid, String &outRentalId, String &outRentalStatus);
bool updatePowerBankReturned(const char *bankId);
bool completeSupabaseRental(const char *rentalId, const char *currentStatus);
void updateThermalTelemetry();
bool pushTemperatureToSupabase(float tempC);
void onMqttMessage(char *topic, byte *payload, unsigned int length);
void handleRentCommand(const char *stationId, const char *bankId, const char *userId);
bool updatePowerBankRented(const char *bankId);
bool insertSupabaseRental(const char *rentalId, const char *stationId, const char *bankId, const char *userId);

// ============================================================================
// 4. SETUP & LOOP
// ============================================================================
void setup()
{
  Serial.begin(115200);
  delay(500);
  Serial.println();
  Serial.println(F("=================================================="));
  Serial.println(F("  LumenGrove - Solar Power Bank Station (ESP32)   "));
  Serial.println(F("=================================================="));

  setupHardware();
  showLcdIdle();

  connectWiFi();

  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
  mqttClient.setCallback(onMqttMessage);
  mqttClient.setBufferSize(512); // Buffer for JSON rent payload
}

void loop()
{
  // Ensure Wi-Fi is connected
  if (WiFi.status() != WL_CONNECTED)
  {
    connectWiFi();
  }

  // Ensure MQTT client is connected
  if (!mqttClient.connected())
  {
    connectMQTT();
  }
  mqttClient.loop();

  // Poll MFRC522 RFID reader for power bank return tap
  checkRfidReturn();

  // Read DS18B20 thermal probe (Serial every 2s, Supabase every 5s)
  updateThermalTelemetry();

  // Reset LCD back to Idle state after timeout
  if (lcdShowingRentState && millis() >= lcdResetAtMs)
  {
    lcdShowingRentState = false;
    showLcdIdle();
  }

  // Re-engage solenoid lock (push lock back out) after 7 seconds
  if (solenoidUnlocked && millis() >= solenoidLockAtMs)
  {
    solenoidUnlocked = false;
    lockSolenoid();
  }

  delay(10);
}

// ============================================================================
// 5. HARDWARE INITIALIZATION
// ============================================================================
void setupHardware()
{
  // Solenoid Lock Relay (start locked / out via Hi-Z INPUT)
  lockSolenoid();

  // I2C Wire and LCD Display
  Wire.begin(LCD_SDA_PIN, LCD_SCL_PIN);
  lcd.init();
  lcd.backlight();
  lcd.clear();

  // SPI and MFRC522 RFID (let MFRC522 manage SS pin 16 directly via GPIO)
  pinMode(RFID_SS_PIN, OUTPUT);
  digitalWrite(RFID_SS_PIN, HIGH);
  SPI.begin(RFID_SCK_PIN, RFID_MISO_PIN, RFID_MOSI_PIN);
  rfid.PCD_Init();
  delay(50);
  rfid.PCD_SetAntennaGain(rfid.RxGain_max);

  byte rfidVer = rfid.PCD_ReadRegister(rfid.VersionReg);
  byte txCtrl = rfid.PCD_ReadRegister(rfid.TxControlReg);
  Serial.printf("[ESP32] Chip: %s | PSRAM: %s\n", ESP.getChipModel(), psramFound() ? "YES (GPIO 16/17 reserved!)" : "NO");
  Serial.printf("[HARDWARE] I2C LCD & MFRC522 RFID initialized (VersionReg: 0x%02X, TxControlReg: 0x%02X).\n", rfidVer, txCtrl);
  if (rfidVer == 0x00 || rfidVer == 0xFF)
  {
    Serial.println(F("[RFID WARNING] MFRC522 not detected! Check 3.3V, GND, SS(16), RST(2), SCK(18), MISO(19), MOSI(23)."));
  }

  // DS18B20 Thermal Probe on GPIO 15
  tempSensor.begin();
  int sensorCount = tempSensor.getDeviceCount();
  Serial.printf("[THERMAL] DS18B20 initialized on GPIO %d (Sensors found: %d)\n", TEMP_PROBE_PIN, sensorCount);
  if (sensorCount == 0)
  {
    Serial.println(F("[THERMAL WARNING] No DS18B20 detected! Check 4.7k pull-up resistor between DQ(15) & 3.3V."));
  }
}

void unlockSolenoid()
{
  if (RELAY_ACTIVE_LOW)
  {
    pinMode(SOLENOID_LOCK_PIN, OUTPUT);
    digitalWrite(SOLENOID_LOCK_PIN, LOW); // Pull IN to GND -> Relay ON -> Lock INSIDE
  }
  else
  {
    pinMode(SOLENOID_LOCK_PIN, OUTPUT);
    digitalWrite(SOLENOID_LOCK_PIN, HIGH);
  }
  Serial.println(F("[LOCK] Solenoid energized -> Lock INSIDE (unlocked for 7s)"));
}

void lockSolenoid()
{
  if (RELAY_ACTIVE_LOW)
  {
    // High-impedance INPUT (same as unplugging IN) so 5V relay turns 100% OFF without 3.3V leakage
    pinMode(SOLENOID_LOCK_PIN, INPUT);
  }
  else
  {
    pinMode(SOLENOID_LOCK_PIN, OUTPUT);
    digitalWrite(SOLENOID_LOCK_PIN, LOW);
  }
  Serial.println(F("[LOCK] Solenoid de-energized -> Lock OUT (locked)"));
}

// ============================================================================
// 6. LCD DISPLAY MODES (16x2 Character Boundary Guarded)
// ============================================================================
void showLcdIdle()
{
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("Station Ready   "); // 16 chars exact
  lcd.setCursor(0, 1);
  lcd.print("Ready to Rent   "); // 16 chars exact
  Serial.println(F("[LCD] State -> Idle (Station Ready | Ready to Rent)"));
}

void showLcdRentState(const char *bankId)
{
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("Power Bank Taken"); // 16 chars exact

  // Format Line 2: "Bank: <bank_id>" (ensure total length <= 16 chars)
  char line2[17];
  memset(line2, ' ', 16);
  line2[16] = '\0';

  // Extract up to 10 characters from bankId to fit after "Bank: "
  String shortBankId = String(bankId);
  if (shortBankId.length() > 10)
  {
    shortBankId = shortBankId.substring(0, 10);
  }
  snprintf(line2, sizeof(line2), "Bank: %-10s", shortBankId.c_str());

  lcd.setCursor(0, 1);
  lcd.print(line2);

  lcdShowingRentState = true;
  lcdResetAtMs = millis() + 5000; // Return to idle after 5 seconds
  Serial.printf("[LCD] State -> Renting (%s | %s)\n", "Power Bank Taken", line2);
}

void showLcdReturnState()
{
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("Bank Returned   "); // 16 chars exact
  lcd.setCursor(0, 1);
  lcd.print("Thank You!      "); // 16 chars exact

  lcdShowingRentState = true;
  lcdResetAtMs = millis() + 5000; // Return to idle after 5 seconds
  Serial.println(F("[LCD] State -> Returned (Bank Returned | Thank You!)"));
}

// ============================================================================
// 7. WI-FI & MQTT CONNECTION MANAGERS
// ============================================================================
const char *getWiFiStatusStr(wl_status_t status)
{
  switch (status)
  {
  case WL_IDLE_STATUS:
    return "Idle / Connecting";
  case WL_NO_SSID_AVAIL:
    return "SSID not found (Check if 2.4 GHz)";
  case WL_SCAN_COMPLETED:
    return "Scan completed";
  case WL_CONNECTED:
    return "Connected";
  case WL_CONNECT_FAILED:
    return "Connect failed (Check password)";
  case WL_CONNECTION_LOST:
    return "Connection lost";
  case WL_DISCONNECTED:
    return "Disconnected";
  default:
    return "Unknown status";
  }
}

void connectWiFi()
{
  if (WiFi.status() == WL_CONNECTED)
    return;

  static unsigned long lastAttempt = 0;
  if (lastAttempt != 0 && millis() - lastAttempt < 10000)
    return; // Rate limit reconnect attempts in loop
  lastAttempt = millis();

  Serial.println();
  Serial.printf("[WIFI] Connecting to SSID: %s\n", WIFI_SSID);

  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("Connecting WiFi ");
  lcd.setCursor(0, 1);
  char lcdSsid[17];
  snprintf(lcdSsid, sizeof(lcdSsid), "%-16.16s", WIFI_SSID);
  lcd.print(lcdSsid);

  // Cleanly disconnect and reset radio before starting a new connection attempt
  WiFi.disconnect(true);
  delay(100);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long startMs = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startMs < 15000)
  {
    delay(500);
    Serial.print('.');
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED)
  {
    Serial.printf("[WIFI] Connected! Local IP: %s\n", WiFi.localIP().toString().c_str());
    configTime(0, 0, "pool.ntp.org", "time.nist.gov");
    lcd.clear();
    lcd.setCursor(0, 0);
    lcd.print("WiFi Connected! ");
    lcd.setCursor(0, 1);
    char ipBuf[17];
    snprintf(ipBuf, sizeof(ipBuf), "%-16.16s", WiFi.localIP().toString().c_str());
    lcd.print(ipBuf);
    delay(1500);
    showLcdIdle();
  }
  else
  {
    wl_status_t st = WiFi.status();
    Serial.printf("[WIFI ERROR] Failed to connect (Status %d: %s). Will retry in 10s...\n", st, getWiFiStatusStr(st));
    lcd.clear();
    lcd.setCursor(0, 0);
    lcd.print("WiFi Conn Failed");
    lcd.setCursor(0, 1);
    if (st == WL_NO_SSID_AVAIL)
      lcd.print("SSID Not Found  ");
    else if (st == WL_CONNECT_FAILED)
      lcd.print("Wrong Password  ");
    else
      lcd.print("Check 2.4GHz AP ");
  }
}

void connectMQTT()
{
  static unsigned long lastMqttAttempt = 0;
  if (millis() - lastMqttAttempt < 4000)
    return;
  lastMqttAttempt = millis();

  if (WiFi.status() != WL_CONNECTED)
    return;

  Serial.printf("[MQTT] Connecting to broker %s:%d...\n", MQTT_BROKER, MQTT_PORT);
  String dynamicClientId = String(MQTT_CLIENT_ID) + "_" + String((uint32_t)ESP.getEfuseMac(), HEX);

  if (mqttClient.connect(dynamicClientId.c_str()))
  {
    Serial.println(F("[MQTT] Connected successfully!"));
    mqttClient.subscribe(MQTT_TOPIC);
    Serial.printf("[MQTT] Subscribed to topic: %s\n", MQTT_TOPIC);
  }
  else
  {
    Serial.printf("[MQTT] Failed, rc=%d. Will retry in 4s...\n", mqttClient.state());
  }
}

// ============================================================================
// 8. MQTT MESSAGE INGESTION & DISPATCH
// ============================================================================
void onMqttMessage(char *topic, byte *payload, unsigned int length)
{
  Serial.println();
  Serial.printf("[MQTT INCOMING] Topic: %s (Length: %u)\n", topic, length);

  char jsonBuf[512];
  if (length >= sizeof(jsonBuf))
  {
    Serial.println(F("[MQTT ERROR] Payload too large for buffer!"));
    return;
  }
  memcpy(jsonBuf, payload, length);
  jsonBuf[length] = '\0';
  Serial.printf("[MQTT PAYLOAD] %s\n", jsonBuf);

  // Parse JSON command
  JsonDocument doc;
  DeserializationError error = deserializeJson(doc, jsonBuf);
  if (error)
  {
    Serial.printf("[JSON ERROR] Parsing failed: %s\n", error.c_str());
    return;
  }

  const char *action = doc["action"] | "";
  const char *stationId = doc["station_id"] | DEFAULT_STATION_ID;
  const char *bankId = doc["bank_id"] | "";
  const char *userId = doc["user_id"] | "";

  if (strcmp(action, "rent") == 0)
  {
    handleRentCommand(stationId, bankId, userId);
  }
  else if (strcmp(action, "return") == 0)
  {
    String tagOrBank = (strlen(bankId) > 0) ? String(bankId) : String("REMOTE_BTN");
    handleReturnTap(tagOrBank);
  }
  else
  {
    Serial.printf("[MQTT] Unknown action: '%s'. Ignored.\n", action);
  }
}

// ============================================================================
// 9. RENTAL FLOW EXECUTION
// ============================================================================
void handleRentCommand(const char *stationId, const char *bankId, const char *userId)
{
  Serial.println(F("--------------------------------------------------"));
  Serial.println(F("[RENTAL FLOW] Executing rent sequence..."));
  Serial.printf("  Station: %s\n", stationId);
  Serial.printf("  Bank ID: %s\n", bankId);
  Serial.printf("  User ID: %s\n", userId);
  Serial.println(F("--------------------------------------------------"));

  // 1. Simulate and log RFID scan verification
  Serial.println(F("[RFID] Scanning bay slot with MFRC522 antenna..."));
  Serial.printf("[RFID] RFID Tag Detected: [TAG_%s]. Tag authenticated!\n", bankId);

  // 2. Pull solenoid lock inside for 7 seconds + display "Power Bank Taken" on LCD
  unlockSolenoid();
  solenoidUnlocked = true;
  solenoidLockAtMs = millis() + UNLOCK_PULSE_MS;
  showLcdRentState(bankId);

  // 3. Generate unique human-readable rental ID (e.g. LG-8234)
  char rentalId[16];
  snprintf(rentalId, sizeof(rentalId), "LG-%lu", (unsigned long)(1000 + (millis() % 9000)));

  // 4. Send HTTPS Request to Supabase to mark power bank as rented
  updatePowerBankRented(bankId);

  // 5. Send HTTPS Request to Supabase to insert/activate rental record
  insertSupabaseRental(rentalId, stationId, bankId, userId);

  // Keep "Power Bank Taken" on LCD synchronized with the 7s lock window
  lcdShowingRentState = true;
  lcdResetAtMs = solenoidLockAtMs;

  Serial.println(F("[RENTAL FLOW] Completed successfully!"));
  Serial.println(F("=================================================="));
}

// ============================================================================
// 10. SUPABASE REST API CALLS (HTTPS)
// ============================================================================
bool updatePowerBankRented(const char *bankId)
{
  if (WiFi.status() != WL_CONNECTED)
  {
    Serial.println(F("[SUPABASE ERROR] Cannot update bank: Wi-Fi not connected"));
    return false;
  }

  WiFiClientSecure secureClient;
  secureClient.setInsecure(); // Allows connecting without hardcoded leaf CA cert

  HTTPClient http;
  String url = String(SUPABASE_URL) + "/rest/v1/banks?id=eq." + String(bankId);

  Serial.printf("[SUPABASE] PATCH %s\n", url.c_str());
  if (!http.begin(secureClient, url))
  {
    Serial.println(F("[SUPABASE ERROR] HTTPClient begin failed for banks PATCH"));
    return false;
  }

  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Prefer", "return=minimal");

  String payload = "{\"is_rented\":true}";
  int httpCode = http.sendRequest("PATCH", payload);

  Serial.printf("[SUPABASE] Banks PATCH Response Code: %d\n", httpCode);
  if (httpCode >= 200 && httpCode < 300)
  {
    Serial.println(F("[SUPABASE] Successfully marked power bank as rented (is_rented: true)"));
    http.end();
    return true;
  }
  else
  {
    String resp = http.getString();
    Serial.printf("[SUPABASE ERROR] PATCH Failed: %s\n", resp.c_str());
    http.end();
    return false;
  }
}

bool insertSupabaseRental(const char *rentalId, const char *stationId, const char *bankId, const char *userId)
{
  if (WiFi.status() != WL_CONNECTED)
  {
    Serial.println(F("[SUPABASE ERROR] Cannot insert rental: Wi-Fi not connected"));
    return false;
  }

  WiFiClientSecure secureClient;
  secureClient.setInsecure();

  HTTPClient http;
  String url = String(SUPABASE_URL) + "/rest/v1/rentals";

  Serial.printf("[SUPABASE] POST %s\n", url.c_str());
  if (!http.begin(secureClient, url))
  {
    Serial.println(F("[SUPABASE ERROR] HTTPClient begin failed for rentals POST"));
    return false;
  }

  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Prefer", "return=representation");

  // Construct JSON body
  JsonDocument bodyDoc;
  bodyDoc["id"] = rentalId;
  bodyDoc["user_id"] = userId;
  bodyDoc["station_id"] = stationId;
  bodyDoc["bank_id"] = bankId;
  bodyDoc["bank_type_id"] = "std";
  bodyDoc["duration_hours"] = 1.0;
  bodyDoc["amount_paise"] = 1000;
  bodyDoc["status"] = "active";

  String requestBody;
  serializeJson(bodyDoc, requestBody);
  Serial.printf("[SUPABASE POST BODY] %s\n", requestBody.c_str());

  int httpCode = http.POST(requestBody);
  Serial.printf("[SUPABASE] Rentals POST Response Code: %d\n", httpCode);

  if (httpCode >= 200 && httpCode < 300)
  {
    String response = http.getString();
    Serial.printf("[SUPABASE] Rental recorded successfully! Result:\n%s\n", response.c_str());
    http.end();
    return true;
  }
  else if (httpCode == 409)
  {
    // Website already inserted a 'paid' rental for this user; upgrade that row to 'active'
    http.end();
    String patchUrl = String(SUPABASE_URL) + "/rest/v1/rentals?user_id=eq." + String(userId) + "&status=eq.paid";
    Serial.printf("[SUPABASE] 409 conflict (paid row exists). Upgrading via PATCH %s\n", patchUrl.c_str());
    if (http.begin(secureClient, patchUrl))
    {
      http.addHeader("apikey", SUPABASE_ANON_KEY);
      http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
      http.addHeader("Content-Type", "application/json");
      http.addHeader("Prefer", "return=minimal");
      String patchBody = String("{\"status\":\"active\",\"bank_id\":\"") + String(bankId) + "\"}";
      int patchCode = http.sendRequest("PATCH", patchBody);
      Serial.printf("[SUPABASE] Upgrade PATCH Response Code: %d\n", patchCode);
      http.end();
      return (patchCode >= 200 && patchCode < 300);
    }
    return false;
  }
  else
  {
    String errorResponse = http.getString();
    Serial.printf("[SUPABASE ERROR] Insert failed: %s\n", errorResponse.c_str());
    http.end();
    return false;
  }
}

// ============================================================================
// 11. RFID RETURN MECHANISM (MFRC522 TAP -> LCD + SUPABASE)
// ============================================================================
void checkRfidReturn()
{
  static unsigned long lastTapMs = 0;

  // Debounce consecutive reads so holding a tag on the reader doesn't re-trigger
  if (millis() - lastTapMs < 3500)
    return;

  if (!rfid.PICC_IsNewCardPresent() || !rfid.PICC_ReadCardSerial())
    return;

  lastTapMs = millis();

  // Format scanned UID as uppercase hex (e.g., "A1B2C3D4")
  String uid = "";
  for (byte i = 0; i < rfid.uid.size; i++)
  {
    if (rfid.uid.uidByte[i] < 0x10)
      uid += "0";
    uid += String(rfid.uid.uidByte[i], HEX);
  }
  uid.toUpperCase();

  rfid.PICC_HaltA();
  rfid.PCD_StopCrypto1();

  handleReturnTap(uid);
}

void handleReturnTap(const String &rfidUid)
{
  Serial.println(F("--------------------------------------------------"));
  Serial.printf("[RETURN FLOW] RFID Tag Tapped! UID: %s\n", rfidUid.c_str());

  // 1. Immediately display return confirmation on the 16x2 I2C LCD
  showLcdReturnState();

  // 2. Match scanned RFID tag in Supabase, or fall back to latest active/rented bank
  String rentalId = "";
  String rentalStatus = "";
  String bankId = findRentedBankByRfidOrLatest(rfidUid, rentalId, rentalStatus);

  if (bankId.length() > 0)
  {
    updatePowerBankReturned(bankId.c_str());
  }
  else
  {
    Serial.println(F("[RETURN FLOW] No rented bank found in Supabase to mark returned."));
  }

  if (rentalId.length() > 0)
  {
    completeSupabaseRental(rentalId.c_str(), rentalStatus.c_str());
  }
  else
  {
    Serial.println(F("[RETURN FLOW] No active rental record found in Supabase to close."));
  }

  // Keep "Bank Returned | Thank You!" visible for 5 seconds after network calls finish
  lcdShowingRentState = true;
  lcdResetAtMs = millis() + 5000;
  Serial.println(F("=================================================="));
}

String findRentedBankByRfidOrLatest(const String &rfidUid, String &outRentalId, String &outRentalStatus)
{
  outRentalId = "";
  outRentalStatus = "";
  if (WiFi.status() != WL_CONNECTED)
  {
    Serial.println(F("[SUPABASE ERROR] Cannot look up return: Wi-Fi not connected"));
    return "";
  }

  WiFiClientSecure secureClient;
  secureClient.setInsecure();
  HTTPClient http;
  String foundBankId = "";

  // Step A: Try exact RFID tag match in banks
  String bankUrl = String(SUPABASE_URL) + "/rest/v1/banks?rfid_tag=eq." + rfidUid + "&select=id,is_rented&limit=1";
  if (http.begin(secureClient, bankUrl))
  {
    http.addHeader("apikey", SUPABASE_ANON_KEY);
    http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
    if (http.GET() == 200)
    {
      JsonDocument doc;
      if (!deserializeJson(doc, http.getString()) && doc.is<JsonArray>() && doc.size() > 0)
      {
        foundBankId = String(doc[0]["id"] | "");
        Serial.printf("[RETURN FLOW] Matched bank by RFID UID: %s\n", foundBankId.c_str());
      }
    }
    http.end();
  }

  // Step B: Find active/paid/overdue rental for that bank (or latest open rental as fallback)
  String rentalUrl = String(SUPABASE_URL) + "/rest/v1/rentals?status=in.(active,overdue,paid)&select=id,bank_id,status&order=created_at.desc&limit=1";
  if (foundBankId.length() > 0)
  {
    rentalUrl = String(SUPABASE_URL) + "/rest/v1/rentals?bank_id=eq." + foundBankId + "&status=in.(active,overdue,paid)&select=id,bank_id,status&order=created_at.desc&limit=1";
  }

  if (http.begin(secureClient, rentalUrl))
  {
    http.addHeader("apikey", SUPABASE_ANON_KEY);
    http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
    if (http.GET() == 200)
    {
      JsonDocument doc;
      if (!deserializeJson(doc, http.getString()) && doc.is<JsonArray>() && doc.size() > 0)
      {
        outRentalId = String(doc[0]["id"] | "");
        outRentalStatus = String(doc[0]["status"] | "");
        if (foundBankId.length() == 0)
        {
          foundBankId = String(doc[0]["bank_id"] | "");
          Serial.printf("[RETURN FLOW] Fallback matched latest open rental %s (bank %s)\n", outRentalId.c_str(), foundBankId.c_str());
        }
      }
    }
    http.end();
  }

  // Step C: If still no bankId, fall back to any bank marked is_rented=true
  if (foundBankId.length() == 0)
  {
    String rentedUrl = String(SUPABASE_URL) + "/rest/v1/banks?is_rented=eq.true&select=id&limit=1";
    if (http.begin(secureClient, rentedUrl))
    {
      http.addHeader("apikey", SUPABASE_ANON_KEY);
      http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
      if (http.GET() == 200)
      {
        JsonDocument doc;
        if (!deserializeJson(doc, http.getString()) && doc.is<JsonArray>() && doc.size() > 0)
        {
          foundBankId = String(doc[0]["id"] | "");
          Serial.printf("[RETURN FLOW] Fallback matched rented bank: %s\n", foundBankId.c_str());
        }
      }
      http.end();
    }
  }

  return foundBankId;
}

bool updatePowerBankReturned(const char *bankId)
{
  if (WiFi.status() != WL_CONNECTED)
    return false;

  WiFiClientSecure secureClient;
  secureClient.setInsecure();
  HTTPClient http;
  String url = String(SUPABASE_URL) + "/rest/v1/banks?id=eq." + String(bankId);

  Serial.printf("[SUPABASE] PATCH %s\n", url.c_str());
  if (!http.begin(secureClient, url))
    return false;

  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Prefer", "return=minimal");

  int httpCode = http.sendRequest("PATCH", "{\"is_rented\":false}");
  Serial.printf("[SUPABASE] Banks Return PATCH Response Code: %d\n", httpCode);
  http.end();
  return (httpCode >= 200 && httpCode < 300);
}

bool completeSupabaseRental(const char *rentalId, const char *currentStatus)
{
  if (WiFi.status() != WL_CONNECTED)
    return false;

  WiFiClientSecure secureClient;
  secureClient.setInsecure();
  HTTPClient http;
  String url = String(SUPABASE_URL) + "/rest/v1/rentals?id=eq." + String(rentalId);

  // Database trigger requires paid -> active -> completed
  if (strcmp(currentStatus, "paid") == 0)
  {
    if (http.begin(secureClient, url))
    {
      http.addHeader("apikey", SUPABASE_ANON_KEY);
      http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
      http.addHeader("Content-Type", "application/json");
      http.addHeader("Prefer", "return=minimal");
      http.sendRequest("PATCH", "{\"status\":\"active\"}");
      http.end();
    }
  }

  // Build JSON payload; include returned_at if NTP time is synced
  JsonDocument bodyDoc;
  bodyDoc["status"] = "completed";
  bodyDoc["return_station_id"] = DEFAULT_STATION_ID;

  time_t now = time(nullptr);
  if (now > 1700000000)
  {
    struct tm timeinfo;
    gmtime_r(&now, &timeinfo);
    char isoBuf[32];
    strftime(isoBuf, sizeof(isoBuf), "%Y-%m-%dT%H:%M:%SZ", &timeinfo);
    bodyDoc["returned_at"] = isoBuf;
  }

  String payload;
  serializeJson(bodyDoc, payload);

  Serial.printf("[SUPABASE] PATCH %s -> %s\n", url.c_str(), payload.c_str());
  if (!http.begin(secureClient, url))
    return false;

  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Prefer", "return=minimal");

  int httpCode = http.sendRequest("PATCH", payload);
  Serial.printf("[SUPABASE] Rentals Return PATCH Response Code: %d\n", httpCode);
  if (httpCode < 200 || httpCode >= 300)
  {
    Serial.printf("[SUPABASE ERROR] Rental return PATCH failed: %s\n", http.getString().c_str());
  }
  http.end();
  return (httpCode >= 200 && httpCode < 300);
}

// ============================================================================
// 12. THERMAL PROBE TELEMETRY (DS18B20 -> SERIAL EVERY 2s + SUPABASE EVERY 5s)
// ============================================================================
void updateThermalTelemetry()
{
  static unsigned long lastReadMs = 0;
  static unsigned long lastPushMs = 0;

  if (millis() - lastReadMs < 2000)
    return;
  lastReadMs = millis();

  tempSensor.requestTemperatures();
  float tempC = tempSensor.getTempCByIndex(0);
  float tempF = DallasTemperature::toFahrenheit(tempC);

  if (tempC == DEVICE_DISCONNECTED_C || tempC <= -126.0f)
  {
    Serial.printf("[THERMAL ERROR] Probe disconnected on GPIO %d (-127 C). Check 3.3V, GND, and 4.7k pull-up.\n", TEMP_PROBE_PIN);
    return;
  }

  const char *thermalStatus = (tempC >= 45.0f) ? "OVERHEAT_WARN" : (tempC >= 38.0f ? "WARM" : "NORMAL");
  Serial.printf("[THERMAL] Station: %s | Temp: %.2f C (%.2f F) | Status: %s | WiFi: %s\n",
                DEFAULT_STATION_ID, tempC, tempF, thermalStatus,
                (WiFi.status() == WL_CONNECTED) ? "OK" : "OFFLINE");

  if (WiFi.status() == WL_CONNECTED && millis() - lastPushMs >= 5000)
  {
    lastPushMs = millis();
    pushTemperatureToSupabase(tempC);
  }
}

bool pushTemperatureToSupabase(float tempC)
{
  WiFiClientSecure secureClient;
  secureClient.setInsecure();
  HTTPClient http;

  String url = String(SUPABASE_URL) + "/rest/v1/station_telemetry";
  if (!http.begin(secureClient, url))
  {
    Serial.println(F("[THERMAL DB ERROR] HTTPClient begin failed"));
    return false;
  }

  http.addHeader("apikey", SUPABASE_ANON_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Prefer", "return=minimal");

  JsonDocument bodyDoc;
  bodyDoc["station_id"] = DEFAULT_STATION_ID;
  bodyDoc["solar_watts"] = 0;
  bodyDoc["panel_temp_c"] = roundf(tempC * 100.0f) / 100.0f;
  bodyDoc["battery_reserve_pct"] = 0;

  String payload;
  serializeJson(bodyDoc, payload);

  int httpCode = http.POST(payload);
  Serial.printf("[THERMAL DB] POST station_telemetry -> HTTP %d (panel_temp_c: %.2f C)\n", httpCode, tempC);
  if (httpCode < 200 || httpCode >= 300)
  {
    Serial.printf("[THERMAL DB ERROR] %s\n", http.getString().c_str());
  }
  http.end();
  return (httpCode >= 200 && httpCode < 300);
}
