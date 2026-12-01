/*
 * IGNITE — Smart Safety System (ESP32 Firmware)
 * Deteksi Api dan Asap (MQ-2 + DHT22 -> LED, Buzzer, Servo Ventilasi, Relay Pompa)
 *
 * Prinsip utama:
 * - Alat tetap bekerja penuh secara otonom walau Wi-Fi / Broker MQTT / Dashboard mati.
 * - Semua aturan keselamatan (ventilasi, alarm senyap, batas waktu pompa) ditegakkan di ESP32.
 * - Kompatibel dengan simulasi Wokwi (WiFi "Wokwi-GUEST" + broker.hivemq.com) maupun ESP32 fisik.
 */

#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <ESP32Servo.h>

// ============================================================
// KONFIGURASI JARINGAN & MQTT
// ============================================================
const char* WIFI_SSID     = "Wokwi-GUEST";
const char* WIFI_PASS     = "";
const int   WIFI_CHANNEL  = 6;               // 6 untuk Wokwi; ubah ke 0 untuk Wi-Fi fisik

const char* MQTT_HOST     = "broker.hivemq.com";
const int   MQTT_PORT     = 1883;

// HARUS sama dengan MQTT_PREFIX di server/.env + "/esp32-01"
#define PREFIX              "ignite/x9m4kp/esp32-01"
#define FIRMWARE_VERSION    "1.1.0"

// ============================================================
// KONFIGURASI FITUR OPSIONAL
// ============================================================
#define AKTIFKAN_STATUS_PANAS true   // true: 4 status (AMAN/ASAP/PANAS/API), false: 3 status
#define FITUR_POMPA           true   // true: relay pompa di GPIO 19 aktif, false: nonaktif

// ============================================================
// KONFIGURASI PIN
// ============================================================
const int PIN_MQ2         = 34;      // Analog ADC (0 - 4095)
const int PIN_DHT         = 4;       // DHT22 Data
const int PIN_LED_MERAH   = 25;      // Indikator WASPADA / BAHAYA
const int PIN_LED_HIJAU   = 26;      // Indikator AMAN
const int PIN_BUZZER      = 27;      // Buzzer alarm
const int PIN_SERVO       = 18;      // Servo ventilasi (0° / 90° / 180°)
const int PIN_RELAY_POMPA = 19;      // Relay pompa air (opsional)

#define DHTTYPE DHT22

// ============================================================
// AMBANG DETEKSI & BATAS KESELAMATAN
// ============================================================
const int           AMBANG_ASAP          = 2000;     // ADC MQ-2 (0 - 4095)
const float         AMBANG_SUHU_WASPADA  = 40.0f;    // °C -> PANAS (Waspada 2)
const float         AMBANG_SUHU_API      = 50.0f;    // °C -> API (Bahaya)

const unsigned long INTERVAL_SENSOR_MS   = 1000UL;   // Baca sensor & publish tiap 1 detik
const unsigned long INTERVAL_MQTT_RETRY  = 5000UL;   // Coba reconnect MQTT tiap 5 detik
const unsigned long DURASI_SENYAP_MAX_MS = 300000UL; // Maksimal 5 menit alarm senyap
const unsigned long DURASI_POMPA_MAX_MS  = 120000UL; // Maksimal 2 menit pompa otomatis mati

// ============================================================
// TIPE & VARIABEL STATE
// ============================================================
enum StatusSistem {
  AMAN = 0,
  PANAS = 1,
  ASAP = 2,
  API = 3
};

DHT          dht(PIN_DHT, DHTTYPE);
Servo        servoVentilasi;
WiFiClient   net;
PubSubClient mqtt(net);

// State sensor
int   nilaiAsap      = 0;
float suhuTerakhir   = 25.0f;
float lembapTerakhir = 50.0f;
bool  dhtOk          = true;

// State sistem & aktuator
StatusSistem  statusSekarang   = AMAN;
int           sudutServo       = 0;
bool          ventilasiManual  = false;
bool          alarmSenyap      = false;
bool          pompaNyala       = false;

// Timer non-blocking
unsigned long tBacaSensor      = 0;
unsigned long tCobaMqtt        = 0;
unsigned long tKedipAlarm      = 0;
unsigned long tMulaiSenyap     = 0;
unsigned long tMulaiPompa      = 0;
bool          stateKedip       = false;

// ============================================================
// HELPER STATUS
// ============================================================
const char* namaStatusSingkat(StatusSistem s) {
  switch (s) {
    case AMAN:  return "AMAN";
    case PANAS: return "PANAS";
    case ASAP:  return "ASAP";
    case API:   return "API";
    default:    return "AMAN";
  }
}

int tingkatKeparahan(StatusSistem s) {
  switch (s) {
    case AMAN:  return 0;
    case PANAS: return 1;
    case ASAP:  return 1;
    case API:   return 2;
    default:    return 0;
  }
}

int sudutOtomatisUntukStatus(StatusSistem s) {
  switch (s) {
    case AMAN:  return 0;
    case PANAS: return 90;
    case ASAP:  return 90;
    case API:   return 180;
    default:    return 0;
  }
}

void aturServo(int sudut) {
  sudut = constrain(sudut, 0, 180);
  if (sudut != sudutServo) {
    sudutServo = sudut;
    servoVentilasi.write(sudutServo);
  }
}

void aturPompa(bool nyala) {
  if (!FITUR_POMPA) {
    pompaNyala = false;
    return;
  }
  pompaNyala = nyala;
  digitalWrite(PIN_RELAY_POMPA, pompaNyala ? HIGH : LOW);
  if (pompaNyala) {
    tMulaiPompa = millis();
  }
}

// ============================================================
// MQTT PUBLISH HELPERS
// ============================================================
void publishInfo() {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["ambang_asap"]         = AMBANG_ASAP;
  doc["ambang_suhu_waspada"] = AMBANG_SUHU_WASPADA;
  doc["ambang_suhu_api"]     = AMBANG_SUHU_API;
  doc["fitur"]["pompa"]      = FITUR_POMPA;
  doc["fitur"]["panas"]      = AKTIFKAN_STATUS_PANAS;
  doc["firmware"]            = FIRMWARE_VERSION;

  char buf[256];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(PREFIX "/info", (const uint8_t*)buf, n, true);
}

void publishStatus(StatusSistem sebelumnya) {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["status"]     = namaStatusSingkat(statusSekarang);
  doc["sebelumnya"] = namaStatusSingkat(sebelumnya);
  doc["asap"]       = nilaiAsap;
  doc["suhu"]       = round(suhuTerakhir * 10.0f) / 10.0f;

  char buf[192];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(PREFIX "/status", (const uint8_t*)buf, n, true);
}

void publishTelemetri() {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["v"]              = 1;
  doc["asap"]           = nilaiAsap;
  doc["suhu"]           = round(suhuTerakhir * 10.0f) / 10.0f;
  doc["lembap"]         = round(lembapTerakhir * 10.0f) / 10.0f;
  doc["dht_ok"]         = dhtOk;
  doc["status"]         = namaStatusSingkat(statusSekarang);
  doc["ventilasi"]      = sudutServo;
  doc["mode_ventilasi"] = ventilasiManual ? "manual" : "otomatis";
  doc["alarm"]          = alarmSenyap ? "senyap" : (statusSekarang == AMAN ? "siaga" : "aktif");
  doc["pompa"]          = pompaNyala;
  doc["uptime"]         = millis();

  char buf[384];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(PREFIX "/telemetri", (const uint8_t*)buf, n, false);
}

void publishAck(const char* id, bool ok, const char* pesan) {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["id"]    = id;
  doc["ok"]    = ok;
  doc["pesan"] = pesan;

  char buf[256];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(PREFIX "/ack", (const uint8_t*)buf, n, false);
}

// ============================================================
// PENANGANAN PERINTAH DARURAT (ATURAN KESELAMATAN DI ESP32)
// ============================================================
void onPerintah(char* topic, byte* payload, unsigned int length) {
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, payload, length);
  if (err) {
    Serial.print("[MQTT] Perintah JSON tidak valid: ");
    Serial.println(err.c_str());
    return;
  }

  const char* id    = doc["id"]    | "";
  const char* aksi  = doc["aksi"]  | "";
  const char* nilai = doc["nilai"] | "";

  Serial.printf("[PERINTAH] id=%s aksi=%s nilai=%s\n", id, aksi, nilai);

  bool ok = false;
  const char* pesan = "Perintah tidak dikenali";

  // --- 1. KONTROL VENTILASI / SERVO ---
  if (strcmp(aksi, "ventilasi") == 0) {
    if (strcmp(nilai, "buka") == 0) {
      ventilasiManual = true;
      // Jangan pernah menurunkan sudut servo dari 180° saat BAHAYA (API)
      int target = (statusSekarang == API) ? 180 : 90;
      aturServo(target);
      ok = true;
      pesan = (statusSekarang == API)
                ? "Ventilasi tetap terbuka penuh (180°) karena BAHAYA"
                : "Ventilasi dibuka manual (90°)";
    } else if (strcmp(nilai, "otomatis") == 0) {
      if (statusSekarang == API) {
        // Aturan keselamatan: saat BAHAYA ventilasi tidak boleh ditutup / dikurangi
        aturServo(180);
        ok = false;
        pesan = "Ventilasi tidak bisa ditutup saat BAHAYA";
      } else {
        ventilasiManual = false;
        aturServo(sudutOtomatisUntukStatus(statusSekarang));
        ok = true;
        pesan = (statusSekarang == AMAN)
                  ? "Ventilasi kembali ke mode otomatis (0°)"
                  : "Ventilasi kembali ke mode otomatis (tetap terbuka 90°)";
      }
    } else if (strcmp(nilai, "tutup") == 0) {
      if (statusSekarang != AMAN) {
        ok = false;
        pesan = (statusSekarang == API)
                  ? "Ventilasi tidak bisa ditutup saat BAHAYA"
                  : "Ventilasi tidak bisa ditutup saat WASPADA";
      } else {
        ventilasiManual = false;
        aturServo(0);
        ok = true;
        pesan = "Ventilasi ditutup (0°)";
      }
    } else {
      pesan = "Nilai perintah ventilasi tidak valid";
    }
  }
  // --- 2. KONTROL ALARM / BUZZER ---
  else if (strcmp(aksi, "alarm") == 0) {
    if (strcmp(nilai, "senyap") == 0) {
      if (statusSekarang == AMAN) {
        ok = false;
        pesan = "Alarm sedang siaga (tidak berbunyi)";
      } else {
        alarmSenyap = true;
        tMulaiSenyap = millis();
        noTone(PIN_BUZZER);
        ok = true;
        pesan = "Alarm disenyapkan maksimal 5 menit (LED merah tetap berkedip)";
      }
    } else if (strcmp(nilai, "aktifkan") == 0) {
      alarmSenyap = false;
      ok = true;
      pesan = "Alarm diaktifkan kembali";
    } else {
      pesan = "Nilai perintah alarm tidak valid";
    }
  }
  // --- 3. KONTROL POMPA AIR / RELAY ---
  else if (strcmp(aksi, "pompa") == 0) {
    if (!FITUR_POMPA) {
      ok = false;
      pesan = "Fitur pompa tidak tersedia pada perangkat ini";
    } else if (strcmp(nilai, "nyala") == 0) {
      aturPompa(true);
      ok = true;
      pesan = "Pompa air dinyalakan (mati otomatis setelah 2 menit)";
    } else if (strcmp(nilai, "mati") == 0) {
      aturPompa(false);
      ok = true;
      pesan = "Pompa air dimatikan";
    } else {
      pesan = "Nilai perintah pompa tidak valid";
    }
  }

  publishAck(id, ok, pesan);
  // Kirim telemetri segera agar dashboard merefleksikan state asli aktuator
  publishTelemetri();
}

// ============================================================
// KONEKSI MQTT NON-BLOCKING
// ============================================================
void jagaKoneksi() {
  if (WiFi.status() != WL_CONNECTED) return;
  if (mqtt.connected()) {
    mqtt.loop();
    return;
  }
  if (millis() - tCobaMqtt < INTERVAL_MQTT_RETRY) return;
  tCobaMqtt = millis();

  String clientId = "ignite-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  Serial.print("[MQTT] Menyambungkan ke ");
  Serial.print(MQTT_HOST);
  Serial.print(" sebagai ");
  Serial.println(clientId);

  // Last Will: broker mem-publish "0" (retained) saat ESP32 hilang
  if (mqtt.connect(clientId.c_str(), PREFIX "/online", 1, true, "0")) {
    Serial.println("[MQTT] Terhubung!");
    mqtt.publish(PREFIX "/online", "1", true);
    mqtt.subscribe(PREFIX "/perintah", 1);
    publishInfo();
    publishStatus(statusSekarang);
    publishTelemetri();
  } else {
    Serial.print("[MQTT] Gagal, rc=");
    Serial.println(mqtt.state());
  }
}

// ============================================================
// TRANSISI STATUS & AKTUATOR
// ============================================================
void terapkanStatusBaru(StatusSistem statusBaru) {
  StatusSistem sebelumnya = statusSekarang;
  statusSekarang = statusBaru;

  // Mode ventilasi manual otomatis berakhir saat status berubah
  ventilasiManual = false;
  aturServo(sudutOtomatisUntukStatus(statusSekarang));

  // Batalkan mode senyap bila status naik level atau kembali AMAN
  if (statusSekarang == AMAN || tingkatKeparahan(statusSekarang) > tingkatKeparahan(sebelumnya)) {
    alarmSenyap = false;
  }

  if (statusSekarang == AMAN) {
    digitalWrite(PIN_LED_HIJAU, HIGH);
    digitalWrite(PIN_LED_MERAH, LOW);
    noTone(PIN_BUZZER);
    stateKedip = false;
  } else {
    digitalWrite(PIN_LED_HIJAU, LOW);
  }

  Serial.printf("[STATUS] %s -> %s (asap=%d, suhu=%.1fC, servo=%d)\n",
                namaStatusSingkat(sebelumnya),
                namaStatusSingkat(statusSekarang),
                nilaiAsap, suhuTerakhir, sudutServo);

  publishStatus(sebelumnya);
}

void bacaSensor() {
  nilaiAsap = constrain(analogRead(PIN_MQ2), 0, 4095);

  float t = dht.readTemperature();
  float h = dht.readHumidity();

  if (isnan(t) || isnan(h)) {
    dhtOk = false;
  } else {
    dhtOk = true;
    suhuTerakhir   = t;
    lembapTerakhir = h;
  }

  StatusSistem statusBaru = AMAN;
  if (dhtOk && suhuTerakhir >= AMBANG_SUHU_API) {
    statusBaru = API;
  } else if (nilaiAsap >= AMBANG_ASAP) {
    statusBaru = ASAP;
  } else if (AKTIFKAN_STATUS_PANAS && dhtOk && suhuTerakhir >= AMBANG_SUHU_WASPADA) {
    statusBaru = PANAS;
  } else {
    statusBaru = AMAN;
  }

  if (statusBaru != statusSekarang) {
    terapkanStatusBaru(statusBaru);
  }

  publishTelemetri();
}

void jalankanAlarm() {
  if (statusSekarang == AMAN) {
    digitalWrite(PIN_LED_HIJAU, HIGH);
    digitalWrite(PIN_LED_MERAH, LOW);
    noTone(PIN_BUZZER);
    return;
  }

  // Kedipan cepat saat API (200 ms), sedang saat ASAP/PANAS (500 ms)
  unsigned long interval = (statusSekarang == API) ? 200UL : 500UL;
  if (millis() - tKedipAlarm >= interval) {
    tKedipAlarm = millis();
    stateKedip = !stateKedip;
    digitalWrite(PIN_LED_MERAH, stateKedip ? HIGH : LOW);

    if (alarmSenyap) {
      noTone(PIN_BUZZER);
    } else if (stateKedip) {
      int freq = (statusSekarang == API) ? 2400 : 1600;
      tone(PIN_BUZZER, freq);
    } else {
      noTone(PIN_BUZZER);
    }
  }
}

void cekBatasWaktuKeselamatan() {
  // Alarm senyap maksimal 5 menit
  if (alarmSenyap && (millis() - tMulaiSenyap >= DURASI_SENYAP_MAX_MS)) {
    alarmSenyap = false;
    Serial.println("[SAFETY] Batas waktu alarm senyap (5 menit) habis, alarm diaktifkan kembali.");
    publishTelemetri();
  }

  // Pompa air mati otomatis setelah 2 menit
  if (FITUR_POMPA && pompaNyala && (millis() - tMulaiPompa >= DURASI_POMPA_MAX_MS)) {
    aturPompa(false);
    Serial.println("[SAFETY] Batas waktu pompa air (2 menit) habis, pompa dimatikan otomatis.");
    publishTelemetri();
  }
}

// ============================================================
// SETUP & LOOP
// ============================================================
void setup() {
  Serial.begin(115200);
  Serial.println("\n=== IGNITE Smart Safety System v" FIRMWARE_VERSION " ===");

  pinMode(PIN_MQ2, INPUT);
  pinMode(PIN_LED_MERAH, OUTPUT);
  pinMode(PIN_LED_HIJAU, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  if (FITUR_POMPA) {
    pinMode(PIN_RELAY_POMPA, OUTPUT);
    digitalWrite(PIN_RELAY_POMPA, LOW);
  }

  digitalWrite(PIN_LED_HIJAU, HIGH);
  digitalWrite(PIN_LED_MERAH, LOW);

  dht.begin();
  servoVentilasi.attach(PIN_SERVO);
  servoVentilasi.write(0);
  sudutServo = 0;

  // Wi-Fi non-blocking (alat langsung aktif tanpa menunggu Wi-Fi)
  WiFi.mode(WIFI_STA);
  if (WIFI_CHANNEL > 0) {
    WiFi.begin(WIFI_SSID, WIFI_PASS, WIFI_CHANNEL);
  } else {
    WiFi.begin(WIFI_SSID, WIFI_PASS);
  }

  // Konfigurasi MQTT
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(onPerintah);
  mqtt.setBufferSize(512);
  mqtt.setSocketTimeout(2);
  mqtt.setKeepAlive(15);
}

void loop() {
  jagaKoneksi();
  cekBatasWaktuKeselamatan();

  if (millis() - tBacaSensor >= INTERVAL_SENSOR_MS) {
    tBacaSensor = millis();
    bacaSensor();
  }

  jalankanAlarm();
}
