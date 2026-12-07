/*
 * ============================================================
 *  IGNITE — ALAT DETEKSI API DAN ASAP - ESP32 (Fisik / Wokwi)
 * ============================================================
 *  Sensor   : MQ-2  (asap / gas)
 *             DHT22 (suhu & kelembapan)
 *  Aktuator : Buzzer, Servo (ventilasi), Pompa/Relay, LED hijau
 *
 *  Logika kondisi:
 *   - AMAN        : tidak ada asap (< 2000), suhu normal (< 50°C)
 *                   -> LED hijau menyala, pompa mati, buzzer mati,
 *                      servo 0 derajat (SERVO_TUTUP)
 *   - ASAP_SAJA   : asap terdeteksi (>= 2000), suhu normal (< 50°C)
 *                   -> servo 90 derajat (SERVO_BUKA), LED hijau mati,
 *                      pompa mati, buzzer mati
 *   - SUHU_SAJA   : suhu tinggi (>= 50°C), tidak ada asap (< 2000)
 *                   -> servo 90 derajat (SERVO_BUKA), LED hijau mati,
 *                      pompa mati, buzzer mati
 *   - BAHAYA      : asap terdeteksi (>= 2000) DAN suhu tinggi (>= 50°C)
 *                   -> servo 90 derajat (SERVO_BUKA), pompa AKTIF,
 *                      LED hijau mati, buzzer berbunyi sirene dua nada
 *
 *  Catatan:
 *   - Buzzer dibunyikan dengan membalik pin secara manual
 *     (bukan tone()/noTone()), karena tone() di ESP32 memakai
 *     channel PWM yang sama dengan servo sehingga servo bisa macet.
 *   - Alat tetap bekerja penuh secara otonom walau Wi-Fi / Broker /
 *     Dashboard sedang mati.
 * ============================================================
 */

#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <ESP32Servo.h>

// ---------------- Konfigurasi Wi-Fi & MQTT ----------------
const char* WIFI_SSID     = "Wokwi-GUEST";
const char* WIFI_PASS     = "";
const int   WIFI_CHANNEL  = 6;                  // 6 untuk Wokwi; ubah ke 0 untuk Wi-Fi fisik

const char* MQTT_HOST     = "broker.hivemq.com";
const int   MQTT_PORT     = 1883;

// HARUS sama dengan MQTT_PREFIX di server/.env + "/esp32-01"
#define PREFIX              "ignite/x9m4kp/esp32-01"
#define FIRMWARE_VERSION    "1.2.0"

// ---------------- Pin ----------------
const int PIN_MQ2       = 34;  // AOUT MQ-2 (ADC1, input only)
const int PIN_DHT       = 15;  // Data DHT22
const int PIN_BUZZER    = 4;
const int PIN_SERVO     = 18;
const int PIN_POMPA     = 19;
const int PIN_LED_HIJAU = 5;

// ---------------- Ambang batas ----------------
// Lihat nilai "Asap" di Serial Monitor saat slider MQ-2 dinaikkan,
// lalu sesuaikan angka ini bila asap tidak pernah terdeteksi.
const int   AMBANG_ASAP     = 2000;  // nilai ADC 0-4095
const float AMBANG_SUHU_API = 50.0;  // derajat Celsius

// ---------------- Sudut servo ----------------
const int SERVO_TUTUP = 0;
const int SERVO_BUKA  = 90;

// ---------------- Waktu ----------------
const unsigned long INTERVAL_BACA        = 1000UL;    // ms, jeda baca sensor
const unsigned long INTERVAL_SIRENE      = 300UL;     // ms, pergantian nada buzzer
const unsigned long INTERVAL_MQTT_RETRY  = 5000UL;    // ms, jeda coba ulang MQTT
const unsigned long DURASI_SENYAP_MAX_MS = 300000UL;  // 5 menit maks. alarm senyap
const unsigned long DURASI_POMPA_MAX_MS  = 120000UL;  // 2 menit maks. pompa manual

DHT          dht(PIN_DHT, DHT22);
Servo        ventilasi;
WiFiClient   net;
PubSubClient mqtt(net);

enum Status { AMAN, ASAP_SAJA, SUHU_SAJA, BAHAYA };
Status status     = AMAN;
Status statusLama = AMAN;

float suhu       = 0;
float kelembapan = 0;
int   nilaiAsap  = 0;
int   sudutServo = SERVO_TUTUP;
bool  dhtOk      = true;

// State kontrol darurat dari dashboard
bool ventilasiManual = false;
bool alarmSenyap     = false;
bool pompaNyala      = false;
bool pompaManual     = false;

unsigned long tBacaSensor  = 0;
unsigned long tSirene      = 0;
unsigned long tCobaMqtt    = 0;
unsigned long tMulaiSenyap = 0;
unsigned long tMulaiPompa  = 0;
bool          nadaTinggi   = false;

// Buzzer manual (tanpa tone)
unsigned int  frekuensiBuzzer = 0;   // 0 = diam
unsigned long tBalikBuzzer    = 0;   // micros terakhir pin dibalik
bool          levelBuzzer     = false;

const char* namaStatus(Status s) {
  switch (s) {
    case ASAP_SAJA: return "ASAP TERDETEKSI";
    case SUHU_SAJA: return "SUHU TINGGI";
    case BAHAYA:    return "BAHAYA: ASAP + SUHU TINGGI";
    default:        return "AMAN";
  }
}

const char* namaStatusSingkat(Status s) {
  switch (s) {
    case ASAP_SAJA: return "ASAP_SAJA";
    case SUHU_SAJA: return "SUHU_SAJA";
    case BAHAYA:    return "BAHAYA";
    default:        return "AMAN";
  }
}

int tingkatKeparahan(Status s) {
  switch (s) {
    case BAHAYA:    return 2;
    case ASAP_SAJA: return 1;
    case SUHU_SAJA: return 1;
    default:        return 0;
  }
}

// ---------------- Buzzer ----------------
void bunyikanBuzzer(unsigned int frekuensi) {
  frekuensiBuzzer = frekuensi;
}

void matikanBuzzer() {
  frekuensiBuzzer = 0;
  levelBuzzer = false;
  digitalWrite(PIN_BUZZER, LOW);
}

// Dipanggil terus di loop(): membalik pin buzzer sesuai frekuensi
void layaniBuzzer() {
  if (frekuensiBuzzer == 0) return;

  unsigned long setengahPeriode = 500000UL / frekuensiBuzzer;  // mikrodetik
  if (micros() - tBalikBuzzer >= setengahPeriode) {
    tBalikBuzzer = micros();
    levelBuzzer = !levelBuzzer;
    digitalWrite(PIN_BUZZER, levelBuzzer ? HIGH : LOW);
  }
}

// ---------------- Pompa ----------------
void aturPompa(bool nyala, bool manual) {
  pompaNyala = nyala;
  pompaManual = manual;
  digitalWrite(PIN_POMPA, pompaNyala ? HIGH : LOW);
  if (pompaNyala && manual) {
    tMulaiPompa = millis();
  }
}

// ---------------- Servo ----------------
// Dipanggil setiap pembacaan sensor agar posisi servo selalu sesuai status / mode manual
void aturServo() {
  int target;
  if (status == ASAP_SAJA || status == BAHAYA || status == SUHU_SAJA) {
    target = SERVO_BUKA;
  } else {
    target = ventilasiManual ? SERVO_BUKA : SERVO_TUTUP;
  }
  sudutServo = target;
  ventilasi.write(sudutServo);
}

// ---------------- MQTT Publish ----------------
void publishInfo() {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["ambang_asap"]     = AMBANG_ASAP;
  doc["ambang_suhu_api"] = AMBANG_SUHU_API;
  doc["servo_tutup"]     = SERVO_TUTUP;
  doc["servo_buka"]      = SERVO_BUKA;
  doc["interval_baca"]   = INTERVAL_BACA;
  doc["interval_sirene"] = INTERVAL_SIRENE;
  doc["fitur"]["pompa"]  = true;
  doc["firmware"]        = FIRMWARE_VERSION;

  char buf[320];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(PREFIX "/info", (const uint8_t*)buf, n, true);
}

void publishStatus(Status sebelumnya) {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["status"]     = namaStatusSingkat(status);
  doc["sebelumnya"] = namaStatusSingkat(sebelumnya);
  doc["namaStatus"] = namaStatus(status);
  doc["nilaiAsap"]  = nilaiAsap;
  doc["suhu"]       = round(suhu * 10.0f) / 10.0f;

  char buf[256];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(PREFIX "/status", (const uint8_t*)buf, n, true);
}

void publishTelemetri() {
  if (!mqtt.connected()) return;
  JsonDocument doc;
  doc["v"]              = 2;
  doc["nilaiAsap"]      = nilaiAsap;
  doc["suhu"]           = round(suhu * 10.0f) / 10.0f;
  doc["kelembapan"]     = round(kelembapan * 10.0f) / 10.0f;
  doc["dht_ok"]         = dhtOk;
  doc["status"]         = namaStatusSingkat(status);
  doc["sudutServo"]     = sudutServo;
  doc["mode_ventilasi"] = ventilasiManual ? "manual" : "otomatis";
  doc["alarm"]          = (status != BAHAYA) ? "siaga" : (alarmSenyap ? "senyap" : "aktif");
  doc["pompa"]          = pompaNyala;
  doc["mode_pompa"]     = pompaManual ? "manual" : "otomatis";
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

// ---------------- Perintah Darurat (MQTT Callback) ----------------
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

  if (strcmp(aksi, "ventilasi") == 0) {
    if (strcmp(nilai, "buka") == 0) {
      ventilasiManual = true;
      aturServo();
      ok = true;
      pesan = (status == BAHAYA)
                ? "Ventilasi tetap terbuka (90°) karena BAHAYA"
                : "Ventilasi dibuka manual (90°)";
    } else if (strcmp(nilai, "otomatis") == 0) {
      if (status == BAHAYA) {
        aturServo();
        ok = false;
        pesan = "Ventilasi tidak bisa ditutup saat BAHAYA";
      } else {
        ventilasiManual = false;
        aturServo();
        ok = true;
        pesan = (status == AMAN)
                  ? "Ventilasi kembali ke mode otomatis (0°)"
                  : "Ventilasi kembali ke mode otomatis (tetap terbuka 90°)";
      }
    } else if (strcmp(nilai, "tutup") == 0) {
      if (status != AMAN) {
        ok = false;
        pesan = (status == BAHAYA)
                  ? "Ventilasi tidak bisa ditutup saat BAHAYA"
                  : "Ventilasi tidak bisa ditutup saat kondisi WASPADA";
      } else {
        ventilasiManual = false;
        aturServo();
        ok = true;
        pesan = "Ventilasi ditutup (0°)";
      }
    } else {
      pesan = "Nilai perintah ventilasi tidak valid";
    }
  } else if (strcmp(aksi, "alarm") == 0) {
    if (strcmp(nilai, "senyap") == 0) {
      if (status != BAHAYA) {
        ok = false;
        pesan = "Alarm sedang siaga (buzzer hanya berbunyi saat BAHAYA)";
      } else {
        alarmSenyap = true;
        tMulaiSenyap = millis();
        matikanBuzzer();
        ok = true;
        pesan = "Alarm disenyapkan maksimal 5 menit (pompa & ventilasi tetap aktif)";
      }
    } else if (strcmp(nilai, "aktifkan") == 0) {
      alarmSenyap = false;
      ok = true;
      pesan = "Alarm diaktifkan kembali";
    } else {
      pesan = "Nilai perintah alarm tidak valid";
    }
  } else if (strcmp(aksi, "pompa") == 0) {
    if (strcmp(nilai, "nyala") == 0) {
      aturPompa(true, true);
      ok = true;
      pesan = (status == BAHAYA)
                ? "Pompa air dinyalakan (tetap aktif selama BAHAYA)"
                : "Pompa air dinyalakan manual (mati otomatis setelah 2 menit)";
    } else if (strcmp(nilai, "mati") == 0) {
      aturPompa(false, status == BAHAYA);
      ok = true;
      pesan = "Pompa air dimatikan";
    } else {
      pesan = "Nilai perintah pompa tidak valid";
    }
  }

  publishAck(id, ok, pesan);
  publishTelemetri();
}

// ---------------- Koneksi MQTT Non-Blocking ----------------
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

  if (mqtt.connect(clientId.c_str(), PREFIX "/online", 1, true, "0")) {
    Serial.println("[MQTT] Terhubung!");
    mqtt.publish(PREFIX "/online", "1", true);
    mqtt.subscribe(PREFIX "/perintah", 1);
    publishInfo();
    publishStatus(statusLama);
    publishTelemetri();
  } else {
    Serial.print("[MQTT] Gagal, rc=");
    Serial.println(mqtt.state());
  }
}

// ---------------- Sensor ----------------
// Membaca semua sensor lalu menentukan status
void bacaSensor() {
  nilaiAsap = constrain(analogRead(PIN_MQ2), 0, 4095);

  float t = dht.readTemperature();
  float h = dht.readHumidity();
  if (!isnan(t) && !isnan(h)) {
    suhu = t;
    kelembapan = h;
    dhtOk = true;
  } else {
    dhtOk = false;
    Serial.println("Gagal membaca DHT22!");
  }

  bool adaAsap    = nilaiAsap >= AMBANG_ASAP;
  bool suhuTinggi = suhu >= AMBANG_SUHU_API;

  if (adaAsap && suhuTinggi) {
    status = BAHAYA;
  } else if (adaAsap) {
    status = ASAP_SAJA;
  } else if (suhuTinggi) {
    status = SUHU_SAJA;
  } else {
    status = AMAN;
  }
}

// ---------------- Lampu, pompa & buzzer ----------------
// Dipanggil sekali setiap kali status berubah
void terapkanStatusBaru(Status sebelumnya) {
  // Matikan buzzer terlebih dahulu
  matikanBuzzer();

  // Mode manual ventilasi & pompa otomatis kembali ke otomatis saat status berubah
  ventilasiManual = false;
  pompaManual = false;

  // Reset mode senyap saat naik level ke BAHAYA atau keluar dari BAHAYA
  if (status != BAHAYA || tingkatKeparahan(status) > tingkatKeparahan(sebelumnya)) {
    alarmSenyap = false;
  }

  digitalWrite(PIN_LED_HIJAU, LOW);
  nadaTinggi = false;
  tSirene = 0;

  switch (status) {
    case AMAN:
      digitalWrite(PIN_LED_HIJAU, HIGH);
      aturPompa(false, false);
      break;

    case ASAP_SAJA:
      // Ventilasi dibuka (90°), pompa tetap mati
      aturPompa(false, false);
      break;

    case SUHU_SAJA:
      // Ventilasi dibuka (90°), pompa tetap mati
      aturPompa(false, false);
      break;

    case BAHAYA:
      // Asap dan suhu tinggi: aktifkan pompa otomatis
      aturPompa(true, false);
      break;
  }

  aturServo();

  Serial.printf(">>> Status berubah: %s | Pompa: %s\n",
                namaStatus(status),
                pompaNyala ? "AKTIF" : "MATI");

  publishStatus(sebelumnya);
}

// Sirene dua nada tanpa delay(), hanya saat BAHAYA (dan tidak disenyapkan)
void jalankanAlarm() {
  if (status != BAHAYA || alarmSenyap) {
    if (frekuensiBuzzer != 0) matikanBuzzer();
    return;
  }
  if (millis() - tSirene < INTERVAL_SIRENE) return;

  tSirene = millis();
  nadaTinggi = !nadaTinggi;
  bunyikanBuzzer(nadaTinggi ? 2500 : 1800);
}

void cekBatasWaktuKeselamatan() {
  // Alarm senyap maksimal 5 menit
  if (alarmSenyap && (millis() - tMulaiSenyap >= DURASI_SENYAP_MAX_MS)) {
    alarmSenyap = false;
    Serial.println("[SAFETY] Batas waktu alarm senyap (5 menit) habis, alarm aktif kembali.");
    publishTelemetri();
  }

  // Pompa manual mati otomatis setelah 2 menit (kecuali sedang BAHAYA)
  if (pompaNyala && pompaManual && status != BAHAYA &&
      (millis() - tMulaiPompa >= DURASI_POMPA_MAX_MS)) {
    aturPompa(false, false);
    Serial.println("[SAFETY] Batas waktu pompa manual (2 menit) habis, pompa dimatikan.");
    publishTelemetri();
  }
}

void setup() {
  Serial.begin(115200);
  Serial.println("=== IGNITE: Alat Deteksi Api dan Asap v" FIRMWARE_VERSION " ===");

  pinMode(PIN_POMPA, OUTPUT);
  pinMode(PIN_LED_HIJAU, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  matikanBuzzer();
  analogReadResolution(12);

  dht.begin();

  // Siapkan timer PWM khusus untuk servo
  ESP32PWM::allocateTimer(0);
  ESP32PWM::allocateTimer(1);
  ESP32PWM::allocateTimer(2);
  ESP32PWM::allocateTimer(3);
  ventilasi.setPeriodHertz(50);
  ventilasi.attach(PIN_SERVO, 500, 2400);

  status = AMAN;
  statusLama = AMAN;
  terapkanStatusBaru(AMAN);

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

  if (millis() - tBacaSensor >= INTERVAL_BACA) {
    tBacaSensor = millis();
    bacaSensor();

    if (status != statusLama) {
      terapkanStatusBaru(statusLama);
      statusLama = status;
    } else {
      aturServo();
    }

    Serial.printf("Asap: %4d (ambang %d) | Suhu: %5.1f C | Kelembapan: %5.1f %% | Status: %s | Servo: %d deg | Pompa: %s\n",
                  nilaiAsap, AMBANG_ASAP, suhu, kelembapan,
                  namaStatus(status), sudutServo, pompaNyala ? "AKTIF" : "MATI");

    publishTelemetri();
  }

  jalankanAlarm();
  layaniBuzzer();
}
