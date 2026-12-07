# IGNITE — Smart Safety System (IoT Fire & Smoke Detection)

Dashboard pemantauan realtime dan kontrol darurat untuk **Alat Deteksi Api & Asap Berbasis ESP32** (`MQ-2` + `DHT22` → LED hijau, buzzer sirene manual, servo ventilasi `0°/90°`, dan relay pompa otomatis).

Dirancang agar berjalan **lokal di laptop**, mudah dicoba lewat **mode demo offline** maupun **simulasi Wokwi web gratis**, dan siap langsung dihubungkan ke **perangkat ESP32 fisik**.

> **Prinsip keselamatan utama:** ESP32 tetap menjadi otak sistem. Alat bekerja penuh secara otonom (sensor, alarm, servo, batas waktu keselamatan) walau Wi-Fi, broker MQTT, atau dashboard mati.

---

## Arsitektur Sistem

```mermaid
flowchart LR
    subgraph ALAT["ESP32 (Fisik / Wokwi)"]
        S1[Sensor MQ-2] --> E[ESP32<br/>Logika & Aturan Keselamatan]
        S2[Sensor DHT22] --> E
        E --> A1[LED Hijau]
        E --> A2[Buzzer Sirene Manual]
        E --> A3[Servo Ventilasi 0°/90°]
        E --> A4[Relay Pompa]
    end

    E <-- "MQTT<br/>telemetri / status / perintah / ack" --> B[(Broker MQTT<br/>Lokal atau HiveMQ)]

    subgraph LAPTOP["Laptop (localhost:3000)"]
        B <--> N[Server Node.js<br/>Express + mqtt.js]
        N <--> D[(SQLite WAL<br/>ignite.db)]
        N <-- "Socket.IO + REST API" --> W[Browser Dashboard]
    end
```

---

## Mulai Cepat (Clone → Install → Run)

Prasyarat: **Node.js 18+ / 20 LTS / 24** (`node -v`).

```bash
# 1. Clone repository
git clone https://github.com/Limjongun/IGNITE-IOT.git
cd IGNITE-IOT

# 2. Install seluruh dependency (otomatis menginstall folder server/ & membuat server/.env)
npm install

# 3A. Langsung coba tampilan & simulasi lengkap secara OFFLINE (1 perintah, tanpa alat/internet)
npm run demo
```

Buka browser di **http://localhost:3000** (halaman riwayat lengkap & grafik historis: **http://localhost:3000/riwayat.html**).

Saat `npm run demo` berjalan, ketik `asap_saja`, `suhu_saja`, `bahaya`, `aman`, `dht`, atau `rusak` di terminal lalu tekan **Enter** untuk melihat perubahan tema (`AMAN` / `WASPADA` / `BAHAYA`), gauge, kontrol darurat, dan log kejadian secara realtime.

Untuk menjalankan server produksi/normal (terhubung ke broker di `server/.env`):

```bash
npm start
```

---

## Daftar Perintah

| Perintah | Fungsi |
| --- | --- |
| `npm install` | Install dependency backend (`server/`) dan membuat `server/.env` otomatis bila belum ada |
| `npm run demo` | Jalankan broker lokal + server dashboard + simulator ESP32 sekaligus (cocok untuk coba cepat offline) |
| `npm start` | Jalankan server dashboard sesuai konfigurasi `server/.env` |
| `npm run broker` | Jalankan broker MQTT 3.1.1 lokal bawaan di port `1883` (tanpa perlu install Mosquitto) |
| `npm run simulasi -- demo` | Jalankan simulator ESP32 ke broker di `server/.env` (`aman` / `asap_saja` / `suhu_saja` / `bahaya` / `demo`) |
| `npm test` | Jalankan 11 pengujian otomatis End-to-End (seluruh skenario firmware & dashboard) |

---

## Cara Pasang & Hubungkan ke Perangkat IoT (ESP32 Fisik)

Tidak perlu mengubah kode backend atau frontend — cukup unggah firmware dan samakan konfigurasi jaringan/MQTT.

### 1. Rangkaian Hardware & Pin ESP32

Sambungkan komponen ke **ESP32 DevKit** sesuai definisi di [`firmware/sketch.ino`](firmware/sketch.ino):

| Komponen | Konstanta | Pin ESP32 | Tegangan / Catatan |
| --- | --- | --- | --- |
| **Sensor MQ-2** (`AOUT`) | `PIN_MQ2` | `GPIO 34` | VCC `5V`, GND (ADC `0–4095`, `AMBANG_ASAP = 2000`) |
| **Sensor DHT22** (`DATA`) | `PIN_DHT` | `GPIO 15` | VCC `3.3V`, GND (`AMBANG_SUHU_API = 50.0°C`) |
| **Buzzer Sirene** | `PIN_BUZZER` | `GPIO 4` | Toggle manual tanpa `tone()` agar PWM servo tidak macet |
| **Servo Ventilasi** (`PWM`) | `PIN_SERVO` | `GPIO 18` | VCC `5V`, `SERVO_TUTUP = 0°`, `SERVO_BUKA = 90°` |
| **Pompa / Relay** | `PIN_POMPA` | `GPIO 19` | VCC `5V`, GND — **aktif otomatis** saat status `BAHAYA` |
| **LED Hijau** (`AMAN`) | `PIN_LED_HIJAU` | `GPIO 5` | Anoda via resistor `220Ω`, Katoda ke GND |

> Bila pin rangkaian Anda berbeda, ubah konstanta `PIN_*` pada baris 51–56 di [`firmware/sketch.ino`](firmware/sketch.ino).

### Logika Status Alat (`enum Status`)

| Status Firmware | Kondisi | Tema UI | Servo | Pompa | Buzzer | LED Hijau |
| --- | --- | --- | --- | --- | --- | --- |
| `AMAN` | `nilaiAsap < 2000` dan `suhu < 50°C` | Hijau (`AMAN`) | `0°` | Mati | Siaga | Nyala |
| `ASAP_SAJA` | `nilaiAsap >= 2000` dan `suhu < 50°C` | Kuning (`WASPADA`) | `90°` | Mati | Siaga | Mati |
| `SUHU_SAJA` | `nilaiAsap < 2000` dan `suhu >= 50°C` | Kuning (`WASPADA`) | `90°` | Mati | Siaga | Mati |
| `BAHAYA` | `nilaiAsap >= 2000` **dan** `suhu >= 50°C` | Merah (`BAHAYA`) | `90°` | **Aktif** | **Sirene 2 nada** | Mati |

### 2. Install Board & Library di Arduino IDE

1. Install **Arduino IDE** dan tambahkan board **ESP32 by Espressif Systems** lewat *Boards Manager*.
2. Lewat **Library Manager**, install 5 library berikut (sama dengan [`firmware/libraries.txt`](firmware/libraries.txt)):
   - `DHT sensor library` *(by Adafruit)*
   - `Adafruit Unified Sensor`
   - `ESP32Servo`
   - `PubSubClient`
   - `ArduinoJson` *(versi 7)*

### 3. Pilih Mode Koneksi MQTT

#### Opsi A — Mode Lokal via Wi-Fi LAN (Rekomendasi untuk ESP32 Fisik)
Paling cepat, stabil, dan **tetap jalan tanpa internet** selama ESP32 dan laptop berada di Wi-Fi / hotspot yang sama.

1. Cek alamat IPv4 laptop Anda di jaringan Wi-Fi:
   - **Windows (PowerShell):** `ipconfig` → catat **IPv4 Address** pada adapter Wi-Fi (misalnya `192.168.1.10`).
   - **macOS / Linux:** `ip a` atau `ifconfig`.
2. Buka [`firmware/sketch.ino`](firmware/sketch.ino) dan sesuaikan bagian konfigurasi:
   ```cpp
   const char* WIFI_SSID     = "NAMA_WIFI_ANDA";    // Wajib Wi-Fi 2.4 GHz
   const char* WIFI_PASS     = "PASSWORD_WIFI";
   const int   WIFI_CHANNEL  = 0;                   // WAJIB 0 untuk Wi-Fi fisik

   const char* MQTT_HOST     = "192.168.1.10";      // IPv4 laptop Anda
   const int   MQTT_PORT     = 1883;

   #define PREFIX              "ignite/x9m4kp/esp32-01"
   ```
3. **Upload** `firmware/sketch.ino` ke ESP32 via kabel USB dan buka **Serial Monitor (`115200 baud`)**.
4. Ubah `server/.env` agar menunjuk ke broker lokal:
   ```ini
   PORT=3000
   MQTT_URL=mqtt://localhost:1883
   MQTT_PREFIX=ignite/x9m4kp
   DB_PATH=./data/ignite.db
   STALE_MS=5000
   RETENSI_HARI=7
   ```
5. Jalankan broker lokal dan server dashboard di 2 terminal terpisah:
   ```bash
   # Terminal 1 — Broker MQTT lokal bawaan (atau gunakan Mosquitto jika sudah terpasang)
   npm run broker

   # Terminal 2 — Server Dashboard
   npm start
   ```
6. Buka **http://localhost:3000**. Ketika Serial Monitor ESP32 menampilkan `[MQTT] Terhubung!`, status header dashboard langsung berubah hijau **● PERANGKAT TERHUBUNG**.

#### Opsi B — Mode Internet via Broker Publik (HiveMQ)
Cocok bila ESP32 dan laptop berbeda jaringan Wi-Fi.

1. Ganti kode unik `x9m4kp` dengan string acak 6–8 karakter milik Anda sendiri di **kedua file**:
   - `firmware/sketch.ino`: `#define PREFIX "ignite/<KODE_UNIK>/esp32-01"`
   - `server/.env`: `MQTT_PREFIX=ignite/<KODE_UNIK>` dan `MQTT_URL=mqtt://broker.hivemq.com:1883`
2. Isi `WIFI_SSID`, `WIFI_PASS`, set `WIFI_CHANNEL = 0`, biarkan `MQTT_HOST = "broker.hivemq.com"`, lalu upload ke ESP32.
3. Jalankan `npm start` di laptop dan buka **http://localhost:3000**.

---

## Cara Pakai dengan Simulasi Wokwi (Web Gratis)

1. Buka [Wokwi](https://wokwi.com/) → buat proyek **ESP32** baru.
2. Salin isi ketiga file dari folder `firmware/`:
   - [`firmware/sketch.ino`](firmware/sketch.ino) → tab `sketch.ino`
   - [`firmware/diagram.json`](firmware/diagram.json) → tab `diagram.json`
   - [`firmware/libraries.txt`](firmware/libraries.txt) → tab `libraries.txt`
3. Pastikan `MQTT_HOST = "broker.hivemq.com"`, `WIFI_SSID = "Wokwi-GUEST"`, `WIFI_CHANNEL = 6`, dan kode unik di `PREFIX` sama dengan `MQTT_PREFIX` pada `server/.env`.
4. Jalankan `npm start` di laptop, buka **http://localhost:3000**, lalu tekan **Play** di Wokwi dan geser slider MQ-2 / DHT22.

---

## Menambah Perangkat / Zona Baru

Untuk memantau lebih dari satu ruangan/ESP32:
1. Tambahkan entri baru pada [`server/config/perangkat.json`](server/config/perangkat.json):
   ```json
   {
     "esp32-01": { "zona": "Ruang Dapur", "sensor": "Sensor 1", "nomor": "01" },
     "esp32-02": { "zona": "Ruang Gudang", "sensor": "Sensor 2", "nomor": "02" }
   }
   ```
2. Pada ESP32 kedua, ubah ujung `#define PREFIX` menjadi `ignite/<KODE_UNIK>/esp32-02`.

---

## Fitur Utama & Aturan Keselamatan

- **4 Tema UI Dinamis + Responsif:** `AMAN` (hijau), `WASPADA` (kuning — `ASAP_SAJA` atau `SUHU_SAJA`), `BAHAYA` (merah — asap + suhu tinggi `>= 50°C`), dan `OFFLINE` (abu-abu dengan redup & keterangan data terakhir).
- **Gauge SVG Setengah Lingkaran:** Tanpa library berat, penanda ambang otomatis mengikuti topik retained `info` (`AMBANG_ASAP = 2000`, `AMBANG_SUHU_API = 50°C`), serta chip tren asap 60 detik (`▲` / `▼`).
- **Kontrol Darurat Non-Optimistis:** Tombol masuk mode *loading* dan hanya berubah mengikuti state asli yang dilaporkan ESP32:
  - **Ventilasi / Servo (`0°` / `90°`):** Tidak dapat ditutup saat kondisi `BAHAYA` (ditolak ESP32 → HTTP `409` + toast peringatan); mode manual otomatis berakhir bila status berubah.
  - **Alarm / Buzzer:** Sirene dua nada (`2500 / 1800 Hz`, interval `300 ms`) dengan toggle pin manual tanpa `tone()`; hanya aktif saat `BAHAYA`, mode senyap maksimal **5 menit**.
  - **Pompa Air / Relay (`PIN_POMPA = GPIO 19`):** Aktif otomatis saat `BAHAYA`, dapat dinyalakan/dimatikan manual dari dashboard (pompa manual mati otomatis setelah **2 menit** bila tidak dalam kondisi `BAHAYA`).
- **Log Kejadian & Riwayat (`riwayat.html`):** Grafik historis suhu & asap dari SQLite, filter level/kategori, paginasi, ekspor CSV (UTF-8 BOM), retensi data 7 hari otomatis, dan peringatan suara bahaya opsional di browser.

---

## Struktur Folder

```text
IGNITE-IOT/
├── package.json                # Wrapper root (npm install / start / demo / broker / test)
├── README.md                   # Dokumentasi lengkap & panduan pemasangan IoT
├── docs/
│   └── BLUEPRINT.md            # Dokumen blueprint arsitektur lengkap
├── firmware/                   # Kode ESP32 & skema Wokwi
│   ├── sketch.ino
│   ├── diagram.json
│   └── libraries.txt
├── server/                     # Backend Node.js (Express + Socket.IO + MQTT + SQLite)
│   ├── package.json
│   ├── .env.example
│   ├── config/perangkat.json
│   └── src/
│       ├── index.js
│       ├── mqtt.js
│       ├── db.js
│       ├── kejadian.js
│       ├── watchdog.js
│       └── routes.js
├── public/                     # Frontend statis HTML / CSS / JS
│   ├── index.html
│   ├── riwayat.html
│   ├── css/
│   ├── js/
│   └── icons/
└── tools/                      # Alat bantu pengembangan & pengujian
    ├── broker-lokal.js         # Broker MQTT 3.1.1 lokal tanpa dependensi
    ├── demo-lokal.js           # Demo offline 1-perintah
    ├── simulasi.js             # Simulator ESP32 interaktif
    ├── setup-env.js            # Auto-buat server/.env dari .env.example
    └── test-e2e.js             # 12 skenario tes otomatis E2E
```

---

## Troubleshooting

- **ESP32 tidak mau terhubung ke Wi-Fi:** Pastikan router/hotspot menggunakan pita **2.4 GHz** (ESP32 tidak mendukung 5 GHz) dan `WIFI_CHANNEL` sudah diubah ke `0`.
- **ESP32 terhubung Wi-Fi tetapi `[MQTT] Gagal, rc=-2` di broker lokal:** Izinkan port TCP `1883` / Node.js pada **Windows Defender Firewall** untuk jaringan *Private*.
- **Cek data mentah MQTT:** Gunakan aplikasi **MQTT Explorer**, sambungkan ke broker Anda, lalu pantau topik `ignite/<KODE_UNIK>/#` untuk melihat payload `online`, `info`, `status`, `telemetri`, `perintah`, dan `ack`.
- **Menjalankan dengan Mosquitto:** Pastikan `mosquitto.conf` memiliki `listener 1883` dan `allow_anonymous true` agar ESP32 di LAN bisa masuk.
