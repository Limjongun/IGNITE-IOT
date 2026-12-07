const express = require('express');

const AKSI_VALID = {
  ventilasi: new Set(['buka', 'otomatis']),
  alarm: new Set(['senyap', 'aktifkan']),
  pompa: new Set(['nyala', 'mati']),
};

function escapeCsv(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buatRouter({ db, mqttClient, kejadian, ai, perangkat }) {
  const router = express.Router();
  const deviceIds = Object.keys(perangkat);
  const defaultDeviceId = deviceIds[0] || 'esp32-01';

  // GET /api/snapshot — data awal saat halaman dibuka atau reconnect
  router.get('/snapshot', (req, res) => {
    const daftarPerangkat = db.getSemuaPerangkat().map((dev) => ({
      ...dev,
      ai: ai ? ai.getTerakhir(dev.device_id) : null,
    }));
    const { items: kejadianTerbaru } = db.getKejadian({ limit: 4 });

    res.json({
      server_ts: Date.now(),
      mqtt_terhubung: mqttClient.statusTerhubung(),
      ai_model: ai ? ai.getRingkasanModel() : null,
      perangkat: daftarPerangkat,
      kejadian: kejadianTerbaru,
    });
  });

  // GET /api/ai/model — metadata & metrik evaluasi lengkap model Machine Learning
  router.get('/ai/model', (req, res) => {
    if (!ai) {
      return res.status(404).json({ ok: false, pesan: 'Modul AI tidak aktif' });
    }
    res.json(ai.getDetailEvaluasi());
  });

  // GET /api/kejadian?limit=50&sebelum=<ts>&level=...&jenis=...
  router.get('/kejadian', (req, res) => {
    const { limit, sebelum, level, jenis } = req.query;
    const hasil = db.getKejadian({
      limit: limit ? Number(limit) : 50,
      sebelum: sebelum ? Number(sebelum) : null,
      level: level || null,
      jenis: jenis || null,
    });
    res.json(hasil);
  });

  // GET /api/kejadian.csv?level=...&jenis=...
  router.get('/kejadian.csv', (req, res) => {
    const { level, jenis } = req.query;
    const rows = db.getSemuaKejadianUntukCsv({
      level: level || null,
      jenis: jenis || null,
    });

    const header = ['ID', 'Waktu (ISO)', 'Timestamp', 'Perangkat', 'Jenis', 'Level', 'Judul', 'Detail'];
    const lines = [header.join(',')];

    for (const r of rows) {
      lines.push(
        [
          r.id,
          new Date(r.ts).toISOString(),
          r.ts,
          r.device_id,
          r.jenis,
          r.level,
          r.judul,
          r.detail ?? '',
        ]
          .map(escapeCsv)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="ignite-log-kejadian.csv"');
    // UTF-8 BOM agar Excel membaca karakter khusus dengan benar
    res.send('\uFEFF' + lines.join('\r\n'));
  });

  // GET /api/telemetri?menit=60&device_id=esp32-01
  router.get('/telemetri', (req, res) => {
    const deviceId = req.query.device_id || defaultDeviceId;
    if (!perangkat[deviceId]) {
      return res.status(404).json({ ok: false, pesan: 'Perangkat tidak ditemukan' });
    }
    const menit = req.query.menit ? Number(req.query.menit) : 60;
    const items = db.getTelemetriHistoris({ deviceId, menit });
    res.json({ device_id: deviceId, menit, items });
  });

  // POST /api/kontrol { device_id, aksi, nilai }
  router.post('/kontrol', async (req, res) => {
    const deviceId = req.body?.device_id || defaultDeviceId;
    const aksi = req.body?.aksi;
    const nilai = req.body?.nilai;

    if (!perangkat[deviceId]) {
      return res.status(400).json({ ok: false, pesan: 'Perangkat tidak terdaftar' });
    }
    if (!aksi || !AKSI_VALID[aksi] || !AKSI_VALID[aksi].has(nilai)) {
      return res.status(400).json({
        ok: false,
        pesan: `Perintah tidak valid (${aksi}: ${nilai})`,
      });
    }

    const ack = await mqttClient.kirimPerintah(deviceId, aksi, nilai);

    if (ack && ack.__broker_offline) {
      return res.status(503).json({
        ok: false,
        pesan: 'Server belum terhubung ke broker MQTT',
      });
    }

    if (!ack) {
      return res.status(504).json({
        ok: false,
        pesan: 'Perangkat tidak merespons (timeout 3 detik)',
      });
    }

    if (!ack.ok) {
      return res.status(409).json({
        ok: false,
        id: ack.id,
        pesan: ack.pesan || 'Perintah ditolak oleh perangkat',
      });
    }

    kejadian.tanganiAksiKontrol(deviceId, Date.now(), aksi, nilai);
    return res.status(200).json({
      ok: true,
      id: ack.id,
      pesan: ack.pesan || 'Perintah berhasil dijalankan',
    });
  });

  return router;
}

module.exports = { buatRouter };
