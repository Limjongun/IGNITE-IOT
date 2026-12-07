#!/usr/bin/env node
/**
 * IGNITE — Skrip Training & Evaluasi Model Machine Learning Ringan (Pure Node.js)
 *
 * Melatih model klasifikasi multi-kelas **Multinomial Logistic Regression (Softmax + L2)**
 * dan membandingkannya dengan baseline **Gaussian Naive Bayes** pada 5 fitur telemetri:
 *   1. nilaiAsap  (ADC 0 - 4095, MQ-2)
 *   2. suhu       (°C, DHT22)
 *   3. kelembapan (%RH, DHT22)
 *   4. lajuAsap   (d(nilaiAsap)/dt, ADC/detik)
 *   5. lajuSuhu   (d(suhu)/dt, °C/detik)
 *
 * 5 Kelas target:
 *   - AMAN         : kondisi normal stabil
 *   - PRA_WASPADA  : peringatan dini (masih di bawah ambang 2000 ADC / 50°C, tetapi mulai naik / tinggi)
 *   - ASAP_SAJA    : asap >= 2000 ADC, suhu < 50°C
 *   - SUHU_SAJA    : suhu >= 50°C, asap < 2000 ADC
 *   - BAHAYA       : asap >= 2000 ADC dan suhu >= 50°C
 *
 * Output:
 *   - ai/dataset.csv   : 1.500 sampel berlabel (atau baca dari --csv=<file>)
 *   - ai/model.json    : bobot Softmax Logistic Regression + parameter standardisasi Z-score
 *   - ai/evaluasi.json : akurasi, precision, recall, F1, confusion matrix (80/20 + 5-fold CV)
 *
 * Pemakaian:
 *   node ai/train.js
 *   node ai/train.js --csv=path/ke/dataset_sendiri.csv
 */

const fs = require('fs');
const path = require('path');

const SEED = 20261207;
const FEATURES = ['nilaiAsap', 'suhu', 'kelembapan', 'lajuAsap', 'lajuSuhu'];
const CLASSES = ['AMAN', 'PRA_WASPADA', 'ASAP_SAJA', 'SUHU_SAJA', 'BAHAYA'];

// ==================== PRNG Deterministik (Mulberry32) ====================
function buatPrng(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buatNormal(rand) {
  return function randn(mean = 0, std = 1) {
    const u1 = Math.max(1e-12, rand());
    const u2 = rand();
    const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return mean + z * std;
  };
}

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const round2 = (v) => Math.round(v * 100) / 100;
const round4 = (v) => Math.round(v * 10000) / 10000;

// ==================== Generator Dataset Sensor Sintetis Realistis ====================
function generateDataset(perKelas = 300, seed = SEED) {
  const rand = buatPrng(seed);
  const randn = buatNormal(rand);
  const rows = [];

  for (let i = 0; i < perKelas; i++) {
    // 1. AMAN — kondisi ruangan/dapur normal (termasuk sedikit variasi aktivitas biasa)
    rows.push({
      nilaiAsap: Math.round(clamp(randn(560, 260), 50, 1280)),
      suhu: round2(clamp(randn(29.5, 3.6), 19, 39.5)),
      kelembapan: round2(clamp(randn(58, 9), 34, 85)),
      lajuAsap: round2(clamp(randn(0, 6), -25, 18)),
      lajuSuhu: round2(clamp(randn(0, 0.1), -0.4, 0.32)),
      label: 'AMAN',
    });

    // 2. PRA_WASPADA — peringatan dini sebelum menyentuh ambang keras (2000 ADC / 50°C)
    const sub = rand();
    if (sub < 0.45) {
      // Asap meningkat menuju ambang 2000
      rows.push({
        nilaiAsap: Math.round(clamp(randn(1560, 260), 950, 2060)),
        suhu: round2(clamp(randn(34.5, 4.2), 24, 46)),
        kelembapan: round2(clamp(randn(48, 8), 28, 72)),
        lajuAsap: round2(clamp(randn(32, 16), 2, 95)),
        lajuSuhu: round2(clamp(randn(0.18, 0.18), -0.2, 0.8)),
        label: 'PRA_WASPADA',
      });
    } else if (sub < 0.8) {
      // Suhu menghangat menuju ambang 50°C
      rows.push({
        nilaiAsap: Math.round(clamp(randn(820, 320), 200, 1650)),
        suhu: round2(clamp(randn(43.8, 3.3), 36, 50.8)),
        kelembapan: round2(clamp(randn(39, 7), 22, 60)),
        lajuAsap: round2(clamp(randn(6, 10), -12, 38)),
        lajuSuhu: round2(clamp(randn(0.55, 0.28), 0.05, 1.5)),
        label: 'PRA_WASPADA',
      });
    } else {
      // Keduanya mulai naik bersamaan (fase awal penyalaan)
      rows.push({
        nilaiAsap: Math.round(clamp(randn(1480, 240), 1000, 1990)),
        suhu: round2(clamp(randn(42.5, 3.2), 36, 49.5)),
        kelembapan: round2(clamp(randn(41, 7), 24, 60)),
        lajuAsap: round2(clamp(randn(42, 18), 10, 110)),
        lajuSuhu: round2(clamp(randn(0.6, 0.25), 0.15, 1.4)),
        label: 'PRA_WASPADA',
      });
    }

    // 3. ASAP_SAJA — asap >= 2000 ADC, suhu < 50°C (mis. asap masakan tebal / kebocoran gas)
    rows.push({
      nilaiAsap: Math.round(clamp(randn(2750, 470), 1920, 4050)),
      suhu: round2(clamp(randn(33.5, 5.8), 21, 50.5)),
      kelembapan: round2(clamp(randn(47, 9), 26, 76)),
      lajuAsap: round2(clamp(randn(24, 34), -60, 140)),
      lajuSuhu: round2(clamp(randn(0.05, 0.2), -0.5, 0.7)),
      label: 'ASAP_SAJA',
    });

    // 4. SUHU_SAJA — suhu >= 50°C, asap < 2000 ADC (mis. panas ruangan/oven ekstrem tanpa asap)
    rows.push({
      nilaiAsap: Math.round(clamp(randn(760, 390), 100, 2060)),
      suhu: round2(clamp(randn(58.5, 6.2), 48.8, 78)),
      kelembapan: round2(clamp(randn(31, 8), 12, 55)),
      lajuAsap: round2(clamp(randn(2, 12), -30, 40)),
      lajuSuhu: round2(clamp(randn(0.35, 0.4), -0.6, 1.6)),
      label: 'SUHU_SAJA',
    });

    // 5. BAHAYA — asap >= 2000 ADC DAN suhu >= 50°C (indikasi kuat kebakaran)
    rows.push({
      nilaiAsap: Math.round(clamp(randn(3120, 510), 1960, 4095)),
      suhu: round2(clamp(randn(63.5, 7.8), 49.2, 80)),
      kelembapan: round2(clamp(randn(24, 7), 8, 46)),
      lajuAsap: round2(clamp(randn(48, 42), -40, 180)),
      lajuSuhu: round2(clamp(randn(0.75, 0.52), -0.4, 2.4)),
      label: 'BAHAYA',
    });
  }

  return rows;
}

function bacaDatasetCsv(csvPath) {
  const teks = fs.readFileSync(csvPath, 'utf8').trim();
  const lines = teks.split(/\r?\n/);
  const header = lines[0].split(',').map((h) => h.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const cols = lines[i].split(',').map((c) => c.trim());
    const obj = {};
    header.forEach((h, idx) => {
      obj[h] = h === 'label' ? cols[idx] : Number(cols[idx]);
    });
    if (CLASSES.includes(obj.label) && FEATURES.every((f) => Number.isFinite(obj[f]))) {
      rows.push(obj);
    }
  }
  return rows;
}

function tulisDatasetCsv(rows, csvPath) {
  const header = [...FEATURES, 'label'].join(',');
  const body = rows.map((r) => [...FEATURES.map((f) => r[f]), r.label].join(','));
  fs.writeFileSync(csvPath, [header, ...body].join('\n') + '\n', 'utf8');
}

// ==================== Utilitas Split & Standardisasi ====================
function shuffleInPlace(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function stratifiedSplit(rows, testRatio = 0.2, seed = SEED + 1) {
  const rand = buatPrng(seed);
  const train = [];
  const test = [];
  for (const cls of CLASSES) {
    const bucket = shuffleInPlace(rows.filter((r) => r.label === cls), rand);
    const nTest = Math.max(1, Math.round(bucket.length * testRatio));
    test.push(...bucket.slice(0, nTest));
    train.push(...bucket.slice(nTest));
  }
  return {
    train: shuffleInPlace(train, rand),
    test: shuffleInPlace(test, rand),
  };
}

function buatStratifiedFolds(rows, k = 5, seed = SEED + 2) {
  const rand = buatPrng(seed);
  const folds = Array.from({ length: k }, () => []);
  for (const cls of CLASSES) {
    const bucket = shuffleInPlace(rows.filter((r) => r.label === cls), rand);
    bucket.forEach((r, idx) => folds[idx % k].push(r));
  }
  return folds;
}

function fitScaler(rows) {
  const n = rows.length;
  const mean = FEATURES.map((f) => rows.reduce((acc, r) => acc + r[f], 0) / n);
  const std = FEATURES.map((f, j) => {
    const v = rows.reduce((acc, r) => acc + (r[f] - mean[j]) ** 2, 0) / n;
    return Math.sqrt(v) || 1;
  });
  return { mean, std };
}

function transformX(rows, scaler) {
  return rows.map((r) => FEATURES.map((f, j) => (r[f] - scaler.mean[j]) / scaler.std[j]));
}

function softmax(logits) {
  const maxL = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - maxL));
  const sum = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / sum);
}

// ==================== Model 1: Multinomial Logistic Regression (Softmax + L2) ====================
function trainLogisticRegression(trainRows, { epochs = 650, lr = 0.35, l2 = 0.005 } = {}) {
  const scaler = fitScaler(trainRows);
  const X = transformX(trainRows, scaler);
  const y = trainRows.map((r) => CLASSES.indexOf(r.label));
  const n = X.length;
  const d = FEATURES.length;
  const K = CLASSES.length;

  const weights = Array.from({ length: K }, () => Array(d).fill(0));
  const bias = Array(K).fill(0);

  let finalLoss = 0;
  for (let ep = 0; ep < epochs; ep++) {
    const gradW = Array.from({ length: K }, () => Array(d).fill(0));
    const gradB = Array(K).fill(0);
    let loss = 0;

    for (let i = 0; i < n; i++) {
      const xi = X[i];
      const logits = Array(K);
      for (let c = 0; c < K; c++) {
        let s = bias[c];
        for (let j = 0; j < d; j++) s += weights[c][j] * xi[j];
        logits[c] = s;
      }
      const probs = softmax(logits);
      loss -= Math.log(Math.max(1e-12, probs[y[i]]));

      for (let c = 0; c < K; c++) {
        const diff = probs[c] - (c === y[i] ? 1 : 0);
        gradB[c] += diff;
        for (let j = 0; j < d; j++) gradW[c][j] += diff * xi[j];
      }
    }

    let reg = 0;
    for (let c = 0; c < K; c++) {
      bias[c] -= (lr * gradB[c]) / n;
      for (let j = 0; j < d; j++) {
        reg += weights[c][j] ** 2;
        weights[c][j] -= lr * (gradW[c][j] / n + l2 * weights[c][j]);
      }
    }
    finalLoss = loss / n + 0.5 * l2 * reg;
  }

  return {
    algoritma: 'Multinomial Logistic Regression (Softmax + L2)',
    scaler,
    weights,
    bias,
    hyperparams: { epochs, lr, l2 },
    train_loss: round4(finalLoss),
  };
}

function predictLogistic(model, row) {
  const x = FEATURES.map((f, j) => (row[f] - model.scaler.mean[j]) / model.scaler.std[j]);
  const logits = model.weights.map((w, c) => {
    let s = model.bias[c];
    for (let j = 0; j < x.length; j++) s += w[j] * x[j];
    return s;
  });
  const probs = softmax(logits);
  let best = 0;
  for (let c = 1; c < probs.length; c++) {
    if (probs[c] > probs[best]) best = c;
  }
  return { label: CLASSES[best], probs };
}

// ==================== Model 2 (Baseline): Gaussian Naive Bayes ====================
function trainGaussianNB(trainRows) {
  const n = trainRows.length;
  const d = FEATURES.length;
  const stats = CLASSES.map((cls) => {
    const sub = trainRows.filter((r) => r.label === cls);
    const prior = Math.log(sub.length / n);
    const mean = Array(d).fill(0);
    const variance = Array(d).fill(1);
    for (let j = 0; j < d; j++) {
      const f = FEATURES[j];
      const m = sub.reduce((acc, r) => acc + r[f], 0) / sub.length;
      const v = sub.reduce((acc, r) => acc + (r[f] - m) ** 2, 0) / sub.length + 1e-4;
      mean[j] = m;
      variance[j] = v;
    }
    return { cls, prior, mean, variance };
  });
  return { stats };
}

function predictGaussianNB(nb, row) {
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let c = 0; c < nb.stats.length; c++) {
    const s = nb.stats[c];
    let logProb = s.prior;
    for (let j = 0; j < FEATURES.length; j++) {
      const x = row[FEATURES[j]];
      logProb += -0.5 * Math.log(2 * Math.PI * s.variance[j]) - ((x - s.mean[j]) ** 2) / (2 * s.variance[j]);
    }
    if (logProb > bestScore) {
      bestScore = logProb;
      bestIdx = c;
    }
  }
  return { label: CLASSES[bestIdx] };
}

// ==================== Metrik Evaluasi ====================
function evaluasiPrediksi(rows, predictFn) {
  const K = CLASSES.length;
  const cm = Array.from({ length: K }, () => Array(K).fill(0));
  let benar = 0;

  for (const r of rows) {
    const aktual = CLASSES.indexOf(r.label);
    const pred = CLASSES.indexOf(predictFn(r).label);
    cm[aktual][pred]++;
    if (aktual === pred) benar++;
  }

  const perKelas = {};
  let sumP = 0;
  let sumR = 0;
  let sumF1 = 0;

  for (let c = 0; c < K; c++) {
    const tp = cm[c][c];
    const fp = cm.reduce((acc, row, i) => acc + (i === c ? 0 : row[c]), 0);
    const fn = cm[c].reduce((acc, v, j) => acc + (j === c ? 0 : v), 0);
    const support = tp + fn;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    perKelas[CLASSES[c]] = {
      precision: round4(precision),
      recall: round4(recall),
      f1: round4(f1),
      support,
    };
    sumP += precision;
    sumR += recall;
    sumF1 += f1;
  }

  return {
    total: rows.length,
    benar,
    accuracy: round4(benar / rows.length),
    macro_precision: round4(sumP / K),
    macro_recall: round4(sumR / K),
    macro_f1: round4(sumF1 / K),
    per_kelas: perKelas,
    confusion_matrix: cm,
  };
}

// ==================== Main ====================
function main() {
  const aiDir = __dirname;
  const csvArg = process.argv.find((a) => a.startsWith('--csv='));
  const customCsv = csvArg ? path.resolve(csvArg.slice('--csv='.length)) : null;

  let rows;
  let sumberData;
  const datasetPath = path.join(aiDir, 'dataset.csv');

  if (customCsv) {
    rows = bacaDatasetCsv(customCsv);
    sumberData = `custom_csv:${path.basename(customCsv)}`;
    console.log(`[AI] Memuat ${rows.length} baris dari ${customCsv}`);
  } else {
    rows = generateDataset(300, SEED);
    tulisDatasetCsv(rows, datasetPath);
    sumberData = 'sintetis_sensor_mq2_dht22_terkalibrasi_ambang';
    console.log(`[AI] Membuat dataset sintetis: ${rows.length} sampel (${CLASSES.length} kelas x 300) -> ai/dataset.csv`);
  }

  // 1. Stratified 80/20 hold-out split
  const { train, test } = stratifiedSplit(rows, 0.2, SEED + 1);
  const modelLogReg = trainLogisticRegression(train);
  const evalLogReg = evaluasiPrediksi(test, (r) => predictLogistic(modelLogReg, r));

  // Baseline Gaussian Naive Bayes
  const modelNB = trainGaussianNB(train);
  const evalNB = evaluasiPrediksi(test, (r) => predictGaussianNB(modelNB, r));

  // 2. Stratified 5-Fold Cross-Validation
  const folds = buatStratifiedFolds(rows, 5, SEED + 2);
  const cvAcc = [];
  const cvF1 = [];
  for (let f = 0; f < 5; f++) {
    const valSet = folds[f];
    const trSet = folds.flatMap((fold, idx) => (idx === f ? [] : fold));
    const m = trainLogisticRegression(trSet);
    const ev = evaluasiPrediksi(valSet, (r) => predictLogistic(m, r));
    cvAcc.push(ev.accuracy);
    cvF1.push(ev.macro_f1);
  }
  const meanAcc = cvAcc.reduce((a, b) => a + b, 0) / cvAcc.length;
  const stdAcc = Math.sqrt(cvAcc.reduce((a, b) => a + (b - meanAcc) ** 2, 0) / cvAcc.length);
  const meanF1 = cvF1.reduce((a, b) => a + b, 0) / cvF1.length;

  // 3. Simpan model produksi (dilatih pada split train 80% agar evaluasi hold-out benar-benar jujur)
  const modelOut = {
    versi: '1.0.0',
    algoritma: modelLogReg.algoritma,
    fitur: FEATURES,
    kelas: CLASSES,
    sumber_data: sumberData,
    seed: SEED,
    dilatih_pada: new Date().toISOString(),
    hyperparams: modelLogReg.hyperparams,
    train_loss: modelLogReg.train_loss,
    scaler: {
      mean: modelLogReg.scaler.mean.map((v) => round4(v)),
      std: modelLogReg.scaler.std.map((v) => round4(v)),
    },
    weights: modelLogReg.weights.map((row) => row.map((v) => round4(v))),
    bias: modelLogReg.bias.map((v) => round4(v)),
    ringkasan_evaluasi: {
      holdout_accuracy: evalLogReg.accuracy,
      holdout_macro_f1: evalLogReg.macro_f1,
      cv5_mean_accuracy: round4(meanAcc),
      cv5_std_accuracy: round4(stdAcc),
      cv5_mean_macro_f1: round4(meanF1),
      jumlah_train: train.length,
      jumlah_test: test.length,
    },
  };

  const evaluasiOut = {
    versi: '1.0.0',
    sumber_data: sumberData,
    seed: SEED,
    total_sampel: rows.length,
    split: { train: train.length, test: test.length, rasio: '80/20 stratified' },
    kelas: CLASSES,
    fitur: FEATURES,
    model_utama: {
      nama: modelLogReg.algoritma,
      train_loss: modelLogReg.train_loss,
      holdout: evalLogReg,
      cross_validation_5fold: {
        fold_accuracy: cvAcc,
        fold_macro_f1: cvF1,
        mean_accuracy: round4(meanAcc),
        std_accuracy: round4(stdAcc),
        mean_macro_f1: round4(meanF1),
      },
    },
    perbandingan_baseline: {
      nama: 'Gaussian Naive Bayes',
      holdout_accuracy: evalNB.accuracy,
      holdout_macro_precision: evalNB.macro_precision,
      holdout_macro_recall: evalNB.macro_recall,
      holdout_macro_f1: evalNB.macro_f1,
    },
  };

  fs.writeFileSync(path.join(aiDir, 'model.json'), JSON.stringify(modelOut, null, 2) + '\n', 'utf8');
  fs.writeFileSync(
    path.join(aiDir, 'evaluasi.json'),
    JSON.stringify(evaluasiOut, null, 2) + '\n',
    'utf8'
  );

  console.log('\n=== Hasil Evaluasi Model IGNITE AI ===');
  console.log(
    `  Softmax Logistic Regression (Hold-out 20%): Acc = ${(evalLogReg.accuracy * 100).toFixed(2)}% | Macro-F1 = ${(evalLogReg.macro_f1 * 100).toFixed(2)}%`
  );
  console.log(
    `  Softmax Logistic Regression (5-Fold CV)   : Acc = ${(meanAcc * 100).toFixed(2)}% ± ${(stdAcc * 100).toFixed(2)}% | Macro-F1 = ${(meanF1 * 100).toFixed(2)}%`
  );
  console.log(
    `  Baseline Gaussian Naive Bayes (Hold-out)  : Acc = ${(evalNB.accuracy * 100).toFixed(2)}% | Macro-F1 = ${(evalNB.macro_f1 * 100).toFixed(2)}%`
  );
  console.log('\n  Confusion Matrix (baris = aktual, kolom = prediksi):');
  console.log('  Kelas        :', CLASSES.map((c) => c.padEnd(11)).join(' '));
  evalLogReg.confusion_matrix.forEach((row, i) => {
    console.log(
      `  ${CLASSES[i].padEnd(12)} :`,
      row.map((v) => String(v).padEnd(11)).join(' ')
    );
  });
  console.log('\n[AI] Tersimpan: ai/model.json & ai/evaluasi.json');
}

main();
