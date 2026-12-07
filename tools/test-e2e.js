#!/usr/bin/env node
/**
 * Pengujian Otomatis End-to-End IGNITE Dashboard (v1.2.0)
 * Selaras dengan sketch ESP32: AMAN | ASAP_SAJA | SUHU_SAJA | BAHAYA,
 * AMBANG_ASAP = 2000, AMBANG_SUHU_API = 50.0, SERVO_TUTUP = 0, SERVO_BUKA = 90,
 * pompa otomatis aktif saat BAHAYA, buzzer sirene hanya berbunyi saat BAHAYA.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buatBrokerLokal } = require('./broker-lokal');
const { buatSimulator } = require('./simulasi');
const { buatServer } = require('../server/src/index');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tungguKondisi(fn, timeoutMs = 4000, intervalMs = 60) {
  const mulai = Date.now();
  while (Date.now() - mulai < timeoutMs) {
    const res = await fn();
    if (res) return res;
    await sleep(intervalMs);
  }
  throw new Error(`Timeout menunggu kondisi (${timeoutMs} ms)`);
}

async function fetchJson(url, opts) {
  const res = await fetch(url, opts);
  const body = await res.json();
  return { status: res.status, body };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ignite-e2e-'));
  const dbPath = path.join(tmpDir, 'ignite-test.db');
  const prefix = 'ignite/test99';

  const broker = buatBrokerLokal({ port: 0, host: '127.0.0.1' });
  const brokerPort = await broker.mulai();
  const mqttUrl = `mqtt://127.0.0.1:${brokerPort}`;

  let serverInstance = buatServer({
    port: 0,
    mqttUrl,
    mqttPrefix: prefix,
    dbPath,
    staleMs: 1200,
    watchdogIntervalMs: 200,
    ackTimeoutMs: 1200,
  });
  let serverPort = await serverInstance.mulai();
  let baseUrl = `http://127.0.0.1:${serverPort}`;

  const sim = buatSimulator({
    broker: mqttUrl,
    prefix,
    skenario: 'aman',
    jitter: false,
    intervalMs: 400,
    keepalive: 2,
  });

  const hasil = [];
  async function uji(nama, fn) {
    try {
      await fn();
      hasil.push({ nama, ok: true });
      console.log(`  [PASS] ${nama}`);
    } catch (err) {
      hasil.push({ nama, ok: false, err });
      console.error(`  [FAIL] ${nama} -> ${err.message}`);
    }
  }

  try {
    console.log('\n=== Menjalankan Pengujian E2E IGNITE Dashboard (v1.2.0) ===\n');

    // Skenario 1: Normal (AMAN)
    await uji('Skenario 1: AMAN (servo 0°, pompa mati, alarm siaga, log Sistem Diaktifkan)', async () => {
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        const dev = body.perangkat[0];
        return dev?.online && dev?.telemetri?.status === 'AMAN' && dev?.info ? body : null;
      });
      const dev = snap.perangkat[0];
      assert.strictEqual(dev.online, true);
      assert.strictEqual(dev.telemetri.status, 'AMAN');
      assert.strictEqual(dev.telemetri.alarm, 'siaga');
      assert.strictEqual(dev.telemetri.sudutServo, 0);
      assert.strictEqual(dev.telemetri.pompa, false);
      assert.strictEqual(dev.info.ambang_asap, 2000);
      assert.strictEqual(dev.info.ambang_suhu_api, 50);
      assert.strictEqual(dev.info.servo_buka, 90);
      assert.ok(snap.kejadian.some((k) => k.judul === 'Sistem Diaktifkan'));
    });

    // Skenario 2: ASAP_SAJA (asap >= 2000, suhu < 50°C)
    await uji('Skenario 2: ASAP_SAJA (servo 90°, pompa mati, alarm siaga, log Asap Terdeteksi)', async () => {
      sim.terapkanSkenario('asap_saja', { jitter: false });
      sim.publishTelemetri();
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.status === 'ASAP_SAJA' ? body : null;
      });
      const tel = snap.perangkat[0].telemetri;
      assert.strictEqual(tel.sudutServo, 90);
      assert.strictEqual(tel.pompa, false);
      assert.strictEqual(tel.alarm, 'siaga');
      assert.ok(snap.kejadian.some((k) => k.judul === 'Asap Terdeteksi' && k.level === 'waspada'));

      // Senyapkan alarm saat ASAP_SAJA ditolak karena buzzer hanya bunyi saat BAHAYA
      const resMuteReject = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'alarm', nilai: 'senyap' }),
      });
      assert.strictEqual(resMuteReject.status, 409);
    });

    // Skenario 3: SUHU_SAJA (suhu >= 50°C, asap < 2000)
    await uji('Skenario 3: SUHU_SAJA (suhu 56°C tanpa asap -> WASPADA, servo 90°, pompa mati)', async () => {
      sim.terapkanSkenario('suhu_saja', { jitter: false });
      sim.publishTelemetri();
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.status === 'SUHU_SAJA' ? body : null;
      });
      const tel = snap.perangkat[0].telemetri;
      assert.strictEqual(tel.sudutServo, 90);
      assert.strictEqual(tel.pompa, false);
      assert.strictEqual(tel.alarm, 'siaga');
      assert.ok(snap.kejadian.some((k) => k.judul === 'Suhu Tinggi' && k.level === 'waspada'));
    });

    // Skenario 4 & 6: BAHAYA (asap >= 2000 DAN suhu >= 50°C) -> pompa otomatis ON, alarm aktif, senyap & aktifkan ulang
    await uji('Skenario 4 & 6: BAHAYA (pompa otomatis AKTIF, servo 90°, alarm aktif -> senyap -> aktif)', async () => {
      sim.terapkanSkenario('bahaya', { jitter: false });
      sim.publishTelemetri();
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.status === 'BAHAYA' ? body : null;
      });
      const tel = snap.perangkat[0].telemetri;
      assert.strictEqual(tel.sudutServo, 90);
      assert.strictEqual(tel.pompa, true);
      assert.strictEqual(tel.mode_pompa, 'otomatis');
      assert.strictEqual(tel.alarm, 'aktif');
      assert.ok(
        snap.kejadian.some((k) => k.judul === 'Bahaya: Asap + Suhu Tinggi' && k.level === 'bahaya')
      );

      // Senyapkan sirene saat BAHAYA
      const resMute = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'alarm', nilai: 'senyap' }),
      });
      assert.strictEqual(resMute.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.alarm === 'senyap';
      });

      // Aktifkan sirene kembali
      const resUnmute = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'alarm', nilai: 'aktifkan' }),
      });
      assert.strictEqual(resUnmute.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.alarm === 'aktif';
      });
    });

    // Skenario 7: Tutup / ubah ventilasi ke otomatis saat BAHAYA -> Ditolak 409 & tetap 90°
    await uji('Skenario 7: Ventilasi otomatis saat BAHAYA ditolak (HTTP 409) & tetap 90°', async () => {
      const resTolak = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'ventilasi', nilai: 'otomatis' }),
      });
      assert.strictEqual(resTolak.status, 409);
      assert.strictEqual(resTolak.body.ok, false);
      assert.match(resTolak.body.pesan, /BAHAYA/i);

      const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
      assert.strictEqual(body.perangkat[0].telemetri.sudutServo, 90);
    });

    // Skenario 5: Kembali normal (AMAN) + Kontrol Pompa & Ventilasi Manual
    await uji('Skenario 5: Kembali AMAN (pompa otomatis mati, servo 0°) & kontrol manual OK', async () => {
      sim.terapkanSkenario('aman', { jitter: false });
      sim.publishTelemetri();
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.status === 'AMAN' ? body : null;
      });
      assert.strictEqual(snap.perangkat[0].telemetri.sudutServo, 0);
      assert.strictEqual(snap.perangkat[0].telemetri.pompa, false);
      assert.ok(snap.kejadian.some((k) => k.judul === 'Kondisi Kembali Aman'));

      // Pompa manual ON -> OFF
      const resOn = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'pompa', nilai: 'nyala' }),
      });
      assert.strictEqual(resOn.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.pompa === true && body.perangkat[0]?.telemetri?.mode_pompa === 'manual';
      });

      const resOff = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'pompa', nilai: 'mati' }),
      });
      assert.strictEqual(resOff.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.pompa === false;
      });

      // Ventilasi manual buka (90°) -> otomatis (0°)
      const rBuka = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'ventilasi', nilai: 'buka' }),
      });
      assert.strictEqual(rBuka.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.sudutServo === 90 && body.perangkat[0]?.telemetri?.mode_ventilasi === 'manual';
      });

      const rAuto = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'ventilasi', nilai: 'otomatis' }),
      });
      assert.strictEqual(rAuto.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.sudutServo === 0 && body.perangkat[0]?.telemetri?.mode_ventilasi === 'otomatis';
      });
    });

    // Skenario 10: Payload rusak diabaikan tanpa error
    await uji('Skenario 10: Payload rusak {"nilaiAsap":"abc"} diabaikan dengan aman', async () => {
      sim.publishPayloadRusak();
      await sleep(300);
      const { status, body } = await fetchJson(`${baseUrl}/api/snapshot`);
      assert.strictEqual(status, 200);
      assert.strictEqual(typeof body.perangkat[0].telemetri.nilaiAsap, 'number');
    });

    // Uji REST API Riwayat, Telemetri Historis, Filter, Paginasi, CSV, & File Statis UI
    await uji('API Riwayat (filter & paginasi), Telemetri Historis, CSV, & Aset Frontend', async () => {
      const { status: sKej, body: bKej } = await fetchJson(`${baseUrl}/api/kejadian?limit=2`);
      assert.strictEqual(sKej, 200);
      assert.strictEqual(bKej.items.length, 2);
      assert.strictEqual(bKej.has_more, true);

      const { body: bBahaya } = await fetchJson(`${baseUrl}/api/kejadian?level=bahaya`);
      assert.ok(bBahaya.items.length >= 1);
      assert.ok(bBahaya.items.every((x) => x.level === 'bahaya'));

      const { status: sTel, body: bTel } = await fetchJson(`${baseUrl}/api/telemetri?menit=60`);
      assert.strictEqual(sTel, 200);
      assert.ok(bTel.items.length >= 1);
      assert.strictEqual(typeof bTel.items[0].nilaiAsap, 'number');
      assert.ok('kelembapan' in bTel.items[0]);

      const resCsv = await fetch(`${baseUrl}/api/kejadian.csv`);
      assert.strictEqual(resCsv.status, 200);
      const csvText = await resCsv.text();
      assert.ok(csvText.includes('ID,Waktu (ISO),Timestamp,Perangkat,Jenis,Level,Judul,Detail'));
      assert.ok(csvText.includes('Asap Terdeteksi'));

      for (const p of [
        '/',
        '/riwayat.html',
        '/css/tokens.css',
        '/css/style.css',
        '/js/waktu.js',
        '/js/gauge.js',
        '/js/kontrol.js',
        '/js/app.js',
        '/js/riwayat.js',
        '/socket.io/socket.io.js',
      ]) {
        const r = await fetch(`${baseUrl}${p}`);
        assert.strictEqual(r.status, 200, `Aset ${p} gagal dimuat`);
      }

      const resBad = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'ventilasi', nilai: 'ngawur' }),
      });
      assert.strictEqual(resBad.status, 400);
    });

    // Uji sensor DHT22 error > 5 detik -> log "Sensor Suhu Gagal Dibaca"
    await uji('Sensor DHT22 dht_ok=false > 5 detik mencatat "Sensor Suhu Gagal Dibaca"', async () => {
      sim.terapkanSkenario('dht_error', { jitter: false });
      sim.publishTelemetri();
      const found = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/kejadian?jenis=sensor`);
        return body.items.some((k) => k.judul === 'Sensor Suhu Gagal Dibaca') ? body : null;
      }, 7000, 250);
      assert.ok(found.items.some((k) => k.judul === 'Sensor Suhu Gagal Dibaca' && k.level === 'waspada'));

      sim.terapkanSkenario('aman', { jitter: false });
      sim.publishTelemetri();
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.dht_ok === true;
      });
    });

    // Skenario 12 (AI): Model ML terlatih, klasifikasi PRA_WASPADA, anomali Z-Score & prediksi ETA
    await uji('Skenario 12 (AI): Klasifikasi ML, deteksi anomali Z-Score, prediksi ETA & /api/ai/model', async () => {
      const { status: sMod, body: bMod } = await fetchJson(`${baseUrl}/api/ai/model`);
      assert.strictEqual(sMod, 200);
      assert.ok(bMod.model.algoritma.includes('Logistic Regression'));
      assert.ok(bMod.evaluasi.model_utama.holdout.accuracy >= 0.9);
      assert.strictEqual(bMod.evaluasi.model_utama.holdout.confusion_matrix.length, 5);

      // Kumpulkan baseline AMAN stabil (>= 5 titik)
      sim.terapkanSkenario('aman', { jitter: false });
      for (let i = 0; i < 5; i++) {
        sim.publishTelemetri();
        await sleep(320);
      }
      const snapAman = (await fetchJson(`${baseUrl}/api/snapshot`)).body;
      assert.ok(snapAman.ai_model);
      assert.strictEqual(snapAman.perangkat[0].ai.kelas, 'AMAN');
      assert.ok(snapAman.perangkat[0].ai.skor_risiko < 30);

      // Lonjakan dini DI BAWAH ambang ESP32 (1620 ADC < 2000, 41.5°C < 50°C)
      sim.terapkanSkenario('pra_waspada', { jitter: false });
      sim.publishTelemetri();
      const snapPra = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        const ai = body.perangkat[0]?.ai;
        return ai && ai.anomali.terdeteksi && ai.kelas === 'PRA_WASPADA' ? body : null;
      });
      assert.strictEqual(snapPra.perangkat[0].telemetri.status, 'AMAN'); // ESP32 tetap AMAN
      assert.strictEqual(snapPra.perangkat[0].ai.kelas, 'PRA_WASPADA');  // AI tangkap peringatan dini!
      assert.ok(snapPra.perangkat[0].ai.anomali.z_asap >= 2.5);
      assert.ok(snapPra.perangkat[0].ai.prediksi.laju_asap_per_detik > 0);
      assert.ok(snapPra.perangkat[0].ai.prediksi.eta_asap_detik > 0);
      assert.ok(snapPra.perangkat[0].ai.skor_risiko >= 35);

      // Pastikan log kejadian jenis=ai tercatat
      const { body: bLogAi } = await fetchJson(`${baseUrl}/api/kejadian?jenis=ai`);
      assert.ok(bLogAi.items.some((k) => k.judul.includes('Anomali Sensor')));

      // Kembalikan ke AMAN sebelum lanjut uji restart
      sim.terapkanSkenario('aman', { jitter: false });
      sim.publishTelemetri();
      await sleep(250);
    });

    // Skenario 9: Server restart -> status & info retained tetap benar
    await uji('Skenario 9: Server restart mempertahankan status & pesan retained', async () => {
      await serverInstance.hentikan();
      serverInstance = buatServer({
        port: 0,
        mqttUrl,
        mqttPrefix: prefix,
        dbPath,
        staleMs: 1200,
        watchdogIntervalMs: 200,
        ackTimeoutMs: 1200,
      });
      serverPort = await serverInstance.mulai();
      baseUrl = `http://127.0.0.1:${serverPort}`;

      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.online && body.perangkat[0]?.info ? body : null;
      });
      assert.strictEqual(snap.perangkat[0].status, 'AMAN');
      assert.strictEqual(snap.perangkat[0].info.ambang_asap, 2000);
      assert.strictEqual(snap.perangkat[0].info.ambang_suhu_api, 50);
    });

    // Skenario 8: Alat terputus -> Watchdog offline + Last Will log + Kontrol HTTP 504
    await uji('Skenario 8: Alat terputus -> Watchdog offline, Last Will log, Kontrol HTTP 504', async () => {
      sim.matikanMendadak();

      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.online === false;
      }, 3000);

      const list = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/kejadian?limit=10`);
        return body.items.some((k) => k.judul === 'Sistem Dimatikan') ? body : null;
      }, 5000);
      assert.ok(list.items.some((k) => k.judul === 'Sistem Dimatikan'));

      const resTimeout = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'ventilasi', nilai: 'buka' }),
      });
      assert.strictEqual(resTimeout.status, 504);
    });
  } finally {
    sim.matikanMendadak();
    await serverInstance.hentikan();
    await broker.hentikan();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const gagal = hasil.filter((h) => !h.ok);
  console.log(`\nRingkasan: ${hasil.length - gagal.length}/${hasil.length} skenario lulus.`);
  if (gagal.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Error fatal E2E:', err);
  process.exit(1);
});
