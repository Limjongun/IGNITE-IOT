# Modul Artificial Intelligence (AI) — IGNITE

Folder ini menyimpan artefak **Machine Learning ringan** (*source code training*, dataset, bobot model, dan hasil evaluasi) yang digunakan secara *realtime* oleh backend dashboard (`server/src/ai.js`) untuk mengolah data telemetri dari ESP32 (`MQ-2` + `DHT22`).

> **Prinsip keselamatan:** Modul AI berjalan sebagai **asisten analisis & peringatan dini (*advisory*)** di server lokal (`< 1 ms` per paket data). Keputusan alarm utama, sirene, pompa otomatis, dan *safety interlock* tetap berjalan otonom di ESP32.

## Empat Fungsi AI yang Berjalan Realtime

1. **Klasifikasi Multi-Kelas Machine Learning (`model.json`):**
   - Algoritma: **Multinomial Logistic Regression (Softmax + regularisasi L2)** dengan standardisasi Z-Score (`mean`, `std`), dibandingkan dengan *baseline* **Gaussian Naive Bayes**.
   - 5 Fitur input: `nilaiAsap` (ADC), `suhu` (°C), `kelembapan` (%RH), `lajuAsap` (ADC/detik), `lajuSuhu` (°C/detik).
   - 5 Kelas output: `AMAN`, **`PRA_WASPADA`** *(peringatan dini sebelum ambang keras 2000 ADC / 50°C terlewati)*, `ASAP_SAJA`, `SUHU_SAJA`, `BAHAYA`.
2. **Skor Risiko Kebakaran (0–100%):** Dihitung dari ekspektasi bobot probabilitas posterior *softmax* seluruh kelas ditambah penalti kecil bila anomali lonjakan aktif.
3. **Deteksi Anomali Dini (*Rolling Z-Score*):** Mengukur simpangan pembacaan terbaru terhadap rata-rata & standar deviasi hingga 20 sampel *baseline* sebelumnya (pada kondisi `AMAN`, sampel episode alarm lama disaring agar tidak menumpulkan sensitivitas pasca-pemulihan, ditambah *noise floor* `σ_min` `45 ADC` dan `0,8°C` untuk mencegah *false positive* pada data datar). Menandai anomali bila lonjakan naik `Z ≥ 2,5`.
4. **Prediksi Tren 60 Detik & Rekomendasi Keputusan (*OLS Linear Regression*):** Menghitung laju kenaikan (`dAsap/dt`, `dSuhu/dt`) pada jendela 12 sampel terbaru, memproyeksikan nilai `+60 detik`, mengestimasi waktu tembus ambang (*ETA*), serta menampilkan saran tindakan kontekstual di dashboard.

## Sumber Dataset (Catatan Kejujuran Akademik)

Dataset bawaan (`ai/dataset.csv`, 1.500 sampel = 300 × 5 kelas, *seed* deterministik `20261207`) merupakan **dataset sintetis sensor MQ-2 & DHT22** yang dimodelkan mengikuti rentang & ambang fisik firmware IGNITE (`AMBANG_ASAP = 2000`, `AMBANG_SUHU_API = 50°C`) dengan *noise* Gaussian serta tumpang-tindih alami di sekitar batas ambang. Skrip `train.js` juga mendukung pelatihan ulang menggunakan data rekaman CSV Anda sendiri:

```bash
# Reproduksi training bawaan
npm run train:ai

# Atau latih ulang dengan dataset CSV rekaman sensor Anda
node ai/train.js --csv=path/ke/data_rekaman.csv
```

## Berkas Output
- `ai/train.js` — Skrip generator dataset, training, 5-fold cross-validation, dan evaluasi (pure Node.js, tanpa Python/GPU).
- `ai/dataset.csv` — 1.500 baris dataset berlabel.
- `ai/model.json` — Bobot model (`weights`, `bias`, `scaler`) yang dibaca langsung oleh `server/src/ai.js`.
- `ai/evaluasi.json` — Laporan lengkap metrik hold-out 80/20 (*accuracy, precision, recall, F1, confusion matrix 5×5*), 5-fold CV, dan perbandingan *baseline* Gaussian Naive Bayes.
