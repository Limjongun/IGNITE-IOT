# IGNITE — Smart Safety System (IoT Fire & Smoke Detection + AI)

Dashboard pemantauan *realtime*, **analisis AI ringan (*Machine Learning*)**, dan kontrol darurat untuk **Alat Deteksi Api & Asap Berbasis ESP32** (`MQ-2` + `DHT22` → LED hijau, buzzer sirene manual `micros()`, servo ventilasi `0°/90°`, dan relay pompa otomatis).

Dirancang agar berjalan **lokal di laptop** tanpa *cloud* berbayar dan tanpa *dependency* berat (Node.js murni, tanpa Python/GPU), mudah dicoba lewat **mode demo offline 1-perintah** maupun **simulasi Wokwi web gratis**, dan siap langsung dihubungkan ke **perangkat ESP32 fisik**.

> **Prinsip keselamatan utama:** ESP32 tetap menjadi otak sistem (*single source of truth*). Alat bekerja penuh secara otonom (sensor, sirene, servo, pompa, batas waktu keselamatan) walau Wi-Fi, broker MQTT, atau dashboard mati. Modul AI di server bersifat **advisory** (peringatan dini & dukungan keputusan).

---

## Arsitektur Sistem

```mermaid
flowchart LR
    subgraph ALAT["ESP32 (Fisik / Wokwi)"]
        S1["Sensor MQ-2<br/>GPIO 34 (ADC)"] --> E["ESP32<br/>Fusi Multi-Sensor &<br/>Aturan Keselamatan"]
        S2["Sensor DHT22<br/>GPIO 15 (Digital)"] --> E
        E --> A1["LED Hijau (GPIO 5)"]
        E --> A2["Buzzer Sirene Manual<br/>GPIO 4 (micros)"]
        E --> A3["Servo Ventilasi<br/>GPIO 18 (0°/90°)"]
        E --> A4["Relay Pompa<br/>GPIO 19"]
    end

    E <-- "MQTT 3.1.1<br/>telemetri / status / online / info / perintah / ack" --> B[("Broker MQTT<br/>HiveMQ Publik /<br/>Broker Lokal / Mosquitto")]

    subgraph LAPTOP["Server Lokal (localhost:3000)"]
        B <--> N["Server Node.js<br/>Express 4 + mqtt.js 5<br/>Watchdog 5 dtk"]
        N --> AI["Mesin AI (server/src/ai.js)<br/>Softmax ML + OLS + Z-Score"]
        AI --> N
        N <--> D[("SQLite WAL<br/>ignite.db<br/>Retensi 7 hari")]
        N <-- "Socket.IO 4 + REST API" --> W["Browser Dashboard<br/>index.html & riwayat.html"]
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

# 3. Coba langsung secara OFFLINE (broker lokal + server + AI + simulator dalam 1 perintah)
npm run demo
```

Buka browser di:
- **Dashboard Utama + Panel AI:** http://localhost:3000
- **Riwayat Kejadian & Grafik Historis:** http://localhost:3000/riwayat.html
- **Metadata & Evaluasi Model ML (JSON):** http://localhost:3000/api/ai/model

Saat `npm run demo` berjalan, ketik perintah berikut di terminal lalu tekan **Enter**:
- `pra` — simulasi **peringatan dini AI** (`1620 ADC`, `41,5°C`: masih di bawah ambang ESP32 `AMAN`, tetapi panel AI sudah menangkap **`PRA-WASPADA`** & anomali!)
- `lonjakan` — simulasi kenaikan asap & suhu bertahap (memicu proyeksi **Regresi Linear +60 detik**, *countdown* **ETA tembus ambang**, dan **Z-Score Anomali**)
- `asap_saja` / `suhu_saja` / `bahaya` / `aman` / `dht` / `rusak` / `quit`

Untuk menjalankan server normal (terhubung ke broker di `server/.env` untuk Wokwi / ESP32 fisik):

```bash
npm start
```

---

## Daftar Perintah

| Perintah | Fungsi |
| --- | --- |
| `npm install` | Install dependency backend (`server/`) dan membuat `server/.env` otomatis bila belum ada |
| `npm run demo` | Jalankan broker lokal + server dashboard + AI + simulator ESP32 sekaligus (offline) |
| `npm start` | Jalankan server dashboard sesuai konfigurasi `server/.env` |
| `npm run dev` | Jalankan server dengan auto-reload (`node --watch`) |
| `npm run broker` | Jalankan broker MQTT 3.1.1 lokal bawaan di port `1883` (tanpa install Mosquitto) |
| `npm run simulasi -- demo` | Jalankan simulator ESP32 ke broker di `server/.env` (`aman` / `pra` / `lonjakan` / `asap_saja` / `suhu_saja` / `bahaya` / `demo`) |
| `npm run train:ai` | Latih ulang & evaluasi model Machine Learning (`ai/model.json` & `ai/evaluasi.json`) |
| `npm test` | Jalankan **12 pengujian otomatis End-to-End** (firmware, MQTT, SQLite, dashboard & AI) |

---

## Modul Artificial Intelligence (`ai/` & `server/src/ai.js`)

Modul AI berjalan *realtime* di server Node.js (`< 1 ms` per paket telemetri, tanpa Python/GPU) dengan input langsung dari data sensor ESP32 (**`nilaiAsap`**, **`suhu`**, **`kelembapan`** + laju perubahan temporal **`lajuAsap`**, **`lajuSuhu`**).

### 4 Fungsi AI Realtime
1. **Klasifikasi Multi-Kelas Machine Learning ([`ai/model.json`](ai/model.json)):** Menggunakan **Multinomial Logistic Regression (Softmax + regularisasi L2)** dengan standardisasi Z-Score untuk mengklasifikasikan 5 kelas (`AMAN`, **`PRA_WASPADA`**, `ASAP_SAJA`, `SUHU_SAJA`, `BAHAYA`) beserta probabilitas posterior.
2. **Skor Risiko Kebakaran (`0–100%`):** Dihitung dari ekspektasi bobot probabilitas *softmax* seluruh kelas (`Rendah`, `Sedang`, `Tinggi`, `Kritis`) ditambah penalti lonjakan anomali.
3. **Prediksi Tren `+60 Detik` (*OLS Linear Regression*):** Menghitung kemiringan (*slope*) pada 12 sampel terbaru untuk memproyeksikan suhu & asap 1 menit ke depan serta **ETA tembus ambang** (detik).
4. **Deteksi Anomali Dini (*Rolling Z-Score*) & Rekomendasi Keputusan:** Membandingkan pembacaan terbaru terhadap hingga 20 sampel *baseline* sebelumnya (`Z ≥ 2,5`, *noise floor* `45 ADC` & `0,8°C`; menyaring sampel episode alarm lama saat status `AMAN` agar sensitivitas tidak tumpul pasca-pemulihan). Anomali dini pada status `AMAN` otomatis dicatat ke SQLite sebagai log kategori **`ai`** (`cooldown` 60 detik) disertai saran tindakan kontekstual.

### Ringkasan Evaluasi Model ([`ai/evaluasi.json`](ai/evaluasi.json))

Dataset bawaan ([`ai/dataset.csv`](ai/dataset.csv), **1.500 sampel** = 300 × 5 kelas, `seed = 20261207`) merupakan **dataset sintetis sensor MQ-2 & DHT22** yang dimodelkan mengikuti rentang & ambang fisik firmware IGNITE (`AMBANG_ASAP = 2000`, `AMBANG_SUHU_API = 50°C`) dengan *noise* Gaussian dan tumpang-tindih alami di area batas.

| Model / Evaluasi | Accuracy | Macro Precision | Macro Recall | Macro F1 |
| --- | --- | --- | --- | --- |
| **Softmax Logistic Regression** *(Hold-out 80/20, 300 uji)* | **95,00%** (285/300) | 95,08% | 95,00% | **94,92%** |
| **Softmax Logistic Regression** *(5-Fold Stratified CV)* | **96,20% ± 0,62%** | — | — | **96,15%** |
| *Baseline:* Gaussian Naive Bayes *(Hold-out 80/20)* | 97,00% | 97,02% | 97,00% | 96,96% |

**Confusion Matrix — Hold-out 20% (baris = aktual, kolom = prediksi):**

| Aktual \ Prediksi | `AMAN` | `PRA_WASPADA` | `ASAP_SAJA` | `SUHU_SAJA` | `BAHAYA` |
| --- | :---: | :---: | :---: | :---: | :---: |
| **`AMAN`** | **60** | 0 | 0 | 0 | 0 |
| **`PRA_WASPADA`** | 5 | **50** | 2 | 3 | 0 |
| **`ASAP_SAJA`** | 0 | 1 | **59** | 0 | 0 |
| **`SUHU_SAJA`** | 0 | 2 | 0 | **58** | 0 |
| **`BAHAYA`** | 0 | 0 | 2 | 0 | **58** |

Untuk melatih ulang dengan data rekaman sensor CSV Anda sendiri:
```bash
node ai/train.js --csv=path/ke/data_rekaman.csv
```
Detail lengkap tersedia di [`ai/README.md`](ai/README.md).

---

## Cara Pasang & Hubungkan ke Perangkat IoT (ESP32 Fisik)

Tidak perlu mengubah kode backend atau frontend — cukup unggah firmware dan samakan konfigurasi jaringan/MQTT.

### 1. Rangkaian Hardware & Pin ESP32

Sambungkan komponen ke **ESP32 DevKit** sesuai definisi di [`firmware/sketch.ino`](firmware/sketch.ino):

| Komponen | Konstanta | Pin ESP32 | Tegangan / Catatan |
| --- | --- | --- | --- |
| **Sensor MQ-2** (`AOUT`) | `PIN_MQ2` | `GPIO 34` | VCC `5V`, GND (ADC `0–4095`, `AMBANG_ASAP = 2000`) |
| **Sensor DHT22** (`DATA`) | `PIN_DHT` | `GPIO 15` | VCC `3.3V`, GND (`AMBANG_SUHU_API = 50.0°C`) |
| **Buzzer Sirene** | `PIN_BUZZER` | `GPIO 4` | Toggle manual `micros()` tanpa `tone()` agar PWM servo tidak macet |
| **Servo Ventilasi** (`PWM`) | `PIN_SERVO` | `GPIO 18` | VCC `5V`, `SERVO_TUTUP = 0°`, `SERVO_BUKA = 90°` |
| **Pompa / Relay** | `PIN_POMPA` | `GPIO 19` | VCC `5V`, GND — **aktif otomatis** saat status `BAHAYA` |
| **LED Hijau** (`AMAN`) | `PIN_LED_HIJAU` | `GPIO 5` | Anoda via resistor `220Ω`, Katoda ke GND |

> Bila pin rangkaian Anda berbeda, ubah konstanta `PIN_*` pada baris 51–56 di [`firmware/sketch.ino`](firmware/sketch.ino).

### Logika Status Alat (`enum Status`)

| Status Firmware | Kondisi | Tema UI | Servo | Pompa | Buzzer | LED Hijau |
| --- | --- | --- | :---: | :---: | :---: | :---: |
| `AMAN` | `nilaiAsap < 2000` dan `suhu < 50°C` | Hijau (`AMAN`) | `0°` | Mati | Siaga | **Nyala** |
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

1. Cek alamat IPv4 laptop Anda:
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

   # Terminal 2 — Server Dashboard + AI
   npm start
   ```
6. Buka **http://localhost:3000**. Saat Serial Monitor ESP32 menampilkan `[MQTT] Terhubung!`, indikator header langsung berubah hijau **● PERANGKAT TERHUBUNG**.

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

1. Tambahkan entri baru pada [`server/config/perangkat.json`](server/config/perangkat.json):
   ```json
   {
     "esp32-01": { "zona": "Ruang Dapur", "sensor": "Sensor 1", "nomor": "01" },
     "esp32-02": { "zona": "Ruang Gudang", "sensor": "Sensor 2", "nomor": "02" }
   }
   ```
2. Pada ESP32 kedua, ubah ujung `#define PREFIX` menjadi `ignite/<KODE_UNIK>/esp32-02`.

---

## Ringkasan Kontrak MQTT & REST API

### Topik MQTT (`ignite/<KODE_UNIK>/<DEVICE_ID>/<jenis>`)
| Topik | Arah | Retained | QoS | Isi |
| --- | --- | :---: | :---: | --- |
| `.../telemetri` | ESP32 → Server | Tidak | 0 | `nilaiAsap`, `suhu`, `kelembapan`, `dht_ok`, `status`, `sudutServo`, `mode_ventilasi`, `alarm`, `pompa`, `mode_pompa`, `uptime` |
| `.../status` | ESP32 → Server | Ya | 1 | Transisi status terbaru (`status`, `sebelumnya`, `namaStatus`, `nilaiAsap`, `suhu`) |
| `.../online` | ESP32 → Server | Ya | 1 | `"1"` saat terhubung, `"0"` via *Last Will Testament* |
| `.../info` | ESP32 → Server | Ya | 1 | Metadata ambang batas (`2000`, `50.0`), sudut servo (`0`, `90`), versi firmware |
| `.../perintah` | Server → ESP32 | Tidak | 1 | Perintah kontrol darurat (`id`, `aksi`, `nilai`) |
| `.../ack` | ESP32 → Server | Tidak | 1 | Jawaban alat (`id`, `ok`, `pesan`) |

### REST API (`http://localhost:3000/api/...`)
| Method | Endpoint | Fungsi |
| --- | --- | --- |
| `GET` | `/api/snapshot` | Status semua perangkat, telemetri terakhir, hasil `ai` terakhir, ringkasan `ai_model`, dan 4 kejadian terbaru |
| `GET` | `/api/ai/model` | Metadata lengkap, bobot ringkas, akurasi hold-out, 5-fold CV, *confusion matrix* 5×5, & baseline Naive Bayes |
| `GET` | `/api/kejadian` | Riwayat log kejadian (parameter: `limit`, `sebelum`, `level`, `jenis=status\|koneksi\|kontrol\|sensor\|ai`) |
| `GET` | `/api/kejadian.csv` | Ekspor log kejadian ke CSV (UTF-8 BOM, mendukung filter `level` & `jenis`) |
| `GET` | `/api/telemetri` | Data historis suhu & asap untuk grafik (`menit`, `device_id`, *peak-preserving downsampling*) |
| `POST` | `/api/kontrol` | Kirim perintah manual `{device_id, aksi, nilai}` → `200` sukses, `400` invalid, `409` ditolak ESP32, `504` timeout 3 dtk |

---

## Fitur Utama & Aturan Keselamatan

- **4 Tema UI Dinamis + Responsif (`< 900 px`):** `AMAN` (hijau), `WASPADA` (kuning — `ASAP_SAJA` atau `SUHU_SAJA`), `BAHAYA` (merah — asap + suhu tinggi `≥ 50°C`), dan `OFFLINE` (abu-abu redup + keterangan data terakhir).
- **Gauge SVG Setengah Lingkaran:** Penanda ambang dinamis dari topik retained `info` (`2000 ADC`, `50°C`) dan chip tren asap 60 detik (`▲` / `▼`).
- **Kontrol Darurat Non-Optimistis** *(menunggu `ack` & telemetri nyata dari ESP32)*:
  - **Ventilasi / Servo (`0°` / `90°`):** Ditolak ditutup saat `BAHAYA` (HTTP `409` + *toast* peringatan); mode manual berakhir otomatis saat status berubah.
  - **Alarm / Buzzer:** Sirene dua nada (`2500 / 1800 Hz`, interval `300 ms`) dengan toggle manual `micros()`; hanya aktif saat `BAHAYA`, mode senyap maksimal **5 menit**.
  - **Pompa Air / Relay (`PIN_POMPA = GPIO 19`):** Aktif otomatis saat `BAHAYA`; pompa manual otomatis mati setelah **2 menit** di luar kondisi `BAHAYA`.
- **Log Kejadian & Riwayat ([`riwayat.html`](public/riwayat.html)):** Grafik historis SVG suhu & asap, filter level/kategori (termasuk **`ai`**), paginasi, ekspor CSV, retensi 7 hari otomatis, dan peringatan suara bahaya opsional (Web Audio API).

---

## Pengujian Otomatis (`npm test`)

Menjalankan [`tools/test-e2e.js`](tools/test-e2e.js) memverifikasi **12 skenario *end-to-end*** menggunakan broker MQTT lokal, server Node.js asli, SQLite sementara, dan simulator ESP32 asli:
- Transisi status `AMAN`, `ASAP_SAJA`, `SUHU_SAJA`, `BAHAYA`, kembali `AMAN`
- Aturan keselamatan (tolak senyap alarm saat `ASAP_SAJA`, senyap & aktifkan ulang saat `BAHAYA`, tolak tutup ventilasi saat `BAHAYA` HTTP `409`, kontrol manual pompa & servo)
- Validasi *payload* rusak & input perintah tidak sah (HTTP `400`)
- Kegagalan sensor DHT22 `> 5 detik` (`Sensor Suhu Gagal Dibaca`)
- **Modul AI (Skenario 12):** `/api/ai/model`, klasifikasi `AMAN` → `PRA_WASPADA` di bawah ambang keras ESP32, anomali Z-Score (`Z ≥ 2,5`), prediksi laju & ETA, dan log kategori `ai`
- API riwayat (filter, paginasi, ekspor CSV), grafik historis, & seluruh aset frontend
- *Restart* server dengan pemulihan pesan *retained* & SQLite
- *Watchdog* terputus (`> STALE_MS`), *Last Will Testament* (`Sistem Dimatikan`), dan kontrol timeout (HTTP `504`)

---

## Struktur Folder

```text
IGNITE-IOT/
├── package.json                # Wrapper root (install / start / demo / broker / train:ai / test)
├── README.md                   # Dokumentasi lengkap & panduan pemasangan IoT
├── ai/                         # Modul & artefak Machine Learning (Luaran AI)
│   ├── README.md               # Dokumentasi metode AI & sumber dataset
│   ├── train.js                # Skrip training, 5-fold CV & evaluasi (pure Node.js)
│   ├── dataset.csv             # 1.500 sampel dataset sensor berlabel (seed 20261207)
│   ├── model.json              # Bobot Softmax Logistic Regression + scaler Z-score
│   └── evaluasi.json           # Akurasi, F1-score, confusion matrix 5×5 & baseline NB
├── docs/
│   └── BLUEPRINT.md            # Dokumen blueprint arsitektur awal
├── firmware/                   # Kode ESP32 & skema Wokwi (v1.2.0)
│   ├── sketch.ino
│   ├── diagram.json
│   └── libraries.txt
├── server/                     # Backend Node.js (Express + Socket.IO + MQTT + SQLite)
│   ├── package.json
│   ├── .env.example
│   ├── config/perangkat.json
│   └── src/
│       ├── index.js            # Entry point server, Socket.IO & retensi harian
│       ├── ai.js               # Inferensi ML realtime, Z-Score & Regresi Linear OLS
│       ├── mqtt.js             # Klien MQTT, validasi payload & kirim perintah + ack
│       ├── db.js               # Skema SQLite WAL, migrasi otomatis & query historis
│       ├── kejadian.js         # Aturan pencatatan log (termasuk peringatan dini AI)
│       ├── watchdog.js         # Deteksi perangkat terputus > STALE_MS
│       └── routes.js           # REST API (/api/*)
├── public/                     # Frontend statis HTML / CSS / JS
│   ├── index.html              # Dashboard utama + Panel Analisis AI
│   ├── riwayat.html            # Riwayat kejadian lengkap & grafik historis SVG
│   ├── css/
│   ├── js/
│   └── icons/
└── tools/                      # Alat bantu pengembangan & pengujian
    ├── broker-lokal.js         # Broker MQTT 3.1.1 lokal tanpa dependensi
    ├── demo-lokal.js           # Demo offline 1-perintah
    ├── simulasi.js             # Simulator ESP32 interaktif (+ skenario pra & lonjakan)
    ├── setup-env.js            # Auto-buat server/.env dari .env.example
    └── test-e2e.js             # 12 skenario tes otomatis E2E
```

---

## Troubleshooting

- **ESP32 tidak mau terhubung ke Wi-Fi:** Pastikan router/hotspot menggunakan pita **2.4 GHz** (ESP32 tidak mendukung 5 GHz) dan `WIFI_CHANNEL` sudah diubah ke `0`.
- **ESP32 terhubung Wi-Fi tetapi `[MQTT] Gagal, rc=-2` di broker lokal:** Izinkan port TCP `1883` / Node.js pada **Windows Defender Firewall** untuk jaringan *Private*.
- **Cek data mentah MQTT:** Gunakan aplikasi **MQTT Explorer**, sambungkan ke broker Anda, lalu pantau topik `ignite/<KODE_UNIK>/#`.
- **Menjalankan dengan Mosquitto:** Pastikan `mosquitto.conf` memiliki `listener 1883` dan `allow_anonymous true` agar ESP32 di LAN dapat terhubung.
