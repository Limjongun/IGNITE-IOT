const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const { buatDb } = require('./db');
const { buatManajerKejadian } = require('./kejadian');
const { buatMesinAi } = require('./ai');
const { mulaiMqtt } = require('./mqtt');
const { mulaiWatchdog } = require('./watchdog');
const { buatRouter } = require('./routes');

function muatKonfigPerangkat(configPath) {
  const raw = fs.readFileSync(configPath, 'utf8');
  return JSON.parse(raw);
}

function buatServer(opsi = {}) {
  const rootServer = path.resolve(__dirname, '..');
  const publicDir = opsi.publicDir || path.resolve(rootServer, '..', 'public');
  const configPath = opsi.configPath || path.join(rootServer, 'config', 'perangkat.json');

  const port = Number(opsi.port ?? process.env.PORT ?? 3000);
  const mqttUrl = opsi.mqttUrl ?? process.env.MQTT_URL ?? 'mqtt://broker.hivemq.com:1883';
  const mqttPrefix = opsi.mqttPrefix ?? process.env.MQTT_PREFIX ?? 'ignite/x9m4kp';
  const dbPath =
    opsi.dbPath ?? path.resolve(rootServer, process.env.DB_PATH || './data/ignite.db');
  const staleMs = Number(opsi.staleMs ?? process.env.STALE_MS ?? 5000);
  const retensiHari = Number(opsi.retensiHari ?? process.env.RETENSI_HARI ?? 7);
  const ackTimeoutMs = Number(opsi.ackTimeoutMs ?? 3000);
  const watchdogIntervalMs = Number(opsi.watchdogIntervalMs ?? 1000);

  const perangkat = opsi.perangkat || muatKonfigPerangkat(configPath);

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: false },
  });

  app.use(express.json());
  app.use(express.static(publicDir));

  const db = buatDb(dbPath, perangkat);
  const kejadian = buatManajerKejadian({ db, io, perangkatKonfig: perangkat });
  const ai = buatMesinAi({ aiDir: opsi.aiDir });
  const mqttClient = mulaiMqtt({
    url: mqttUrl,
    prefix: mqttPrefix,
    db,
    io,
    kejadian,
    ai,
    perangkat,
    ackTimeoutMs,
  });

  const watchdog = mulaiWatchdog({
    db,
    kejadian,
    staleMs,
    intervalMs: watchdogIntervalMs,
  });

  // Pembersihan data telemetri > RETENSI_HARI, langsung saat mulai + sekali sehari
  const jalankanRetensi = () => {
    try {
      const dihapus = db.bersihkanRetensi(retensiHari);
      if (dihapus > 0) {
        console.log(`[DB] Retensi: menghapus ${dihapus} baris telemetri > ${retensiHari} hari`);
      }
    } catch (err) {
      console.error('[DB] Gagal membersihkan retensi:', err.message);
    }
  };
  jalankanRetensi();
  const retensiTimer = setInterval(jalankanRetensi, 24 * 60 * 60 * 1000);
  if (typeof retensiTimer.unref === 'function') retensiTimer.unref();

  app.use('/api', buatRouter({ db, mqttClient, kejadian, ai, perangkat }));

  io.on('connection', (socket) => {
    console.log(`[WS] Browser terhubung (${socket.id})`);
    socket.on('disconnect', () => {
      console.log(`[WS] Browser terputus (${socket.id})`);
    });
  });

  async function mulai() {
    await new Promise((resolve) => server.listen(port, resolve));
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`========================================================`);
    console.log(`  IGNITE Smart Safety System Dashboard`);
    console.log(`  URL        : http://localhost:${actualPort}`);
    console.log(`  MQTT       : ${mqttUrl} (${mqttPrefix}/+/+)`);
    console.log(`  Database   : ${dbPath}`);
    console.log(`  Watchdog   : ${staleMs} ms | Retensi: ${retensiHari} hari`);
    console.log(`========================================================`);
    return actualPort;
  }

  async function hentikan() {
    clearInterval(retensiTimer);
    watchdog.hentikan();
    await mqttClient.tutup();
    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => server.close(() => resolve()));
    db.tutup();
  }

  return { app, server, io, db, ai, mqttClient, kejadian, mulai, hentikan };
}

if (require.main === module) {
  const instance = buatServer();
  instance.mulai().catch((err) => {
    console.error('Gagal menjalankan server:', err);
    process.exit(1);
  });

  const shutdown = async () => {
    console.log('\n[SERVER] Mematikan server dengan aman...');
    await instance.hentikan();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { buatServer };
