#!/usr/bin/env node
/**
 * IGNITE — Mode Demo Lokal 1-Perintah (Offline, tanpa perlu internet / Wokwi / Mosquitto)
 * Menjalankan Broker MQTT lokal + Server Dashboard + Simulator ESP32 dalam satu proses.
 *
 * Pemakaian:
 *   node tools/demo-lokal.js [aman|asap_saja|suhu_saja|bahaya|demo]
 */

const path = require('path');
const readline = require('readline');
const { buatBrokerLokal } = require('./broker-lokal');
const { buatSimulator } = require('./simulasi');
const { buatServer } = require('../server/src/index');

async function main() {
  const skenario = (process.argv[2] || 'aman').toLowerCase();
  const broker = buatBrokerLokal({ port: 0, host: '127.0.0.1' });
  const brokerPort = await broker.mulai();
  const mqttUrl = `mqtt://127.0.0.1:${brokerPort}`;
  const prefix = 'ignite/demo';

  const srv = buatServer({
    port: Number(process.env.PORT || 3000),
    mqttUrl,
    mqttPrefix: prefix,
    dbPath: path.resolve(__dirname, '..', 'server', 'data', 'ignite-demo.db'),
  });
  const port = await srv.mulai();

  const sim = buatSimulator({
    broker: mqttUrl,
    prefix,
    skenario,
    intervalMs: 1000,
  });

  console.log(`\n[DEMO] Buka http://localhost:${port} di browser Anda.`);
  console.log('[DEMO] Ketik: aman | pra | lonjakan | asap_saja | suhu_saja | bahaya | dht | rusak | quit lalu Enter.\n');

  if (process.stdin.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('line', async (line) => {
      const cmd = line.trim().toLowerCase();
      if (['aman', 'pra', 'pra_waspada', 'lonjakan', 'asap', 'asap_saja', 'suhu', 'suhu_saja', 'panas', 'bahaya', 'api', 'dht', 'dht_error'].includes(cmd)) {
        sim.terapkanSkenario(cmd);
        sim.publishTelemetri();
        console.log(`[DEMO] Skenario -> ${cmd.toUpperCase()} (status=${sim.state.status})`);
      } else if (cmd === 'rusak') {
        sim.publishPayloadRusak();
        console.log('[DEMO] Payload rusak dikirim.');
      } else if (cmd === 'quit' || cmd === 'exit') {
        await shutdown();
      }
    });
  }

  async function shutdown() {
    console.log('\n[DEMO] Mematikan demo...');
    await sim.tutupBersih();
    await srv.hentikan();
    await broker.hentikan();
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Gagal menjalankan demo lokal:', err);
  process.exit(1);
});
