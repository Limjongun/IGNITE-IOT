#!/usr/bin/env node
/**
 * IGNITE — Simulator Perangkat ESP32 via MQTT
 * Diselaraskan 100% dengan variabel & logika firmware/sketch.ino:
 *   - AMBANG_ASAP = 2000, AMBANG_SUHU_API = 50.0
 *   - SERVO_TUTUP = 0, SERVO_BUKA = 90
 *   - Status: AMAN | ASAP_SAJA | SUHU_SAJA | BAHAYA
 *   - Pompa otomatis AKTIF saat BAHAYA (adaAsap && suhuTinggi)
 *   - Buzzer sirene dua nada (2500/1800 Hz, 300 ms) hanya aktif saat BAHAYA
 *
 * Pemakaian:
 *   node tools/simulasi.js [skenario] [--broker=mqtt://...] [--prefix=ignite/...] [--no-pompa]
 *
 * Skenario:
 *   aman                 (default) -> suhu ~29°C, nilaiAsap ~480 ADC
 *   asap_saja  (asap)              -> suhu ~31°C, nilaiAsap ~2730 ADC (Waspada 1)
 *   suhu_saja  (suhu)              -> suhu ~56°C, nilaiAsap ~620 ADC  (Waspada 2)
 *   bahaya     (api)               -> suhu ~68°C, nilaiAsap ~3250 ADC (Bahaya: asap + suhu)
 *   dht_error  (dht)               -> dht_ok = false (uji error sensor DHT22)
 *   demo                           -> berputar: AMAN -> ASAP_SAJA -> SUHU_SAJA -> BAHAYA -> AMAN
 */

const path = require('path');
const readline = require('readline');

const serverDir = path.resolve(__dirname, '..', 'server');
require(path.join(serverDir, 'node_modules', 'dotenv')).config({
  path: path.join(serverDir, '.env'),
});
const mqtt = require(path.join(serverDir, 'node_modules', 'mqtt'));

const AMBANG_ASAP = 2000;
const AMBANG_SUHU_API = 50.0;
const SERVO_TUTUP = 0;
const SERVO_BUKA = 90;
const INTERVAL_BACA = 1000;
const INTERVAL_SIRENE = 300;
const DURASI_SENYAP_MAX_MS = 5 * 60 * 1000;
const DURASI_POMPA_MAX_MS = 2 * 60 * 1000;

function parseArgs(argv) {
  const args = {
    skenario: 'aman',
    broker: process.env.MQTT_URL || 'mqtt://broker.hivemq.com:1883',
    prefix: process.env.MQTT_PREFIX || 'ignite/x9m4kp',
    deviceId: 'esp32-01',
    fiturPompa: true,
    keepalive: 15,
  };

  for (const a of argv) {
    if (a.startsWith('--broker=')) args.broker = a.slice('--broker='.length);
    else if (a.startsWith('--prefix=')) args.prefix = a.slice('--prefix='.length);
    else if (a.startsWith('--device=')) args.deviceId = a.slice('--device='.length);
    else if (a === '--no-pompa') args.fiturPompa = false;
    else if (!a.startsWith('--')) args.skenario = a.toLowerCase();
  }
  return args;
}

function namaStatus(s) {
  if (s === 'ASAP_SAJA') return 'ASAP TERDETEKSI';
  if (s === 'SUHU_SAJA') return 'SUHU TINGGI';
  if (s === 'BAHAYA') return 'BAHAYA: ASAP + SUHU TINGGI';
  return 'AMAN';
}

function tingkatKeparahan(s) {
  if (s === 'BAHAYA') return 2;
  if (s === 'ASAP_SAJA' || s === 'SUHU_SAJA') return 1;
  return 0;
}

function buatSimulator(opsi = {}) {
  const broker = opsi.broker || process.env.MQTT_URL || 'mqtt://broker.hivemq.com:1883';
  const prefix = (opsi.prefix || process.env.MQTT_PREFIX || 'ignite/x9m4kp').replace(/\/+$/, '');
  const deviceId = opsi.deviceId || 'esp32-01';
  const fiturPompa = opsi.fiturPompa !== false;
  const keepalive = opsi.keepalive ?? 15;
  const intervalMs = opsi.intervalMs ?? INTERVAL_BACA;
  const baseTopic = `${prefix}/${deviceId}`;

  const startedAt = Date.now();
  const state = {
    skenario: opsi.skenario || 'aman',
    nilaiAsap: 480,
    suhu: 29.0,
    kelembapan: 55.0,
    dht_ok: true,
    status: 'AMAN',
    statusLama: 'AMAN',
    sudutServo: SERVO_TUTUP,
    ventilasiManual: false,
    alarmSenyap: false,
    tMulaiSenyap: 0,
    pompaNyala: false,
    pompaManual: false,
    tMulaiPompa: 0,
  };

  let timer = null;
  let demoTimer = null;

  const client = mqtt.connect(broker, {
    keepalive,
    reconnectPeriod: 2000,
    clientId: `ignite-sim-${Math.random().toString(16).slice(2, 8)}`,
    will: {
      topic: `${baseTopic}/online`,
      payload: '0',
      qos: 1,
      retain: true,
    },
  });

  function aturServo() {
    if (state.status === 'ASAP_SAJA' || state.status === 'SUHU_SAJA' || state.status === 'BAHAYA') {
      state.sudutServo = SERVO_BUKA;
    } else {
      state.sudutServo = state.ventilasiManual ? SERVO_BUKA : SERVO_TUTUP;
    }
  }

  function aturPompa(nyala, manual) {
    if (!fiturPompa) {
      state.pompaNyala = false;
      state.pompaManual = false;
      return;
    }
    state.pompaNyala = nyala;
    state.pompaManual = manual;
    if (nyala && manual) {
      state.tMulaiPompa = Date.now();
    }
  }

  function terapkanSkenario(nama, { jitter = true } = {}) {
    state.skenario = nama;
    const j = (rentang) => (jitter ? Math.round((Math.random() - 0.5) * rentang) : 0);

    if (nama === 'aman') {
      state.nilaiAsap = Math.max(0, 480 + j(80));
      state.suhu = Math.round((29.0 + (jitter ? (Math.random() - 0.5) * 1.2 : 0)) * 10) / 10;
      state.kelembapan = 55.0;
      state.dht_ok = true;
    } else if (nama === 'pra_waspada' || nama === 'pra') {
      // Di bawah ambang keras ESP32 (2000 ADC / 50°C), untuk demo deteksi dini AI
      state.nilaiAsap = Math.min(1940, 1620 + j(80));
      state.suhu = Math.round((41.5 + (jitter ? (Math.random() - 0.5) * 1.0 : 0)) * 10) / 10;
      state.kelembapan = 41.0;
      state.dht_ok = true;
    } else if (nama === 'lonjakan') {
      // Ramp naik bertahap setiap detik untuk demo Regresi Linear (ETA) & Z-Score Anomali
      const baseAsap = state.nilaiAsap < 900 || state.nilaiAsap >= 1920 ? 950 : state.nilaiAsap + 140;
      state.nilaiAsap = Math.min(1920, baseAsap);
      state.suhu = Math.min(47.5, Math.round((Math.max(33, state.suhu) + 0.9) * 10) / 10);
      state.kelembapan = Math.max(35, state.kelembapan - 1);
      state.dht_ok = true;
    } else if (nama === 'asap_saja' || nama === 'asap') {
      state.nilaiAsap = Math.min(4095, 2730 + j(120));
      state.suhu = 31.5;
      state.kelembapan = 48.0;
      state.dht_ok = true;
    } else if (nama === 'suhu_saja' || nama === 'suhu' || nama === 'panas') {
      state.nilaiAsap = Math.max(0, 620 + j(60));
      state.suhu = 56.0;
      state.kelembapan = 34.0;
      state.dht_ok = true;
    } else if (nama === 'bahaya' || nama === 'api') {
      state.nilaiAsap = Math.min(4095, 3250 + j(160));
      state.suhu = 68.0;
      state.kelembapan = 24.0;
      state.dht_ok = true;
    } else if (nama === 'dht_error' || nama === 'dht') {
      state.dht_ok = false;
    }

    evaluasiStatus();
  }

  function evaluasiStatus() {
    const adaAsap = state.nilaiAsap >= AMBANG_ASAP;
    const suhuTinggi = state.suhu >= AMBANG_SUHU_API;

    let statusBaru = 'AMAN';
    if (adaAsap && suhuTinggi) statusBaru = 'BAHAYA';
    else if (adaAsap) statusBaru = 'ASAP_SAJA';
    else if (suhuTinggi) statusBaru = 'SUHU_SAJA';
    else statusBaru = 'AMAN';

    if (statusBaru !== state.status) {
      const sebelumnya = state.status;
      state.status = statusBaru;
      state.statusLama = sebelumnya;
      state.ventilasiManual = false;
      state.pompaManual = false;

      if (statusBaru !== 'BAHAYA' || tingkatKeparahan(statusBaru) > tingkatKeparahan(sebelumnya)) {
        state.alarmSenyap = false;
      }

      aturPompa(statusBaru === 'BAHAYA', false);
      aturServo();
      publishStatus(sebelumnya);
    } else {
      aturServo();
    }
  }

  function cekTimerKeselamatan() {
    const now = Date.now();
    if (state.alarmSenyap && now - state.tMulaiSenyap >= DURASI_SENYAP_MAX_MS) {
      state.alarmSenyap = false;
    }
    if (
      state.pompaNyala &&
      state.pompaManual &&
      state.status !== 'BAHAYA' &&
      now - state.tMulaiPompa >= DURASI_POMPA_MAX_MS
    ) {
      aturPompa(false, false);
    }
  }

  function publishInfo() {
    client.publish(
      `${baseTopic}/info`,
      JSON.stringify({
        ambang_asap: AMBANG_ASAP,
        ambang_suhu_api: AMBANG_SUHU_API,
        servo_tutup: SERVO_TUTUP,
        servo_buka: SERVO_BUKA,
        interval_baca: INTERVAL_BACA,
        interval_sirene: INTERVAL_SIRENE,
        fitur: { pompa: fiturPompa },
        firmware: '1.2.0-sim',
      }),
      { qos: 1, retain: true }
    );
  }

  function publishStatus(sebelumnya = state.status) {
    if (!client.connected) return;
    client.publish(
      `${baseTopic}/status`,
      JSON.stringify({
        status: state.status,
        sebelumnya,
        namaStatus: namaStatus(state.status),
        nilaiAsap: state.nilaiAsap,
        suhu: state.suhu,
      }),
      { qos: 1, retain: true }
    );
  }

  function publishTelemetri() {
    if (!client.connected) return;
    cekTimerKeselamatan();
    const payload = {
      v: 2,
      nilaiAsap: state.nilaiAsap,
      suhu: state.suhu,
      kelembapan: state.kelembapan,
      dht_ok: state.dht_ok,
      status: state.status,
      sudutServo: state.sudutServo,
      mode_ventilasi: state.ventilasiManual ? 'manual' : 'otomatis',
      alarm: state.status !== 'BAHAYA' ? 'siaga' : state.alarmSenyap ? 'senyap' : 'aktif',
      pompa: state.pompaNyala,
      mode_pompa: state.pompaManual ? 'manual' : 'otomatis',
      uptime: Date.now() - startedAt,
    };
    client.publish(`${baseTopic}/telemetri`, JSON.stringify(payload), { qos: 0, retain: false });
  }

  function publishPayloadRusak() {
    if (!client.connected) return;
    client.publish(`${baseTopic}/telemetri`, '{"nilaiAsap":"abc","suhu":"rusak"}', { qos: 0 });
  }

  function tanganiPerintah(raw) {
    let cmd;
    try {
      cmd = JSON.parse(raw);
    } catch {
      return;
    }
    const { id = '', aksi = '', nilai = '' } = cmd;
    let ok = false;
    let pesan = 'Perintah tidak dikenali';

    if (aksi === 'ventilasi') {
      if (nilai === 'buka') {
        state.ventilasiManual = true;
        aturServo();
        ok = true;
        pesan =
          state.status === 'BAHAYA'
            ? 'Ventilasi tetap terbuka (90°) karena BAHAYA'
            : 'Ventilasi dibuka manual (90°)';
      } else if (nilai === 'otomatis') {
        if (state.status === 'BAHAYA') {
          aturServo();
          ok = false;
          pesan = 'Ventilasi tidak bisa ditutup saat BAHAYA';
        } else {
          state.ventilasiManual = false;
          aturServo();
          ok = true;
          pesan =
            state.status === 'AMAN'
              ? 'Ventilasi kembali ke mode otomatis (0°)'
              : 'Ventilasi kembali ke mode otomatis (tetap terbuka 90°)';
        }
      } else if (nilai === 'tutup') {
        if (state.status !== 'AMAN') {
          ok = false;
          pesan =
            state.status === 'BAHAYA'
              ? 'Ventilasi tidak bisa ditutup saat BAHAYA'
              : 'Ventilasi tidak bisa ditutup saat kondisi WASPADA';
        } else {
          state.ventilasiManual = false;
          aturServo();
          ok = true;
          pesan = 'Ventilasi ditutup (0°)';
        }
      }
    } else if (aksi === 'alarm') {
      if (nilai === 'senyap') {
        if (state.status !== 'BAHAYA') {
          ok = false;
          pesan = 'Alarm sedang siaga (buzzer hanya berbunyi saat BAHAYA)';
        } else {
          state.alarmSenyap = true;
          state.tMulaiSenyap = Date.now();
          ok = true;
          pesan = 'Alarm disenyapkan maksimal 5 menit (pompa & ventilasi tetap aktif)';
        }
      } else if (nilai === 'aktifkan') {
        state.alarmSenyap = false;
        ok = true;
        pesan = 'Alarm diaktifkan kembali';
      }
    } else if (aksi === 'pompa') {
      if (!fiturPompa) {
        ok = false;
        pesan = 'Fitur pompa tidak tersedia pada perangkat ini';
      } else if (nilai === 'nyala') {
        aturPompa(true, true);
        ok = true;
        pesan =
          state.status === 'BAHAYA'
            ? 'Pompa air dinyalakan (tetap aktif selama BAHAYA)'
            : 'Pompa air dinyalakan manual (mati otomatis setelah 2 menit)';
      } else if (nilai === 'mati') {
        aturPompa(false, state.status === 'BAHAYA');
        ok = true;
        pesan = 'Pompa air dimatikan';
      }
    }

    client.publish(`${baseTopic}/ack`, JSON.stringify({ id, ok, pesan }), { qos: 1 });
    publishTelemetri();
  }

  client.on('connect', () => {
    client.subscribe(`${baseTopic}/perintah`, { qos: 1 });
    client.publish(`${baseTopic}/online`, '1', { qos: 1, retain: true });
    publishInfo();
    terapkanSkenario(state.skenario === 'demo' ? 'aman' : state.skenario, {
      jitter: opsi.jitter !== false,
    });
    publishStatus(state.status);
    publishTelemetri();

    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (state.skenario !== 'dht_error' && state.skenario !== 'dht' && opsi.jitter !== false) {
        terapkanSkenario(state.skenario === 'demo' ? state._demoStep || 'aman' : state.skenario, {
          jitter: true,
        });
      }
      publishTelemetri();
    }, intervalMs);

    if (state.skenario === 'demo' && !demoTimer) {
      const urutan = ['aman', 'pra_waspada', 'asap_saja', 'suhu_saja', 'bahaya', 'aman'];
      let idx = 0;
      state._demoStep = urutan[0];
      demoTimer = setInterval(() => {
        idx = (idx + 1) % urutan.length;
        state._demoStep = urutan[idx];
        terapkanSkenario(state._demoStep, { jitter: true });
        publishTelemetri();
      }, 6000);
    }
  });

  client.on('message', (topic, buf) => {
    if (topic === `${baseTopic}/perintah`) {
      tanganiPerintah(buf.toString('utf8'));
    }
  });

  function matikanMendadak() {
    if (timer) clearInterval(timer);
    if (demoTimer) clearInterval(demoTimer);
    client.options.reconnectPeriod = 0;
    if (client.stream) client.stream.destroy();
    client.end(true);
  }

  function tutupBersih() {
    if (timer) clearInterval(timer);
    if (demoTimer) clearInterval(demoTimer);
    return new Promise((resolve) => {
      client.publish(`${baseTopic}/online`, '0', { qos: 1, retain: true }, () => {
        client.end(true, {}, () => resolve());
      });
    });
  }

  return {
    client,
    state,
    terapkanSkenario,
    publishTelemetri,
    publishPayloadRusak,
    matikanMendadak,
    tutupBersih,
  };
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  console.log(`========================================================`);
  console.log(`  IGNITE Simulator ESP32 (v1.2.0)`);
  console.log(`  Broker     : ${args.broker}`);
  console.log(`  Topik      : ${args.prefix}/${args.deviceId}/...`);
  console.log(`  Skenario   : ${args.skenario.toUpperCase()} | Pompa: ${args.fiturPompa}`);
  console.log(`  Perintah   : aman | pra | lonjakan | asap_saja | suhu_saja | bahaya | dht | rusak | quit`);
  console.log(`========================================================`);

  const sim = buatSimulator(args);
  sim.client.on('connect', () => console.log('[SIM] Terhubung ke broker MQTT.'));
  sim.client.on('error', (err) => console.error('[SIM] MQTT error:', err.message));

  if (process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('line', async (line) => {
      const cmd = line.trim().toLowerCase();
      if (['aman', 'pra', 'pra_waspada', 'lonjakan', 'asap', 'asap_saja', 'suhu', 'suhu_saja', 'panas', 'bahaya', 'api', 'dht', 'dht_error'].includes(cmd)) {
        sim.terapkanSkenario(cmd);
        sim.publishTelemetri();
        console.log(`[SIM] Skenario diganti ke: ${cmd.toUpperCase()} (status=${sim.state.status})`);
      } else if (cmd === 'rusak') {
        sim.publishPayloadRusak();
        console.log('[SIM] Payload rusak dikirim ke topik telemetri.');
      } else if (cmd === 'quit' || cmd === 'exit') {
        await sim.tutupBersih();
        process.exit(0);
      }
    });
  }

  process.on('SIGINT', async () => {
    console.log('\n[SIM] Menghentikan simulator...');
    await sim.tutupBersih();
    process.exit(0);
  });
}

module.exports = { buatSimulator };
