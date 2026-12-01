# Blueprint Dashboard IGNITE — Smart Safety System

Dashboard pemantauan dan kontrol untuk **Alat Deteksi Api dan Asap Berbasis ESP32** (MQ-2 + DHT22 → LED, buzzer, servo ventilasi).
Mengacu pada dokumen teknis alat dan desain Figma **"ignite prototype"** (frame *Desktop Layout Aman*, *Waspada 1*, *Waspada 2*, *Bahaya*, serta frame trigger *Ventilasi*, *Pompa*, dan *Alarm senyap*).

> Target: berjalan **lokal di laptop** (tanpa deploy), memakai teknologi yang **matang, stabil, dan mudah**, serta tetap bisa dipakai saat ESP32 disimulasikan di **Wokwi versi web gratis**.

---

## Daftar Isi

1. [Ringkasan Keputusan](#1-ringkasan-keputusan)
2. [Arsitektur Sistem](#2-arsitektur-sistem)
3. [Tech Stack](#3-tech-stack)
4. [Kontrak Data MQTT](#4-kontrak-data-mqtt)
5. [Perubahan Firmware ESP32](#5-perubahan-firmware-esp32)
6. [Backend (Node.js)](#6-backend-nodejs)
7. [Database (SQLite)](#7-database-sqlite)
8. [Desain UI Berdasarkan Figma](#8-desain-ui-berdasarkan-figma)
9. [Pemetaan Status Alat ke Tema UI](#9-pemetaan-status-alat-ke-tema-ui)
10. [Kontrol Darurat dan Aturan Keselamatan](#10-kontrol-darurat-dan-aturan-keselamatan)
11. [Struktur Folder Proyek](#11-struktur-folder-proyek)
12. [Cara Menjalankan (Lokal)](#12-cara-menjalankan-lokal)
13. [Skenario Pengujian](#13-skenario-pengujian)
14. [Tahapan Pengerjaan](#14-tahapan-pengerjaan)
15. [Catatan Ketidaksesuaian Figma vs Alat](#15-catatan-ketidaksesuaian-figma-vs-alat)
16. [Alternatif yang Tidak Dipilih](#16-alternatif-yang-tidak-dipilih)

---

## 1. Ringkasan Keputusan

| Aspek | Keputusan | Alasan |
| --- | --- | --- |
| Protokol alat → dashboard | **MQTT** | Standar IoT, ringan, ada *Last Will* untuk deteksi perangkat mati, dua arah (data + perintah) |
| Broker | **Broker publik** (`broker.hivemq.com`) saat simulasi Wokwi; **Mosquitto lokal** saat pakai ESP32 fisik | Wokwi web gratis tidak bisa menjangkau `localhost` laptop (butuh Private IoT Gateway berbayar), tetapi bisa ke broker publik |
| Backend | **Node.js 20 LTS + Express 4** | Event-driven, cocok untuk MQTT + WebSocket dalam satu proses |
| Realtime ke browser | **Socket.IO 4** | Auto-reconnect bawaan, fallback otomatis, API sederhana |
| Database | **SQLite** (`better-sqlite3`) | Satu file, tanpa server, cukup untuk 1 data/detik |
| Frontend | **HTML + CSS + JavaScript biasa** (tanpa framework) | Hanya 2 halaman, tanpa build step, mudah dicocokkan dengan Figma |
| Gauge | **SVG buatan sendiri** | Bentuk setengah lingkaran di Figma mudah dibuat dengan `stroke-dasharray`; tanpa library |
| Sumber kebenaran status | **ESP32** | Dashboard hanya menampilkan dan mengirim perintah; keputusan alarm tetap di alat |

**Prinsip utama:** alat harus tetap bekerja penuh walau Wi-Fi, broker, atau dashboard mati. Dashboard adalah pengamat dan remote, bukan otak sistem.

---

## 2. Arsitektur Sistem

```mermaid
flowchart LR
    subgraph ALAT["ESP32 (Wokwi / fisik)"]
        S1[MQ-2] --> E[ESP32<br/>logika status]
        S2[DHT22] --> E
        E --> A1[LED merah/hijau]
        E --> A2[Buzzer]
        E --> A3[Servo ventilasi]
        E --> A4[Relay pompa<br/>opsional]
    end

    E <-- "MQTT<br/>telemetri / status / perintah" --> B[(Broker MQTT<br/>HiveMQ publik<br/>atau Mosquitto lokal)]

    subgraph LAPTOP["Laptop (localhost)"]
        B <--> N[Server Node.js<br/>Express + mqtt.js]
        N <--> D[(SQLite<br/>ignite.db)]
        N <-- "Socket.IO + REST" --> W[Browser<br/>localhost:3000]
    end
```

**Alur data (monitoring):**

1. ESP32 membaca sensor setiap 1 detik (sudah ada di `bacaSensor()`), lalu mem-*publish* telemetri JSON ke broker.
2. Server Node.js men-*subscribe* topik alat, memvalidasi data, menyimpan ke SQLite, lalu meneruskannya ke browser via Socket.IO.
3. Browser memperbarui gauge, kartu status, dan log tanpa reload.

**Alur perintah (kontrol darurat):**

```mermaid
sequenceDiagram
    participant U as Browser
    participant N as Server Node.js
    participant B as Broker MQTT
    participant E as ESP32

    U->>N: POST /api/kontrol {aksi:"ventilasi", nilai:"buka"}
    N->>B: publish .../perintah {id, aksi, nilai}
    B->>E: perintah
    E->>E: cek aturan keselamatan
    E->>B: publish .../ack {id, ok, pesan}
    B->>N: ack
    N-->>U: 200 OK (atau 504 bila tidak ada ack dalam 3 detik)
    E->>B: telemetri berikutnya (state aktuator terbaru)
    B->>N: telemetri
    N-->>U: Socket.IO "telemetri" → tombol berubah sesuai state asli alat
```

Tombol di UI **tidak** langsung berubah saat diklik (tidak optimistis). Tombol masuk mode *loading*, lalu mengikuti state yang benar-benar dilaporkan ESP32. Ini mencegah tampilan bohong saat perintah gagal sampai.

---

## 3. Tech Stack

### 3.1 Perangkat lunak di laptop

| Komponen | Versi | Fungsi |
| --- | --- | --- |
| Node.js | 20 LTS | Runtime server |
| `express` | 4.x | Web server + REST API + file statis |
| `mqtt` (mqtt.js) | 5.x | Klien MQTT di server |
| `socket.io` | 4.x | Kirim data realtime ke browser |
| `better-sqlite3` | terbaru | Akses SQLite (sinkron, sederhana) |
| `dotenv` | terbaru | Membaca konfigurasi `.env` |
| MQTT Explorer | aplikasi desktop | Alat bantu debug: melihat semua topik dan payload |
| Mosquitto | 2.x (opsional) | Broker lokal untuk ESP32 fisik |

### 3.2 Library tambahan di ESP32 (Wokwi `libraries.txt`)

```
DHT sensor library
Adafruit Unified Sensor
ESP32Servo
PubSubClient
ArduinoJson
```

`WiFi.h` sudah bawaan core ESP32.

---

## 4. Kontrak Data MQTT

### 4.1 Struktur topik

```
ignite/<KODE_UNIK>/<DEVICE_ID>/<jenis>
```

- `KODE_UNIK`: string acak 6–8 karakter (misalnya `k7q2xm`). **Wajib** karena broker publik dipakai banyak orang.
- `DEVICE_ID`: `esp32-01` (disiapkan untuk banyak alat/zona, walau sekarang hanya satu).

| Topik | Arah | Retained | QoS | Isi |
| --- | --- | --- | --- | --- |
| `.../telemetri` | ESP32 → server | Tidak | 0 | Data sensor + state aktuator, tiap 1 detik |
| `.../status` | ESP32 → server | **Ya** | 1 | Status terbaru, hanya saat berubah |
| `.../online` | ESP32 → server | **Ya** | 1 | `"1"` saat terhubung, `"0"` via *Last Will* |
| `.../info` | ESP32 → server | **Ya** | 1 | Ambang dan fitur alat, dikirim saat terhubung |
| `.../perintah` | server → ESP32 | Tidak | 1 | Perintah kontrol darurat |
| `.../ack` | ESP32 → server | Tidak | 1 | Jawaban atas perintah |

### 4.2 Payload

**telemetri**

```json
{
  "v": 1,
  "asap": 2730,
  "suhu": 24.0,
  "lembap": 40.0,
  "dht_ok": true,
  "status": "ASAP",
  "ventilasi": 90,
  "mode_ventilasi": "otomatis",
  "alarm": "aktif",
  "pompa": false,
  "uptime": 123456
}
```

| Field | Tipe | Keterangan |
| --- | --- | --- |
| `v` | int | Versi skema payload |
| `asap` | int 0–4095 | Nilai ADC MQ-2 (bukan ppm) |
| `suhu`, `lembap` | float | Nilai terakhir yang valid dari DHT22 |
| `dht_ok` | bool | `false` bila pembacaan terakhir `NaN` |
| `status` | `AMAN` / `ASAP` / `PANAS` / `API` | Status firmware (lihat bagian 9) |
| `ventilasi` | 0 / 90 / 180 | Sudut servo saat ini |
| `mode_ventilasi` | `otomatis` / `manual` | |
| `alarm` | `siaga` / `aktif` / `senyap` | |
| `pompa` | bool | Selalu `false` bila relay tidak dipasang |
| `uptime` | int (ms) | `millis()` ESP32 |

> **Timestamp dibuat server** (`Date.now()` saat pesan diterima), karena ESP32 di Wokwi tidak punya jam nyata. Tidak perlu NTP.

**status** (retained): `{"status":"API","sebelumnya":"ASAP"}`

**info** (retained, saat connect):

```json
{
  "ambang_asap": 2000,
  "ambang_suhu_waspada": 40.0,
  "ambang_suhu_api": 50.0,
  "fitur": { "pompa": false },
  "firmware": "1.1.0"
}
```

Dashboard membaca ambang dari sini untuk menggambar penanda di gauge, sehingga angka ambang **tidak di-hardcode dua kali**.

**perintah**

```json
{ "id": "c-1733036700123", "aksi": "ventilasi", "nilai": "buka" }
```

| `aksi` | `nilai` yang valid |
| --- | --- |
| `ventilasi` | `buka`, `otomatis` |
| `alarm` | `senyap`, `aktifkan` |
| `pompa` | `nyala`, `mati` |

**ack**: `{ "id": "c-1733036700123", "ok": false, "pesan": "Ventilasi tidak bisa ditutup saat BAHAYA" }`

---

## 5. Perubahan Firmware ESP32

Logika inti di dokumen teknis **tetap**. Tambahan hanya: koneksi Wi-Fi + MQTT, publish data, dan penanganan perintah.

### 5.1 Ringkasan perubahan

| Bagian | Perubahan |
| --- | --- |
| `setup()` | `WiFi.begin("Wokwi-GUEST", "", 6)` **tanpa menunggu** terhubung; atur `mqtt.setServer()`, `setCallback()`, `setBufferSize(512)`, `setSocketTimeout(2)` |
| `loop()` | Tambah `jagaKoneksi()` di setiap putaran (non-blocking, coba ulang tiap 5 detik) |
| `bacaSensor()` | Setelah menentukan status, panggil `publishTelemetri()` |
| `terapkanStatusBaru()` | Panggil `publishStatus()` (retained); batalkan mode senyap bila status naik level |
| `jalankanAlarm()` | Lewati bunyi buzzer bila `alarmSenyap == true` (LED merah tetap berkedip) |
| Baru: `onPerintah()` | Callback MQTT: parse JSON, cek aturan, jalankan, kirim `ack` |
| Baru: status `PANAS` | Opsional, untuk frame *Waspada 2* (lihat bagian 9) |
| Baru: relay pompa | Opsional, GPIO 19 (lihat bagian 10) |

### 5.2 Kerangka kode koneksi (non-blocking)

```cpp
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>

const char* MQTT_HOST = "broker.hivemq.com";
const int   MQTT_PORT = 1883;
#define PREFIX "ignite/k7q2xm/esp32-01"   // ganti k7q2xm dengan kode unik

WiFiClient   net;
PubSubClient mqtt(net);
unsigned long tCobaMqtt = 0;

void jagaKoneksi() {
  if (WiFi.status() != WL_CONNECTED) return;      // Wi-Fi ESP32 reconnect otomatis
  if (mqtt.connected()) { mqtt.loop(); return; }
  if (millis() - tCobaMqtt < 5000) return;        // jangan spam percobaan
  tCobaMqtt = millis();

  String id = "ignite-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  // Last Will: broker publish "0" (retained) bila ESP32 hilang
  if (mqtt.connect(id.c_str(), PREFIX "/online", 1, true, "0")) {
    mqtt.publish(PREFIX "/online", "1", true);
    mqtt.subscribe(PREFIX "/perintah", 1);
    publishInfo();      // retained
    publishStatus();    // retained
  }
}

void publishTelemetri() {
  if (!mqtt.connected()) return;                  // alat tetap jalan tanpa broker
  JsonDocument doc;
  doc["v"] = 1;
  doc["asap"] = nilaiAsap;
  doc["suhu"] = suhuTerakhir;
  doc["lembap"] = lembapTerakhir;
  doc["dht_ok"] = dhtOk;
  doc["status"] = namaStatusSingkat(statusSekarang);
  doc["ventilasi"] = sudutServo;
  doc["mode_ventilasi"] = ventilasiManual ? "manual" : "otomatis";
  doc["alarm"] = alarmSenyap ? "senyap" : (statusSekarang == AMAN ? "siaga" : "aktif");
  doc["pompa"] = pompaNyala;
  doc["uptime"] = millis();
  char buf[320];
  size_t n = serializeJson(doc, buf);
  mqtt.publish(PREFIX "/telemetri", (const uint8_t*)buf, n, false);
}
```

> **Catatan keandalan:** `mqtt.connect()` bisa menahan program sebentar (hingga ~2 detik dengan `setSocketTimeout(2)`) saat broker tidak terjangkau, sehingga kedipan alarm bisa tersendat sesaat. Untuk simulasi ini wajar. Untuk alat fisik yang serius, pindahkan `jagaKoneksi()` ke task FreeRTOS terpisah di core 0.

---

## 6. Backend (Node.js)

### 6.1 Tanggung jawab server

1. Subscribe `ignite/<KODE_UNIK>/+/+`.
2. Validasi payload: JSON valid, `device_id` terdaftar, angka dalam rentang wajar (`asap` 0–4095, `suhu` −40–80). Payload tidak valid dibuang dan dicatat di konsol.
3. Simpan telemetri ke SQLite.
4. Membuat **kejadian** (untuk Log Kejadian) dari perubahan status, online/offline, dan aksi kontrol.
5. Meneruskan data ke browser via Socket.IO.
6. Menerima perintah dari browser, publish ke ESP32, menunggu `ack` maksimal 3 detik.
7. **Watchdog**: bila tidak ada telemetri > 5 detik, tandai perangkat `terputus` (lebih cepat daripada *Last Will* yang baru dikirim broker setelah ±1,5× keep-alive ≈ 20 detik).
8. Pembersihan data: hapus telemetri lebih dari 7 hari, sekali sehari.

### 6.2 REST API

| Method | Endpoint | Fungsi |
| --- | --- | --- |
| GET | `/api/snapshot` | Data awal saat halaman dibuka: info perangkat, telemetri terakhir, status, 4 kejadian terbaru |
| GET | `/api/kejadian?limit=50&sebelum=<ts>` | Riwayat kejadian (halaman "Lihat semua") |
| GET | `/api/telemetri?menit=60` | Data historis (opsional, untuk grafik di halaman riwayat) |
| GET | `/api/kejadian.csv` | Ekspor log ke CSV (opsional) |
| POST | `/api/kontrol` | Body `{device_id, aksi, nilai}` → 200 + ack, 409 bila ditolak alat, 504 bila tidak ada ack |

### 6.3 Event Socket.IO (server → browser)

| Event | Payload | Dipakai untuk |
| --- | --- | --- |
| `telemetri` | `{device_id, ts, ...telemetri}` | Gauge, hero, tombol kontrol, "Pembaruan terakhir" |
| `perangkat` | `{device_id, online, terakhir_dilihat}` | Indikator "Perangkat terhubung / terputus" |
| `kejadian` | `{id, ts, jenis, judul, detail, level}` | Menambah baris di Log Kejadian |
| `info` | isi topik `info` | Ambang di gauge, menampilkan/menyembunyikan tombol pompa |

### 6.4 Kerangka `src/mqtt.js`

```js
const mqtt = require('mqtt');

function mulaiMqtt({ url, prefix, db, io, perangkat }) {
  const client = mqtt.connect(url, { reconnectPeriod: 3000 });
  const menungguAck = new Map();   // id perintah -> resolve()

  client.on('connect', () => client.subscribe(`${prefix}/+/+`, { qos: 1 }));

  client.on('message', (topic, buf) => {
    const [, , deviceId, jenis] = topic.split('/');
    if (!perangkat[deviceId]) return;                 // abaikan alat tak dikenal
    const ts = Date.now();
    const teks = buf.toString();

    if (jenis === 'online') return db.setOnline(deviceId, teks === '1', ts, io);

    let data;
    try { data = JSON.parse(teks); } catch { return; }

    if (jenis === 'telemetri' && valid(data)) {
      db.simpanTelemetri(deviceId, ts, data);
      io.emit('telemetri', { device_id: deviceId, ts, ...data });
    }
    if (jenis === 'status') db.catatPerubahanStatus(deviceId, ts, data, io);
    if (jenis === 'info')   io.emit('info', { device_id: deviceId, ...data });
    if (jenis === 'ack')    menungguAck.get(data.id)?.(data);
  });

  function kirimPerintah(deviceId, aksi, nilai) {
    const id = `c-${Date.now()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { menungguAck.delete(id); resolve(null); }, 3000);
      menungguAck.set(id, (ack) => { clearTimeout(timer); menungguAck.delete(id); resolve(ack); });
      client.publish(`${prefix}/${deviceId}/perintah`, JSON.stringify({ id, aksi, nilai }), { qos: 1 });
    });
  }

  return { kirimPerintah };
}

const valid = (d) =>
  Number.isInteger(d.asap) && d.asap >= 0 && d.asap <= 4095 &&
  typeof d.suhu === 'number' && d.suhu >= -40 && d.suhu <= 80;

module.exports = { mulaiMqtt };
```

### 6.5 Konfigurasi `.env`

```ini
PORT=3000
MQTT_URL=mqtt://broker.hivemq.com:1883
MQTT_PREFIX=ignite/k7q2xm
DB_PATH=./data/ignite.db
STALE_MS=5000
RETENSI_HARI=7
```

Daftar alat dan zona di `config/perangkat.json`:

```json
{
  "esp32-01": { "zona": "Ruang Dapur", "sensor": "Sensor 1", "nomor": "01" }
}
```

---

## 7. Database (SQLite)

```sql
PRAGMA journal_mode = WAL;   -- tulis/baca bersamaan lebih aman

CREATE TABLE IF NOT EXISTS telemetri (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id  TEXT    NOT NULL,
  ts         INTEGER NOT NULL,          -- epoch ms (waktu server)
  asap       INTEGER NOT NULL,
  suhu       REAL,
  lembap     REAL,
  dht_ok     INTEGER NOT NULL,
  status     TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_telemetri_dev_ts ON telemetri(device_id, ts);

CREATE TABLE IF NOT EXISTS kejadian (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id  TEXT    NOT NULL,
  ts         INTEGER NOT NULL,
  jenis      TEXT    NOT NULL,   -- status | koneksi | kontrol | sensor
  judul      TEXT    NOT NULL,   -- "Kadar Asap Meningkat"
  detail     TEXT,               -- "Dapur · 2730"
  level      TEXT    NOT NULL    -- info | waspada | bahaya
);
CREATE INDEX IF NOT EXISTS idx_kejadian_ts ON kejadian(ts DESC);

CREATE TABLE IF NOT EXISTS perangkat (
  device_id         TEXT PRIMARY KEY,
  online            INTEGER NOT NULL DEFAULT 0,
  status            TEXT,
  terakhir_dilihat  INTEGER
);
```

**Volume data:** 1 baris/detik ≈ 86.400 baris/hari ≈ 600 ribu baris/minggu. Ringan bagi SQLite.

**Kejadian yang dibuat otomatis:**

| Pemicu | Judul | Detail | Level |
| --- | --- | --- | --- |
| Status → ASAP | Kadar Asap Meningkat | `Dapur · 2730` | waspada |
| Status → PANAS | Suhu Meningkat | `Dapur · 45 derajat` | waspada |
| Status → API | Bahaya Kebakaran Terdeteksi | `Dapur · 68 derajat` | bahaya |
| Status → AMAN | Kondisi Kembali Aman | `Dapur` | info |
| `online` = 1 | Sistem Diaktifkan | `Dapur` | info |
| `online` = 0 / watchdog | Sistem Dimatikan / Terputus | `Dapur` | waspada |
| Aksi kontrol | Ventilasi Dibuka Manual, Alarm Disenyapkan, dst. | `Dapur · dari dashboard` | info |
| `dht_ok` false > 5 detik | Sensor Suhu Gagal Dibaca | `Dapur` | waspada |

---

## 8. Desain UI Berdasarkan Figma

### 8.1 Struktur halaman (desktop)

```
┌──────────────────────────────────────────────────────────────────────┐
│ [■] IGNITE                       ● PERANGKAT TERHUBUNG │ PEMBARUAN   │  Header
│     Smart Safety System                                │ Baru saja   │
├──────────────────────────────────────────────────────────────────────┤
│ (ikon)  STATUS SISTEM SAAT INI        Area Terpantau   Status Alarm  │  Hero
│         AMAN                          1 Area >         ● Siaga       │  status
│         subjudul kondisi                                             │
├──────────────────────────────────────────────────────────────────────┤
│ (i) Pemantauan Sensor                         Diperbarui 2 detik lalu│
│     Data langsung dari area utama                                    │
│ ┌────────────────┐ ┌────────────────┐ ┌──────────────────────────┐   │
│ │ Suhu Ruangan   │ │ Kadar Asap     │ │ Status per Zona          │   │  3 kartu
│ │   ◜‾‾‾‾◝       │ │   ◜‾‾‾‾◝       │ │ 01 Ruang Dapur   [AMAN]  │   │
│ │    30°C        │ │    850         │ │    Sensor 1              │   │
│ │   Normal       │ │   Normal       │ │                          │   │
│ │ 0°C     100°C  │ │ 0       4095   │ │                          │   │
│ └────────────────┘ └────────────────┘ └──────────────────────────┘   │
├──────────────────────────────────────────────────────────────────────┤
│ (i) Kontrol Darurat — Kendalikan Perangkat Secara Manual             │
│ ┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐       │  3 tombol
│ │ Pompa Air/Relay ⏻│ │ Ventilasi/Servo ⏻│ │ Alarm/Buzzer   ⏻ │       │
│ │ Nyalakan Pompa   │ │ Buka Ventilasi   │ │ Senyapkan Alarm  │       │
│ └──────────────────┘ └──────────────────┘ └──────────────────┘       │
├──────────────────────────────────────────────────────────────────────┤
│ (i) Log Kejadian — Aktivitas terbaru sistem          Lihat semua >   │
│   Kadar Asap Meningkat   Dapur · 2730                        11.01   │  4 baris
│   Sistem Diaktifkan      Dapur                               07.32   │  terbaru
│   Sistem Dimatikan       Dapur                               23.21   │
│   Suhu Meningkat         Dapur · 45 derajat                Kemarin   │
└──────────────────────────────────────────────────────────────────────┘
```

### 8.2 Spesifikasi tiap komponen dan sumber datanya

| Komponen | Elemen | Sumber data | Aturan tampilan |
| --- | --- | --- | --- |
| **Header** | Logo + "IGNITE / Smart Safety System" | statis | — |
| | "● PERANGKAT TERHUBUNG" | event `perangkat` + watchdog | Hijau = terhubung; abu-abu "PERANGKAT TERPUTUS" bila offline / > 5 detik tanpa data |
| | "PEMBARUAN TERAKHIR" | `ts` telemetri terakhir | Dihitung ulang tiap 1 detik di browser: "Baru saja" (< 3 dtk), "12 detik lalu", "3 menit lalu" |
| **Hero status** | Ikon + label besar (AMAN / WASPADA / BAHAYA) | `status` | Lihat bagian 9; pakai `aria-live="assertive"` agar pembaca layar mengumumkan perubahan |
| | Subjudul | `status` + nilai sensor | Contoh: "Kadar asap melewati ambang, ventilasi dibuka otomatis" |
| | Area Terpantau | jumlah alat di `perangkat.json` | "1 Area" |
| | Status Alarm | `alarm` | ● Siaga / ● Aktif / ● Disenyapkan |
| **Kartu Suhu** | Gauge setengah lingkaran | `suhu` | Rentang 0–100°C, penanda tipis di ambang 40 dan 50 |
| | Label | `suhu` vs ambang | "Normal" (hijau) / "Abnormal" (merah); bila `dht_ok=false` tampilkan "Sensor error" |
| **Kartu Asap** | Gauge setengah lingkaran | `asap` | Rentang **0–4095 (nilai ADC)**, penanda di 2000; tampilkan angka + satuan kecil "ADC" |
| | Label | `asap` vs ambang | "Normal" / "Abnormal" |
| | Chip kecil kanan atas | selisih vs 60 detik lalu | Usulan isi: "▲ 120" / "▼ 40" (dari buffer di browser) |
| **Status per Zona** | Baris per alat: nomor, nama zona, sensor, badge | `perangkat.json` + `status` | Badge mengikuti status alat: AMAN hijau, WASPADA kuning, BAHAYA merah, OFFLINE abu-abu |
| **Kontrol Darurat** | 3 tombol toggle | `ventilasi`, `alarm`, `pompa` dari telemetri | Lihat bagian 10 |
| **Log Kejadian** | 4 baris terbaru | `/api/snapshot` + event `kejadian` | Jam format `HH.mm` hari ini, "Kemarin", atau `dd/MM` |
| | "Lihat semua >" | link ke `riwayat.html` | Tabel penuh, filter level, tombol ekspor CSV |

### 8.3 Gauge SVG

Gauge dibuat dari dua `path` busur setengah lingkaran: latar abu-abu dan busur nilai. Panjang busur nilai diatur dengan `stroke-dasharray`.

```html
<svg viewBox="0 0 120 70" class="gauge">
  <path class="gauge-latar" d="M10 60 A50 50 0 0 1 110 60" pathLength="100"/>
  <path class="gauge-nilai" d="M10 60 A50 50 0 0 1 110 60" pathLength="100"
        stroke-dasharray="30 100"/>
</svg>
```

```js
function setGauge(el, nilai, min, max) {
  const persen = Math.max(0, Math.min(100, ((nilai - min) / (max - min)) * 100));
  el.querySelector('.gauge-nilai').setAttribute('stroke-dasharray', `${persen} 100`);
}
```

Warna busur: hijau bila normal, merah bila abnormal (sesuai Figma, terlepas dari tema halaman). Tambahkan `transition: stroke-dasharray .4s` agar gerakannya halus.

### 8.4 Design token (perkiraan dari screenshot)

> Hex di bawah adalah perkiraan dari screenshot. **Ambil nilai pastinya lewat panel Inspect / Dev Mode di Figma**, lalu ganti di `tokens.css`.

```css
:root {
  /* dasar */
  --bg-dasar: #050505;
  --kartu: #1b1e1d;
  --kartu-garis: rgba(255, 255, 255, 0.06);
  --teks: #f4f4f5;
  --teks-redup: #9ca3af;
  --normal: #22c55e;
  --abnormal: #ef233c;
  --radius-kartu: 10px;
  --font: "Inter", system-ui, sans-serif;
}

/* tema ditentukan atribut data-tema pada <body> */
body[data-tema="aman"]    { --aksen: #22c55e; --atas: #0e3a28; --hero: #0f2a1f; }
body[data-tema="waspada"] { --aksen: #f5b400; --atas: #8a5c00; --hero: #3a2a05; }
body[data-tema="bahaya"]  { --aksen: #ff2d55; --atas: #4a0f1d; --hero: #2a0a12; }
body[data-tema="offline"] { --aksen: #6b7280; --atas: #1f2937; --hero: #18181b; }

body {
  background: linear-gradient(180deg, var(--atas) 0%, var(--bg-dasar) 55%);
  transition: background 0.6s ease;
}
```

Pergantian tema cukup satu baris JavaScript: `document.body.dataset.tema = 'bahaya'`.

### 8.5 Responsif

Figma hanya punya layout desktop. Usulan untuk layar < 900 px: kartu sensor dan tombol kontrol menjadi satu kolom, hero menumpuk (label status di atas, Area/Status Alarm di bawah).

### 8.6 Aksesibilitas dan keandalan tampilan

- Status tidak hanya dibedakan warna: selalu ada teks (AMAN/WASPADA/BAHAYA) dan ikon berbeda.
- Saat terputus, angka terakhir tetap tampil tetapi diredupkan dengan label "Data terakhir 25 detik lalu", agar pengguna tidak mengira kondisi masih aman.
- Socket.IO reconnect otomatis; saat reconnect, browser memanggil ulang `/api/snapshot` agar data tidak bolong.
- Opsional: bunyi peringatan di browser saat masuk BAHAYA. Browser memblokir audio sebelum ada interaksi, jadi sediakan tombol "Aktifkan suara notifikasi" sekali di awal.

---

## 9. Pemetaan Status Alat ke Tema UI

Firmware di dokumen teknis punya 3 status (AMAN, ASAP, API), sedangkan Figma punya 4 frame (Aman, Waspada 1, Waspada 2, Bahaya). Pemetaan yang dipakai:

| Status firmware | Kondisi | Tema UI | Frame Figma |
| --- | --- | --- | --- |
| `AMAN` | suhu < 40 dan asap < 2000 | **AMAN** (hijau) | Desktop Layout Aman |
| `ASAP` | suhu < 50 dan asap ≥ 2000 | **WASPADA** (kuning) | Desktop Layout Waspada 1 (asap abnormal) |
| `PANAS` *(baru, opsional)* | 40 ≤ suhu < 50 dan asap < 2000 | **WASPADA** (kuning) | Desktop Layout Waspada 2 (suhu abnormal) |
| `API` | suhu ≥ 50 (berapa pun asap) | **BAHAYA** (merah) | Desktop Layout Bahaya |
| — | tidak ada data > 5 detik / *Last Will* | **OFFLINE** (abu-abu) | *belum ada di Figma, perlu dibuat* |

```mermaid
stateDiagram-v2
    [*] --> AMAN
    AMAN --> ASAP: asap ≥ 2000
    AMAN --> PANAS: suhu ≥ 40
    AMAN --> API: suhu ≥ 50
    PANAS --> ASAP: asap ≥ 2000
    ASAP --> API: suhu ≥ 50
    PANAS --> API: suhu ≥ 50
    ASAP --> AMAN: normal kembali
    PANAS --> AMAN: normal kembali
    API --> AMAN: normal kembali
```

**Kenapa perlu status `PANAS`:** tanpa status ini, suhu tinggi langsung dianggap API (BAHAYA) di firmware, sehingga frame *Waspada 2* tidak akan pernah muncul. Ambang 40°C diambil dari alasan di dokumen teknis ("suhu ruangan normal jarang melewati 40°C"), jadi 40–49°C cocok sebagai **peringatan dini**.

Urutan pemeriksaan di `bacaSensor()` menjadi:

```cpp
if      (suhu >= AMBANG_SUHU_API)     statusBaru = API;
else if (asap >= AMBANG_ASAP)         statusBaru = ASAP;
else if (suhu >= AMBANG_SUHU_WASPADA) statusBaru = PANAS;
else                                  statusBaru = AMAN;
```

Respons aktuator usulan untuk `PANAS`: LED merah kedip 500 ms, buzzer bip seperti ASAP, servo 90°.

**Bila status `PANAS` tidak ingin ditambahkan**, firmware tetap 3 status, frame *Waspada 2* tidak dipakai, dan label "Abnormal" di kartu suhu memakai ambang 50°C.

---

## 10. Kontrol Darurat dan Aturan Keselamatan

Aturan dijalankan **di ESP32** (bukan hanya di UI), supaya perintah dari mana pun tetap aman.

| Tombol (Figma) | State UI | Perilaku di alat | Aturan keselamatan |
| --- | --- | --- | --- |
| **Ventilasi/Servo** — "Buka Ventilasi" | Mati → "Buka Ventilasi"; Hidup → "Kembali Otomatis" | `buka`: servo ke 90° (atau tetap 180° bila API), `mode_ventilasi = manual`. `otomatis`: kembali mengikuti status | Ventilasi **tidak bisa ditutup** saat status bukan AMAN. Mode manual otomatis berakhir saat status berubah |
| **Alarm/Buzzer** — "Senyapkan Alarm" | Hanya aktif bila alarm berbunyi; Hidup → "Aktifkan Alarm" | `senyap`: buzzer diam, LED merah tetap berkedip | Senyap **maksimal 5 menit**, dan **batal otomatis** bila status naik level (mis. WASPADA → BAHAYA) |
| **Pompa Air/Relay** — "Nyalakan Pompa" | Mati → "Nyalakan Pompa"; Hidup → "Matikan Pompa" | Relay ON/OFF | Tombol **disembunyikan / disabled** bila `info.fitur.pompa = false`. Usulan: pompa mati otomatis setelah 2 menit |

**Pompa belum ada di rangkaian.** Daftar komponen di dokumen teknis tidak punya relay atau pompa. Dua pilihan:

1. **Tambah ke rangkaian Wokwi:** modul relay (`wokwi-relay-module`) dengan IN ke **GPIO 19** (pin bebas), VCC ke rel 5V, GND ke rel GND; tambahkan LED biru sebagai indikator "pompa menyala". Update tabel komponen dan konfigurasi pin di dokumen teknis.
2. **Tidak ditambah:** firmware mengirim `fitur.pompa = false`, tombol tampil disabled dengan keterangan "Tidak tersedia pada perangkat ini".

**State tombol (frame "Ventilasi / Pompa / Alarm senyap trigger" di Figma):**

| State | Tampilan |
| --- | --- |
| Normal | Kartu abu-abu, ikon power redup |
| Hover | Garis kartu memakai `--aksen` |
| Loading | Spinner kecil menggantikan ikon power, tombol tidak bisa diklik |
| Aktif | Latar `--aksen` transparan 15%, ikon power menyala |
| Ditolak / gagal | Toast merah berisi `ack.pesan` atau "Perangkat tidak merespons" |
| Disabled | Opacity 40%, kursor `not-allowed` |

---

## 11. Struktur Folder Proyek

```
ignite-dashboard/
├── firmware/                      # salinan proyek Wokwi
│   ├── sketch.ino
│   ├── diagram.json
│   └── libraries.txt
├── server/
│   ├── package.json
│   ├── .env
│   ├── config/
│   │   └── perangkat.json
│   ├── data/
│   │   └── ignite.db              # dibuat otomatis
│   └── src/
│       ├── index.js               # Express + Socket.IO + start semua modul
│       ├── mqtt.js                # subscribe, validasi, kirimPerintah
│       ├── db.js                  # skema, query, retensi
│       ├── kejadian.js            # aturan pembuatan log kejadian
│       ├── watchdog.js            # deteksi data basi > 5 detik
│       └── routes.js              # /api/*
├── public/                        # disajikan Express sebagai file statis
│   ├── index.html                 # dashboard utama
│   ├── riwayat.html               # "Lihat semua" log kejadian
│   ├── css/
│   │   ├── tokens.css             # warna & tema dari Figma
│   │   └── style.css
│   ├── js/
│   │   ├── app.js                 # koneksi socket, state, render
│   │   ├── gauge.js
│   │   ├── kontrol.js
│   │   └── waktu.js               # "Baru saja", "Kemarin", format jam
│   └── icons/                     # SVG ikon (ekspor dari Figma)
└── tools/
    └── simulasi.js                # publisher palsu untuk tes UI tanpa Wokwi
```

`tools/simulasi.js` mem-*publish* telemetri palsu ke topik yang sama dan bisa digeser ke skenario AMAN / ASAP / PANAS / API lewat argumen (`node tools/simulasi.js api`). Ini mempercepat pengerjaan UI karena tidak perlu menyalakan Wokwi dan menggeser slider berkali-kali.

---

## 12. Cara Menjalankan (Lokal)

```bash
# 1. install dependensi
cd ignite-dashboard/server
npm install express socket.io mqtt better-sqlite3 dotenv

# 2. jalankan server
npm start                 # "start": "node src/index.js"

# 3. buka dashboard
#    http://localhost:3000
```

4. Buka proyek Wokwi, pastikan `PREFIX` di `sketch.ino` sama dengan `MQTT_PREFIX` di `.env`, lalu jalankan simulasi.
5. Untuk debug, buka **MQTT Explorer**, sambungkan ke `broker.hivemq.com:1883`, dan amati topik `ignite/<KODE_UNIK>/#`.

**Beralih ke ESP32 fisik:** install Mosquitto di laptop, ubah `MQTT_URL=mqtt://localhost:1883` di `.env`, dan ubah `MQTT_HOST` di firmware ke IP laptop (mis. `192.168.1.10`) serta SSID/password Wi-Fi asli. Tidak ada perubahan lain.

---

## 13. Skenario Pengujian

Melanjutkan tabel pengujian di dokumen teknis (bagian 8), ditambah sisi dashboard.

| No | Skenario | Langkah | Hasil yang diharapkan di dashboard |
| --- | --- | --- | --- |
| 1 | Normal | Jalankan Wokwi tanpa mengubah sensor | Tema hijau, hero "AMAN", Status Alarm "Siaga", gauge hijau, log "Sistem Diaktifkan" |
| 2 | Asap | Naikkan ppm MQ-2 hingga asap ≥ 2000 | Tema kuning (Waspada 1), gauge asap merah "Abnormal", log "Kadar Asap Meningkat", ventilasi 90° |
| 3 | Suhu waspada | Atur DHT22 ke 45°C | Tema kuning (Waspada 2), gauge suhu merah, log "Suhu Meningkat" |
| 4 | Api | Atur DHT22 ke ≥ 50°C | Tema merah "BAHAYA", Status Alarm "Aktif", ventilasi 180° |
| 5 | Kembali normal | Turunkan suhu dan ppm | Tema hijau, log "Kondisi Kembali Aman" |
| 6 | Senyapkan alarm | Saat ASAP, klik "Senyapkan Alarm" | Buzzer diam, LED tetap kedip, Status Alarm "Disenyapkan"; naikkan suhu ≥ 50 → alarm bunyi lagi |
| 7 | Tutup ventilasi saat bahaya | Kirim `ventilasi: otomatis` saat API via MQTT Explorer | Alat menolak atau tetap 180°; toast pesan penolakan |
| 8 | Alat terputus | Hentikan simulasi Wokwi | Dalam ±5 detik indikator "PERANGKAT TERPUTUS", tema abu-abu; ±20 detik kemudian log "Sistem Dimatikan" |
| 9 | Server restart | Matikan lalu nyalakan `npm start` | Browser reconnect sendiri, status langsung benar berkat pesan *retained* |
| 10 | Payload rusak | Publish `{"asap":"abc"}` manual | Data diabaikan, dashboard tidak error |

---

## 14. Tahapan Pengerjaan

| Tahap | Pekerjaan | Selesai bila |
| --- | --- | --- |
| 1 | Firmware: Wi-Fi + MQTT + publish telemetri/status/online/info | Data terlihat di MQTT Explorer |
| 2 | Server: subscribe, validasi, SQLite, Socket.IO | `/api/snapshot` mengembalikan data asli |
| 3 | UI statis dari Figma (HTML/CSS, 4 tema, data dummy) | Tampilan cocok dengan keempat frame |
| 4 | Sambungkan UI ke Socket.IO + gauge + waktu relatif | Dashboard bergerak mengikuti Wokwi |
| 5 | Log kejadian + halaman riwayat | Kejadian tercatat dan tampil |
| 6 | Kontrol darurat (firmware `onPerintah` + `/api/kontrol` + state tombol) | Skenario 6–7 lulus |
| 7 | Watchdog, tema offline, penanganan reconnect | Skenario 8–10 lulus |
| 8 | (Opsional) status PANAS, relay pompa, suara notifikasi, ekspor CSV | — |

---

## 15. Catatan Ketidaksesuaian Figma vs Alat

Hal-hal di Figma yang perlu disesuaikan agar dashboard jujur terhadap kondisi alat:

1. **Satuan asap "ppm".** ESP32 hanya membaca nilai ADC 0–4095; ppm tidak bisa dihitung tanpa kurva kalibrasi MQ-2. Ganti label menjadi nilai ADC (0–4095, ambang 2000) atau persentase.
2. **Nilai contoh Waspada 2 (60°C).** Dengan ambang API 50°C, suhu 60°C seharusnya **BAHAYA**. Ganti contoh di Figma ke kisaran 40–49°C.
3. **Status Alarm "Siaga" pada frame Waspada.** Saat ASAP, buzzer berbunyi, jadi seharusnya "Aktif".
4. **Badge zona "AMAN" pada frame Waspada.** Badge seharusnya mengikuti status alat ("WASPADA").
5. **Tombol Pompa Air/Relay.** Belum ada relay/pompa di rangkaian (lihat bagian 10).
6. **Belum ada frame Offline.** Perlu dibuat agar pengguna tahu kapan data tidak lagi realtime.
7. **"Pembaruan terakhir: Baru saja" vs "Diperbarui 2 detik lalu"** — keduanya menampilkan hal yang sama; cukup pakai satu sumber (`ts` telemetri terakhir) dan satu format.

---

## 16. Alternatif yang Tidak Dipilih

| Alternatif | Kenapa tidak dipilih |
| --- | --- |
| **Node-RED Dashboard** | Paling cepat jadi, tetapi tampilannya sulit dibuat sedekat desain Figma |
| **Firebase Realtime DB** | Mudah, tetapi bergantung pada layanan cloud dan akun; tujuan proyek ini lokal |
| **InfluxDB + Grafana** | Kuat untuk grafik deret waktu, tetapi berat untuk satu alat dan UI-nya tidak bisa mengikuti Figma |
| **HTTP polling (ESP32 → REST)** | Bisa, tetapi tidak ada *Last Will*, perintah balik ke alat lebih rumit, dan ESP32 di Wokwi tetap tidak bisa menjangkau localhost |
| **Browser langsung ke broker (MQTT over WebSocket) tanpa server** | Paling sedikit komponen, tetapi tidak ada riwayat/log permanen dan aturan validasi |
| **React / Vue** | Tidak diperlukan untuk dua halaman; menambah build step dan dependensi |
