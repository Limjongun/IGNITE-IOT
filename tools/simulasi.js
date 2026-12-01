#!/usr/bin/env node
/**
 * IGNITE — Simulator Perangkat ESP32 via MQTT
 * Memungkinkan pengujian UI dan aturan keselamatan tanpa menyalakan Wokwi.
 *
 * Pemakaian:
 *   node tools/simulasi.js [skenario] [--broker=mqtt://...] [--prefix=ignite/...] [--no-pompa]
 *
 * Skenario:
 *   aman       (default) -> suhu ~29°C, asap ~480 ADC
 *   asap                 -> suhu ~31°C, asap ~2730 ADC (Waspada 1)
 *   panas                -> suhu ~45°C, asap ~620 ADC  (Waspada 2)
 *   api                  -> suhu ~68°C, asap ~3200 ADC (Bahaya)
 *   dht_error            -> dht_ok = false (uji error sensor DHT22)
 *   demo                 -> berputar otomatis: AMAN -> ASAP -> PANAS -> API -> AMAN
 *
 * Saat berjalan, ketik perintah di terminal lalu Enter untuk ubah skenario langsung:
 *   aman | asap | panas | api | dht | rusak | quit
 */

const path = require('path');
const readline = require('readline');

// Muat modul dari folder server/node_modules
const serverDir = path.resolve(__dirname, '..', 'server');
require(path.join(serverDir, 'node_modules', 'dotenv')).config({
  path: path.join(serverDir, '.env'),
});
const mqtt = require(path.join(serverDir, 'node_modules', 'mqtt'));

const AMBANG_ASAP = 2000;
const AMBANG_SUHU_WASPADA = 40.0;
const AMBANG_SUHU_API = 50.0;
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

function tingkat(s) {
  if (s === 'API') return 2;
  if (s === 'ASAP' || s === 'PANAS') return 1;
  return 0;
}

function sudutOtomatis(s) {
  if (s === 'API') return 180;
  if (s === 'ASAP' || s === 'PANAS') return 90;
  return 0;
}

function buatSimulator(opsi = {}) {
  const broker = opsi.broker || process.env.MQTT_URL || 'mqtt://broker.hivemq.com:1883';
  const prefix = (opsi.prefix || process.env.MQTT_PREFIX || 'ignite/x9m4kp').replace(/\/+$/, '');
  const deviceId = opsi.deviceId || 'esp32-01';
  const fiturPompa = opsi.fiturPompa !== false;
  const keepalive = opsi.keepalive ?? 15;
  const intervalMs = opsi.intervalMs ?? 1000;
  const baseTopic = `${prefix}/${deviceId}`;

  const startedAt = Date.now();
  const state = {
    skenario: opsi.skenario || 'aman',
    asap: 480,
    suhu: 29.0,
    lembap: 55.0,
    dht_ok: true,
    status: 'AMAN',
    ventilasi: 0,
    mode_ventilasi: 'otomatis',
    alarmSenyap: false,
    tMulaiSenyap: 0,
    pompa: false,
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

  function terapkanSkenario(nama, { jitter = true } = {}) {
    state.skenario = nama;
    const j = (rentang) => (jitter ? Math.round((Math.random() - 0.5) * rentang) : 0);

    if (nama === 'aman') {
      state.asap = Math.max(0, 480 + j(80));
      state.suhu = Math.round((29.0 + (jitter ? (Math.random() - 0.5) * 1.2 : 0)) * 10) / 10;
      state.lembap = 55.0;
      state.dht_ok = true;
    } else if (nama === 'asap') {
      state.asap = Math.min(4095, 2730 + j(120));
      state.suhu = 31.5;
      state.lembap = 48.0;
      state.dht_ok = true;
    } else if (nama === 'panas') {
      state.asap = Math.max(0, 620 + j(60));
      state.suhu = 45.0;
      state.lembap = 36.0;
      state.dht_ok = true;
    } else if (nama === 'api') {
      state.asap = Math.min(4095, 3250 + j(160));
      state.suhu = 68.0;
      state.lembap = 24.0;
      state.dht_ok = true;
    } else if (nama === 'dht_error' || nama === 'dht') {
      state.dht_ok = false;
    }

    evaluasiStatus();
  }

  function evaluasiStatus() {
    let statusBaru = 'AMAN';
    if (state.dht_ok && state.suhu >= AMBANG_SUHU_API) statusBaru = 'API';
    else if (state.asap >= AMBANG_ASAP) statusBaru = 'ASAP';
    else if (state.dht_ok && state.suhu >= AMBANG_SUHU_WASPADA) statusBaru = 'PANAS';
    else statusBaru = 'AMAN';

    if (statusBaru !== state.status) {
      const sebelumnya = state.status;
      state.status = statusBaru;
      state.mode_ventilasi = 'otomatis';
      state.ventilasi = sudutOtomatis(statusBaru);

      if (statusBaru === 'AMAN' || tingkat(statusBaru) > tingkat(sebelumnya)) {
        state.alarmSenyap = false;
      }

      publishStatus(sebelumnya);
    }
  }

  function cekTimerKeselamatan() {
    const now = Date.now();
    if (state.alarmSenyap && now - state.tMulaiSenyap >= DURASI_SENYAP_MAX_MS) {
      state.alarmSenyap = false;
    }
    if (state.pompa && now - state.tMulaiPompa >= DURASI_POMPA_MAX_MS) {
      state.pompa = false;
    }
  }

  function publishInfo() {
    client.publish(
      `${baseTopic}/info`,
      JSON.stringify({
        ambang_asap: AMBANG_ASAP,
        ambang_suhu_waspada: AMBANG_SUHU_WASPADA,
        ambang_suhu_api: AMBANG_SUHU_API,
        fitur: { pompa: fiturPompa, panas: true },
        firmware: '1.1.0-sim',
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
        asap: state.asap,
        suhu: state.suhu,
      }),
      { qos: 1, retain: true }
    );
  }

  function publishTelemetri() {
    if (!client.connected) return;
    cekTimerKeselamatan();
    const payload = {
      v: 1,
      asap: state.asap,
      suhu: state.suhu,
      lembap: state.lembap,
      dht_ok: state.dht_ok,
      status: state.status,
      ventilasi: state.ventilasi,
      mode_ventilasi: state.mode_ventilasi,
      alarm: state.alarmSenyap ? 'senyap' : state.status === 'AMAN' ? 'siaga' : 'aktif',
      pompa: state.pompa,
      uptime: Date.now() - startedAt,
    };
    client.publish(`${baseTopic}/telemetri`, JSON.stringify(payload), { qos: 0, retain: false });
  }

  function publishPayloadRusak() {
    if (!client.connected) return;
    client.publish(`${baseTopic}/telemetri`, '{"asap":"abc","suhu":"rusak"}', { qos: 0 });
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
        state.mode_ventilasi = 'manual';
        state.ventilasi = state.status === 'API' ? 180 : 90;
        ok = true;
        pesan =
          state.status === 'API'
            ? 'Ventilasi tetap terbuka penuh (180°) karena BAHAYA'
            : 'Ventilasi dibuka manual (90°)';
      } else if (nilai === 'otomatis') {
        if (state.status === 'API') {
          state.ventilasi = 180;
          ok = false;
          pesan = 'Ventilasi tidak bisa ditutup saat BAHAYA';
        } else {
          state.mode_ventilasi = 'otomatis';
          state.ventilasi = sudutOtomatis(state.status);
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
            state.status === 'API'
              ? 'Ventilasi tidak bisa ditutup saat BAHAYA'
              : 'Ventilasi tidak bisa ditutup saat WASPADA';
        } else {
          state.mode_ventilasi = 'otomatis';
          state.ventilasi = 0;
          ok = true;
          pesan = 'Ventilasi ditutup (0°)';
        }
      }
    } else if (aksi === 'alarm') {
      if (nilai === 'senyap') {
        if (state.status === 'AMAN') {
          ok = false;
          pesan = 'Alarm sedang siaga (tidak berbunyi)';
        } else {
          state.alarmSenyap = true;
          state.tMulaiSenyap = Date.now();
          ok = true;
          pesan = 'Alarm disenyapkan maksimal 5 menit (LED merah tetap berkedip)';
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
        state.pompa = true;
        state.tMulaiPompa = Date.now();
        ok = true;
        pesan = 'Pompa air dinyalakan (mati otomatis setelah 2 menit)';
      } else if (nilai === 'mati') {
        state.pompa = false;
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
      const urutan = ['aman', 'asap', 'panas', 'api', 'aman'];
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
    // Tutup TCP secara paksa agar broker memicu Last Will Testament ("0")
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
  console.log(`  IGNITE Simulator ESP32`);
  console.log(`  Broker     : ${args.broker}`);
  console.log(`  Topik      : ${args.prefix}/${args.deviceId}/...`);
  console.log(`  Skenario   : ${args.skenario.toUpperCase()} | Pompa: ${args.fiturPompa}`);
  console.log(`  Perintah   : aman | asap | panas | api | dht | rusak | quit`);
  console.log(`========================================================`);

  const sim = buatSimulator(args);
  sim.client.on('connect', () => console.log('[SIM] Terhubung ke broker MQTT.'));
  sim.client.on('error', (err) => console.error('[SIM] MQTT error:', err.message));

  if (process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('line', async (line) => {
      const cmd = line.trim().toLowerCase();
      if (['aman', 'asap', 'panas', 'api', 'dht', 'dht_error'].includes(cmd)) {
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
