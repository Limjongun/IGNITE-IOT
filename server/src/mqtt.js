const mqtt = require('mqtt');

const STATUS_VALID = new Set(['AMAN', 'ASAP', 'PANAS', 'API']);

function validasiTelemetri(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
  if (!Number.isInteger(d.asap) || d.asap < 0 || d.asap > 4095) return false;
  if (typeof d.suhu !== 'number' || !Number.isFinite(d.suhu) || d.suhu < -40 || d.suhu > 80) {
    return false;
  }
  if (
    d.lembap !== undefined &&
    d.lembap !== null &&
    (typeof d.lembap !== 'number' || !Number.isFinite(d.lembap) || d.lembap < 0 || d.lembap > 100)
  ) {
    return false;
  }
  if (typeof d.dht_ok !== 'boolean') return false;
  if (!STATUS_VALID.has(d.status)) return false;
  return true;
}

function normalisasiTelemetri(d) {
  return {
    v: Number.isInteger(d.v) ? d.v : 1,
    asap: d.asap,
    suhu: Math.round(d.suhu * 10) / 10,
    lembap: typeof d.lembap === 'number' ? Math.round(d.lembap * 10) / 10 : null,
    dht_ok: d.dht_ok,
    status: d.status,
    ventilasi: Number.isFinite(Number(d.ventilasi)) ? Number(d.ventilasi) : 0,
    mode_ventilasi: d.mode_ventilasi === 'manual' ? 'manual' : 'otomatis',
    alarm: ['siaga', 'aktif', 'senyap'].includes(d.alarm)
      ? d.alarm
      : d.status === 'AMAN'
        ? 'siaga'
        : 'aktif',
    pompa: Boolean(d.pompa),
    uptime: Number.isFinite(Number(d.uptime)) ? Number(d.uptime) : 0,
  };
}

function mulaiMqtt({ url, prefix, db, io, kejadian, perangkat, ackTimeoutMs = 3000 }) {
  const cleanPrefix = prefix.replace(/\/+$/, '');
  const client = mqtt.connect(url, {
    reconnectPeriod: 3000,
    connectTimeout: 5000,
    clientId: `ignite-srv-${Math.random().toString(16).slice(2, 10)}`,
  });

  const menungguAck = new Map();
  let terhubung = false;

  client.on('connect', () => {
    terhubung = true;
    console.log(`[MQTT] Terhubung ke ${url}, subscribe ${cleanPrefix}/+/+`);
    client.subscribe(`${cleanPrefix}/+/+`, { qos: 1 }, (err) => {
      if (err) console.error('[MQTT] Gagal subscribe:', err.message);
    });
  });

  client.on('reconnect', () => {
    console.log('[MQTT] Mencoba menyambung ulang...');
  });

  client.on('close', () => {
    terhubung = false;
  });

  client.on('error', (err) => {
    console.error('[MQTT] Error:', err.message);
  });

  client.on('message', (topic, buf) => {
    if (!topic.startsWith(`${cleanPrefix}/`)) return;
    const sisa = topic.slice(cleanPrefix.length + 1).split('/');
    if (sisa.length !== 2) return;

    const [deviceId, jenis] = sisa;
    if (!perangkat[deviceId]) return; // Abaikan alat tak dikenal

    const ts = Date.now();
    const teks = buf.toString('utf8').trim();

    if (jenis === 'online') {
      if (teks !== '1' && teks !== '0') {
        console.warn(`[MQTT] Payload online tidak valid dari ${deviceId}: "${teks}"`);
        return;
      }
      kejadian.tanganiOnline(deviceId, teks === '1', ts);
      return;
    }

    let data;
    try {
      data = JSON.parse(teks);
    } catch {
      console.warn(`[MQTT] Payload bukan JSON valid pada ${topic}:`, teks.slice(0, 120));
      return;
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      console.warn(`[MQTT] Payload bukan objek JSON pada ${topic}`);
      return;
    }

    if (jenis === 'telemetri') {
      if (!validasiTelemetri(data)) {
        console.warn(`[MQTT] Telemetri tidak valid dari ${deviceId}:`, teks.slice(0, 160));
        return;
      }
      const bersih = normalisasiTelemetri(data);
      kejadian.tanganiTelemetri(deviceId, ts, bersih);
      db.simpanTelemetri(deviceId, ts, bersih);
      io.emit('telemetri', { device_id: deviceId, ts, ...bersih });
      return;
    }

    if (jenis === 'status') {
      if (!STATUS_VALID.has(data.status)) {
        console.warn(`[MQTT] Status tidak valid dari ${deviceId}:`, teks.slice(0, 120));
        return;
      }
      kejadian.tanganiPerubahanStatus(deviceId, ts, data.status, {
        asap: Number.isInteger(data.asap) ? data.asap : undefined,
        suhu: typeof data.suhu === 'number' ? data.suhu : undefined,
      });
      return;
    }

    if (jenis === 'info') {
      db.simpanInfo(deviceId, data);
      io.emit('info', { device_id: deviceId, ...data });
      return;
    }

    if (jenis === 'ack') {
      if (typeof data.id === 'string' && menungguAck.has(data.id)) {
        menungguAck.get(data.id)(data);
      }
    }
  });

  function kirimPerintah(deviceId, aksi, nilai) {
    if (!terhubung) {
      return Promise.resolve({ __broker_offline: true });
    }
    const id = `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        menungguAck.delete(id);
        resolve(null);
      }, ackTimeoutMs);

      menungguAck.set(id, (ack) => {
        clearTimeout(timer);
        menungguAck.delete(id);
        resolve(ack);
      });

      const payload = JSON.stringify({ id, aksi, nilai });
      client.publish(`${cleanPrefix}/${deviceId}/perintah`, payload, { qos: 1 }, (err) => {
        if (err) {
          clearTimeout(timer);
          menungguAck.delete(id);
          resolve(null);
        }
      });
    });
  }

  function statusTerhubung() {
    return terhubung;
  }

  function tutup() {
    for (const [id, resolver] of menungguAck.entries()) {
      resolver(null);
      menungguAck.delete(id);
    }
    return new Promise((resolve) => {
      client.end(true, {}, () => resolve());
    });
  }

  return {
    client,
    kirimPerintah,
    statusTerhubung,
    tutup,
  };
}

module.exports = { mulaiMqtt, validasiTelemetri };
