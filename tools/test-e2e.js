#!/usr/bin/env node
/**
 * Pengujian Otomatis End-to-End (10 Skenario Blueprint Bagian 13 + Fitur Tambahan)
 * Menggunakan broker MQTT lokal (tools/broker-lokal.js), server Node.js asli,
 * SQLite sementara, Socket.IO client, dan simulator ESP32 asli.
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
    staleMs: 1200, // Dipercepat untuk uji watchdog (produksi: 5000 ms)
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
    keepalive: 2, // Last Will cepat (~3 detik) saat putus mendadak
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
    console.log('\n=== Menjalankan Pengujian E2E IGNITE Dashboard ===\n');

    // Skenario 1: Normal (AMAN)
    await uji('Skenario 1: Normal (AMAN, Siaga, Log Sistem Diaktifkan)', async () => {
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        const dev = body.perangkat[0];
        return dev?.online && dev?.telemetri?.status === 'AMAN' && dev?.info ? body : null;
      });
      const dev = snap.perangkat[0];
      assert.strictEqual(dev.online, true);
      assert.strictEqual(dev.telemetri.status, 'AMAN');
      assert.strictEqual(dev.telemetri.alarm, 'siaga');
      assert.strictEqual(dev.telemetri.ventilasi, 0);
      assert.strictEqual(dev.info.ambang_asap, 2000);
      assert.ok(snap.kejadian.some((k) => k.judul === 'Sistem Diaktifkan'));
    });

    // Skenario 2: Asap (Waspada 1)
    await uji('Skenario 2: Asap >= 2000 (WASPADA 1, ventilasi 90°, log Kadar Asap Meningkat)', async () => {
      sim.terapkanSkenario('asap', { jitter: false });
      sim.publishTelemetri();
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.status === 'ASAP' ? body : null;
      });
      const dev = snap.perangkat[0];
      assert.strictEqual(dev.telemetri.ventilasi, 90);
      assert.strictEqual(dev.telemetri.alarm, 'aktif');
      assert.ok(snap.kejadian.some((k) => k.judul === 'Kadar Asap Meningkat' && k.level === 'waspada'));
    });

    // Skenario 3: Suhu waspada (PANAS - Waspada 2)
    await uji('Skenario 3: Suhu 45°C (WASPADA 2 / PANAS, log Suhu Meningkat)', async () => {
      sim.terapkanSkenario('panas', { jitter: false });
      sim.publishTelemetri();
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.status === 'PANAS' ? body : null;
      });
      assert.strictEqual(snap.perangkat[0].telemetri.ventilasi, 90);
      assert.ok(snap.kejadian.some((k) => k.judul === 'Suhu Meningkat' && k.level === 'waspada'));
    });

    // Skenario 6: Senyapkan alarm saat WASPADA, lalu naik ke API -> alarm bunyi lagi
    await uji('Skenario 6: Senyapkan alarm saat WASPADA & batal otomatis saat naik ke API', async () => {
      const resMute = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'alarm', nilai: 'senyap' }),
      });
      assert.strictEqual(resMute.status, 200);
      assert.strictEqual(resMute.body.ok, true);

      const snapMuted = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.alarm === 'senyap' ? body : null;
      });
      assert.strictEqual(snapMuted.perangkat[0].telemetri.alarm, 'senyap');

      // Eskalasi ke API (suhu >= 50°C) -> Skenario 4 & Skenario 6 sekaligus!
      sim.terapkanSkenario('api', { jitter: false });
      sim.publishTelemetri();
      const snapApi = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.status === 'API' ? body : null;
      });
      assert.strictEqual(snapApi.perangkat[0].telemetri.alarm, 'aktif');
      assert.strictEqual(snapApi.perangkat[0].telemetri.ventilasi, 180);
      assert.ok(
        snapApi.kejadian.some((k) => k.judul === 'Bahaya Kebakaran Terdeteksi' && k.level === 'bahaya')
      );
    });

    // Skenario 7: Tutup / ubah ventilasi ke otomatis saat BAHAYA (API) -> Ditolak 409!
    await uji('Skenario 7: Ventilasi otomatis saat BAHAYA ditolak (HTTP 409) & tetap 180°', async () => {
      const resTolak = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'ventilasi', nilai: 'otomatis' }),
      });
      assert.strictEqual(resTolak.status, 409);
      assert.strictEqual(resTolak.body.ok, false);
      assert.match(resTolak.body.pesan, /BAHAYA/i);

      const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
      assert.strictEqual(body.perangkat[0].telemetri.ventilasi, 180);
    });

    // Uji tambahan: Kontrol Pompa Air ON/OFF
    await uji('Kontrol Tambahan: Pompa Air nyala & mati + log kontrol tercatat', async () => {
      const resOn = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'pompa', nilai: 'nyala' }),
      });
      assert.strictEqual(resOn.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.pompa === true;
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
    });

    // Skenario 5: Kembali normal (AMAN) + Ventilasi Manual -> Otomatis
    await uji('Skenario 5: Kembali normal (AMAN, log Kondisi Kembali Aman, ventilasi manual OK)', async () => {
      sim.terapkanSkenario('aman', { jitter: false });
      sim.publishTelemetri();
      const snap = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.status === 'AMAN' ? body : null;
      });
      assert.strictEqual(snap.perangkat[0].telemetri.ventilasi, 0);
      assert.ok(snap.kejadian.some((k) => k.judul === 'Kondisi Kembali Aman'));

      // Uji buka ventilasi manual saat AMAN lalu kembali otomatis
      const rBuka = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'ventilasi', nilai: 'buka' }),
      });
      assert.strictEqual(rBuka.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.ventilasi === 90 && body.perangkat[0]?.telemetri?.mode_ventilasi === 'manual';
      });

      const rAuto = await fetchJson(`${baseUrl}/api/kontrol`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: 'esp32-01', aksi: 'ventilasi', nilai: 'otomatis' }),
      });
      assert.strictEqual(rAuto.status, 200);
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.ventilasi === 0 && body.perangkat[0]?.telemetri?.mode_ventilasi === 'otomatis';
      });
    });

    // Skenario 10: Payload rusak diabaikan tanpa error
    await uji('Skenario 10: Payload rusak {"asap":"abc"} diabaikan dengan aman', async () => {
      sim.publishPayloadRusak();
      await sleep(300);
      const { status, body } = await fetchJson(`${baseUrl}/api/snapshot`);
      assert.strictEqual(status, 200);
      assert.strictEqual(typeof body.perangkat[0].telemetri.asap, 'number');
    });

    // Uji REST API Riwayat, Telemetri Historis, Filter, Paginasi, CSV, & File Statis UI
    await uji('API Riwayat (filter & paginasi), Telemetri Historis, CSV, & Aset Frontend', async () => {
      const { status: sKej, body: bKej } = await fetchJson(`${baseUrl}/api/kejadian?limit=2`);
      assert.strictEqual(sKej, 200);
      assert.strictEqual(bKej.items.length, 2);
      assert.strictEqual(bKej.has_more, true);
      assert.ok(bKej.next_sebelum);

      const { body: bPage2 } = await fetchJson(
        `${baseUrl}/api/kejadian?limit=5&sebelum=${bKej.next_sebelum}`
      );
      assert.ok(bPage2.items.length >= 1);
      assert.ok(bPage2.items.every((x) => x.ts < bKej.next_sebelum));

      const { body: bBahaya } = await fetchJson(`${baseUrl}/api/kejadian?level=bahaya`);
      assert.ok(bBahaya.items.length >= 1);
      assert.ok(bBahaya.items.every((x) => x.level === 'bahaya'));

      const { status: sTel, body: bTel } = await fetchJson(`${baseUrl}/api/telemetri?menit=60`);
      assert.strictEqual(sTel, 200);
      assert.ok(bTel.items.length >= 1);

      const resCsv = await fetch(`${baseUrl}/api/kejadian.csv`);
      assert.strictEqual(resCsv.status, 200);
      const csvText = await resCsv.text();
      assert.ok(csvText.includes('ID,Waktu (ISO),Timestamp,Perangkat,Jenis,Level,Judul,Detail'));
      assert.ok(csvText.includes('Kadar Asap Meningkat'));

      // Verifikasi halaman HTML & aset JS/CSS utama disajikan HTTP 200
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

      // Validasi input perintah tidak sah -> HTTP 400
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
      // Kembalikan ke AMAN
      sim.terapkanSkenario('aman', { jitter: false });
      sim.publishTelemetri();
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.telemetri?.dht_ok === true;
      });
    });

    // Skenario 9: Server restart -> status & info langsung benar berkat SQLite + retained MQTT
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
    });

    // Skenario 8: Alat terputus -> Watchdog tandai offline + Last Will log "Sistem Dimatikan" + Kontrol timeout 504
    await uji('Skenario 8: Alat terputus -> Watchdog offline, Last Will log, Kontrol HTTP 504', async () => {
      sim.matikanMendadak();

      // Watchdog menandai perangkat offline cepat
      await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/snapshot`);
        return body.perangkat[0]?.online === false;
      }, 3000);

      // Last Will Testament memicu log "Sistem Dimatikan"
      const list = await tungguKondisi(async () => {
        const { body } = await fetchJson(`${baseUrl}/api/kejadian?limit=10`);
        return body.items.some((k) => k.judul === 'Sistem Dimatikan') ? body : null;
      }, 5000);
      assert.ok(list.items.some((k) => k.judul === 'Sistem Dimatikan'));

      // Kontrol saat perangkat mati -> timeout 504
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
