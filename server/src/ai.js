const fs = require('fs');
const path = require('path');

const BOBOT_RISIKO = {
  AMAN: 4,
  PRA_WASPADA: 42,
  ASAP_SAJA: 68,
  SUHU_SAJA: 65,
  BAHAYA: 98,
};

const AMBANG_Z_ANOMALI = 2.5;
const MIN_STD_ASAP = 45;   // ADC noise floor agar data datar tidak memicu false positive
const MIN_STD_SUHU = 0.8;  // °C noise floor
const MAX_WINDOW_MS = 60_000;
const MAX_POINTS = 60;
const OLS_POINTS = 12;
const Z_POINTS = 20;

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

function softmax(logits) {
  const maxL = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - maxL));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

/**
 * Regresi Linear OLS pada deret waktu untuk menghitung laju perubahan (/detik)
 */
function hitungSlopeOls(points, key) {
  if (points.length < 3) return 0;
  const t0 = points[0].ts;
  const spanDetik = (points[points.length - 1].ts - t0) / 1000;
  if (spanDetik < 1.0) return 0;

  let n = 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;

  for (const p of points) {
    const y = p[key];
    if (typeof y !== 'number' || !Number.isFinite(y)) continue;
    const x = (p.ts - t0) / 1000;
    n++;
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }

  if (n < 3) return 0;
  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-9) return 0;
  return (n * sumXY - sumX * sumY) / denom;
}

/**
 * Rolling Z-Score terhadap sampel sebelumnya (tanpa menyertakan titik uji)
 */
function hitungZScore(prevPoints, nilai, key, minStd) {
  if (prevPoints.length < 4 || typeof nilai !== 'number' || !Number.isFinite(nilai)) {
    return 0;
  }
  const vals = prevPoints
    .map((p) => p[key])
    .filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (vals.length < 4) return 0;

  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
  const std = Math.max(minStd, Math.sqrt(variance));
  return (nilai - mean) / std;
}

function kategoriRisiko(skor) {
  if (skor >= 80) return 'Kritis';
  if (skor >= 55) return 'Tinggi';
  if (skor >= 25) return 'Sedang';
  return 'Rendah';
}

function buatRekomendasi({ data, kelas, anomali, prediksi, ambangAsap, ambangSuhuApi }) {
  const s = data.status;

  if (s === 'BAHAYA') {
    const ketPompa = data.pompa
      ? 'pompa air sudah aktif otomatis'
      : 'pompa sedang dimatikan manual — segera aktifkan kembali bila api belum padam';
    return {
      level: 'bahaya',
      teks: `BAHAYA terkonfirmasi (asap ${data.nilaiAsap} ADC + suhu ${data.suhu}°C). Evakuasi area segera, ${ketPompa}.`,
    };
  }

  if (s === 'ASAP_SAJA') {
    if (prediksi.etaSuhuDetik !== null) {
      return {
        level: 'bahaya',
        teks: `Asap tinggi (${data.nilaiAsap} ADC) & suhu terus naik (estimasi capai ${ambangSuhuApi}°C dlm ±${prediksi.etaSuhuDetik} dtk). Segera periksa sumber api!`,
      };
    }
    return {
      level: 'waspada',
      teks: `Asap melebihi ambang (${data.nilaiAsap} ADC). Ventilasi terbuka ${data.sudutServo}° — periksa kompor/sumber asap dan pastikan suhu tetap terkendali.`,
    };
  }

  if (s === 'SUHU_SAJA') {
    if (prediksi.etaAsapDetik !== null) {
      return {
        level: 'bahaya',
        teks: `Suhu tinggi (${data.suhu}°C) & asap mulai naik (estimasi capai ${ambangAsap} ADC dlm ±${prediksi.etaAsapDetik} dtk). Segera periksa risiko penyalaan!`,
      };
    }
    return {
      level: 'waspada',
      teks: `Suhu melebihi ambang (${data.suhu}°C) tanpa asap pekat. Ventilasi terbuka ${data.sudutServo}° — periksa peralatan panas atau instalasi listrik.`,
    };
  }

  if (data.dht_ok === false) {
    return {
      level: 'waspada',
      teks: 'Sensor DHT22 gagal dibaca. Periksa kabel data GPIO 15; analisis AI sementara menggunakan nilai suhu valid terakhir.',
    };
  }

  // Kondisi status alat masih AMAN, namun AI mendeteksi peringatan dini!
  if (prediksi.etaAsapDetik !== null || prediksi.etaSuhuDetik !== null) {
    const bagian = [];
    if (prediksi.etaAsapDetik !== null) {
      bagian.push(`asap berpotensi tembus ${ambangAsap} ADC dlm ±${prediksi.etaAsapDetik} dtk`);
    }
    if (prediksi.etaSuhuDetik !== null) {
      bagian.push(`suhu berpotensi tembus ${ambangSuhuApi}°C dlm ±${prediksi.etaSuhuDetik} dtk`);
    }
    return {
      level: 'waspada',
      teks: `Peringatan dini AI: ${bagian.join(' & ')}. Periksa area dapur dan pertimbangkan buka ventilasi manual.`,
    };
  }

  if (anomali.terdeteksi) {
    return {
      level: 'waspada',
      teks: `Peringatan dini AI: ${anomali.alasan} meski ambang alarm belum terlewati. Lakukan pengecekan area segera.`,
    };
  }

  if (kelas === 'PRA_WASPADA') {
    return {
      level: 'waspada',
      teks: 'Klasifikasi ML mendeteksi fase PRA-WASPADA (nilai sensor mulai mendekati ambang). Pantau area dapur lebih dekat.',
    };
  }

  return {
    level: 'info',
    teks: 'Kondisi lingkungan stabil, tidak ada lonjakan anomali terdeteksi. Tidak diperlukan tindakan manual.',
  };
}

function buatMesinAi(opsi = {}) {
  const rootAi = opsi.aiDir || path.resolve(__dirname, '..', '..', 'ai');
  const modelPath = path.join(rootAi, 'model.json');
  const evalPath = path.join(rootAi, 'evaluasi.json');

  const model = JSON.parse(fs.readFileSync(modelPath, 'utf8'));
  let evaluasi = null;
  if (fs.existsSync(evalPath)) {
    try {
      evaluasi = JSON.parse(fs.readFileSync(evalPath, 'utf8'));
    } catch {
      evaluasi = null;
    }
  }

  const buffers = new Map();       // deviceId -> Array<{ ts, nilaiAsap, suhu, kelembapan }>
  const hasilTerakhir = new Map(); // deviceId -> hasil analisis terakhir

  function klasifikasi(fiturMap) {
    const x = model.fitur.map((f, j) => {
      const raw = fiturMap[f];
      const val = typeof raw === 'number' && Number.isFinite(raw) ? raw : model.scaler.mean[j];
      return (val - model.scaler.mean[j]) / (model.scaler.std[j] || 1);
    });

    const logits = model.weights.map((w, c) => {
      let s = model.bias[c];
      for (let j = 0; j < x.length; j++) s += w[j] * x[j];
      return s;
    });

    const probs = softmax(logits);
    let bestIdx = 0;
    const probabilitas = {};

    for (let c = 0; c < model.kelas.length; c++) {
      if (probs[c] > probs[bestIdx]) bestIdx = c;
      probabilitas[model.kelas[c]] = round1(probs[c] * 100);
    }

    return {
      kelas: model.kelas[bestIdx],
      confidence: round1(probs[bestIdx] * 100),
      probsRaw: probs,
      probabilitas,
    };
  }

  function analisis(deviceId, ts, data, info = null) {
    const ambangAsap = Number(info?.ambang_asap ?? 2000);
    const ambangSuhuApi = Number(info?.ambang_suhu_api ?? 50);

    let buf = buffers.get(deviceId);
    if (!buf) {
      buf = [];
      buffers.set(deviceId, buf);
    }

    // Potong titik di luar jendela 60 detik
    const batas = ts - MAX_WINDOW_MS;
    while (buf.length > 0 && buf[0].ts < batas) {
      buf.shift();
    }

    // 1. Hitung Rolling Z-Score TERHADAP baseline historis sebelum titik terbaru
    //    Saat status AMAN, gunakan hanya titik AMAN terbaru bila cukup (>= 4) agar
    //    lonjakan episode BAHAYA sebelumnya tidak menumpulkan sensitivitas pasca-pemulihan.
    const recentPrev = buf.slice(-Z_POINTS);
    const prevAman =
      data.status === 'AMAN' ? recentPrev.filter((p) => p.status === 'AMAN') : recentPrev;
    const baseline = prevAman.length >= 4 ? prevAman : recentPrev;

    const zAsap = round2(hitungZScore(baseline, data.nilaiAsap, 'nilaiAsap', MIN_STD_ASAP));
    const zSuhu = round2(
      data.dht_ok === false ? 0 : hitungZScore(baseline, data.suhu, 'suhu', MIN_STD_SUHU)
    );

    const anomaliAsap = zAsap >= AMBANG_Z_ANOMALI;
    const anomaliSuhu = zSuhu >= AMBANG_Z_ANOMALI;
    const anomaliTerdeteksi = anomaliAsap || anomaliSuhu;

    let alasanAnomali = 'Normal';
    if (anomaliAsap && anomaliSuhu) {
      alasanAnomali = `Lonjakan asap (Z=${zAsap}) & suhu (Z=${zSuhu}) bersamaan`;
    } else if (anomaliAsap) {
      alasanAnomali = `Lonjakan asap mendadak (Z=${zAsap})`;
    } else if (anomaliSuhu) {
      alasanAnomali = `Kenaikan suhu mendadak (Z=${zSuhu})`;
    }

    const anomali = {
      terdeteksi: anomaliTerdeteksi,
      z_asap: zAsap,
      z_suhu: zSuhu,
      ambang_z: AMBANG_Z_ANOMALI,
      alasan: alasanAnomali,
    };

    // Tambahkan titik terbaru ke buffer untuk OLS & analisis berikutnya
    buf.push({
      ts,
      nilaiAsap: data.nilaiAsap,
      suhu: data.suhu,
      kelembapan: data.kelembapan,
      status: data.status,
    });
    if (buf.length > MAX_POINTS) {
      buf.shift();
    }

    // 2. Prediksi Tren 60 Detik (Regresi Linear OLS pada jendela terbaru agar responsif)
    const olsWindow = buf.slice(-OLS_POINTS);
    const lajuAsapRaw = hitungSlopeOls(olsWindow, 'nilaiAsap');
    const lajuSuhuRaw = data.dht_ok === false ? 0 : hitungSlopeOls(olsWindow, 'suhu');
    const lajuAsap = round1(lajuAsapRaw);
    const lajuSuhu = round2(lajuSuhuRaw);

    const asap60d = Math.round(clamp(data.nilaiAsap + lajuAsapRaw * 60, 0, 4095));
    const suhu60d = round1(clamp(data.suhu + lajuSuhuRaw * 60, -40, 100));

    const arahAsap = lajuAsapRaw >= 5 ? 'naik' : lajuAsapRaw <= -5 ? 'turun' : 'stabil';
    const arahSuhu = lajuSuhuRaw >= 0.08 ? 'naik' : lajuSuhuRaw <= -0.08 ? 'turun' : 'stabil';

    let etaAsapDetik = null;
    if (data.nilaiAsap < ambangAsap && lajuAsapRaw >= 8) {
      const eta = Math.ceil((ambangAsap - data.nilaiAsap) / lajuAsapRaw);
      if (eta > 0 && eta <= 600) etaAsapDetik = eta;
    }

    let etaSuhuDetik = null;
    if (data.dht_ok !== false && data.suhu < ambangSuhuApi && lajuSuhuRaw >= 0.15) {
      const eta = Math.ceil((ambangSuhuApi - data.suhu) / lajuSuhuRaw);
      if (eta > 0 && eta <= 600) etaSuhuDetik = eta;
    }

    const prediksi = {
      horizon_detik: 60,
      laju_asap_per_detik: lajuAsap,
      laju_suhu_per_detik: lajuSuhu,
      asap_60d: asap60d,
      suhu_60d: suhu60d,
      arah_asap: arahAsap,
      arah_suhu: arahSuhu,
      eta_asap_detik: etaAsapDetik,
      eta_suhu_detik: etaSuhuDetik,
    };

    // 3. Klasifikasi Multi-Kelas Machine Learning (Softmax Logistic Regression)
    const klf = klasifikasi({
      nilaiAsap: data.nilaiAsap,
      suhu: data.suhu,
      kelembapan: data.kelembapan,
      lajuAsap: lajuAsapRaw,
      lajuSuhu: lajuSuhuRaw,
    });

    // 4. Skor Risiko Kebakaran (0–100%)
    let skorRaw = 0;
    for (let c = 0; c < model.kelas.length; c++) {
      const bobot = BOBOT_RISIKO[model.kelas[c]] ?? 0;
      skorRaw += klf.probsRaw[c] * bobot;
    }
    if (anomaliTerdeteksi) skorRaw += 12;
    const skorRisiko = Math.round(clamp(skorRaw, 0, 100));

    // 5. Rekomendasi Keputusan Kontekstual
    const rekomendasi = buatRekomendasi({
      data,
      kelas: klf.kelas,
      anomali,
      prediksi: {
        etaAsapDetik,
        etaSuhuDetik,
      },
      ambangAsap,
      ambangSuhuApi,
    });

    const hasil = {
      ts,
      sampel_buffer: buf.length,
      maks_buffer: MAX_POINTS,
      kelas: klf.kelas,
      confidence: klf.confidence,
      probabilitas: klf.probabilitas,
      skor_risiko: skorRisiko,
      kategori_risiko: kategoriRisiko(skorRisiko),
      anomali,
      prediksi,
      rekomendasi,
    };

    hasilTerakhir.set(deviceId, hasil);
    return hasil;
  }

  function getTerakhir(deviceId) {
    return hasilTerakhir.get(deviceId) || null;
  }

  function getRingkasanModel() {
    return {
      versi: model.versi,
      algoritma: model.algoritma,
      fitur: model.fitur,
      kelas: model.kelas,
      sumber_data: model.sumber_data,
      evaluasi: model.ringkasan_evaluasi,
    };
  }

  function getDetailEvaluasi() {
    return {
      model: getRingkasanModel(),
      evaluasi,
    };
  }

  return {
    analisis,
    getTerakhir,
    getRingkasanModel,
    getDetailEvaluasi,
  };
}

module.exports = { buatMesinAi };
