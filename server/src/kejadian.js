const DHT_GAGAL_MS = 5000;
const STATUS_VALID = ['AMAN', 'ASAP_SAJA', 'SUHU_SAJA', 'BAHAYA'];

function buatManajerKejadian({ db, io, perangkatKonfig = {} }) {
  const dhtGagalSejak = new Map();
  const dhtGagalTercatat = new Map();
  const lwtTercatat = new Map();
  const staleTercatat = new Map();
  const aiAnomaliTerakhir = new Map();
  const AI_COOLDOWN_MS = 60_000;

  function namaZonaRingkas(deviceId) {
    const zona = perangkatKonfig[deviceId]?.zona || deviceId;
    return zona.replace(/^Ruang\s+/i, '');
  }

  function catat(deviceId, { ts, jenis, judul, detail, level }) {
    const row = db.tambahKejadian({
      device_id: deviceId,
      ts,
      jenis,
      judul,
      detail,
      level,
    });
    io.emit('kejadian', row);
    return row;
  }

  function tanganiOnline(deviceId, isOnline, ts) {
    const prev = db.getPerangkat(deviceId);
    const zona = namaZonaRingkas(deviceId);

    db.setOnlinePerangkat(deviceId, isOnline, ts);

    const terakhirDilihat = isOnline ? ts : (prev?.terakhir_dilihat ?? ts);
    io.emit('perangkat', {
      device_id: deviceId,
      online: isOnline,
      terakhir_dilihat: terakhirDilihat,
    });

    if (isOnline) {
      lwtTercatat.set(deviceId, false);
      staleTercatat.set(deviceId, false);
      if (!prev?.online) {
        catat(deviceId, {
          ts,
          jenis: 'koneksi',
          judul: 'Sistem Diaktifkan',
          detail: zona,
          level: 'info',
        });
      }
    } else {
      // Last Will "0" dari broker
      const pernahAktif = Boolean(prev?.online) || Boolean(staleTercatat.get(deviceId));
      if (pernahAktif && !lwtTercatat.get(deviceId)) {
        lwtTercatat.set(deviceId, true);
        catat(deviceId, {
          ts,
          jenis: 'koneksi',
          judul: 'Sistem Dimatikan',
          detail: zona,
          level: 'waspada',
        });
      }
    }
  }

  function tanganiWatchdogTerputus(deviceId, ts, terakhirDilihat) {
    const zona = namaZonaRingkas(deviceId);
    db.setOnlinePerangkat(deviceId, false, terakhirDilihat);

    io.emit('perangkat', {
      device_id: deviceId,
      online: false,
      terakhir_dilihat: terakhirDilihat,
      alasan: 'timeout',
    });

    if (!staleTercatat.get(deviceId)) {
      staleTercatat.set(deviceId, true);
      catat(deviceId, {
        ts,
        jenis: 'koneksi',
        judul: 'Perangkat Terputus',
        detail: `${zona} · koneksi hilang`,
        level: 'waspada',
      });
    }
  }

  function tanganiPerubahanStatus(deviceId, ts, statusBaru, sensor = {}) {
    if (!STATUS_VALID.includes(statusBaru)) return;

    const prev = db.getPerangkat(deviceId);
    const statusLama = prev?.status || null;
    if (statusLama === statusBaru) return;

    db.setStatusPerangkat(deviceId, statusBaru);

    const zona = namaZonaRingkas(deviceId);
    const nilaiAsap = sensor.nilaiAsap ?? sensor.asap ?? prev?.telemetri?.nilaiAsap ?? null;
    const suhu = sensor.suhu ?? prev?.telemetri?.suhu ?? null;

    if (statusBaru === 'ASAP_SAJA') {
      catat(deviceId, {
        ts,
        jenis: 'status',
        judul: 'Asap Terdeteksi',
        detail: nilaiAsap !== null ? `${zona} · ${nilaiAsap} ADC` : zona,
        level: 'waspada',
      });
    } else if (statusBaru === 'SUHU_SAJA') {
      catat(deviceId, {
        ts,
        jenis: 'status',
        judul: 'Suhu Tinggi',
        detail: suhu !== null ? `${zona} · ${Math.round(suhu)}°C` : zona,
        level: 'waspada',
      });
    } else if (statusBaru === 'BAHAYA') {
      const bagian = [zona];
      if (suhu !== null) bagian.push(`${Math.round(suhu)}°C`);
      if (nilaiAsap !== null) bagian.push(`${nilaiAsap} ADC`);
      catat(deviceId, {
        ts,
        jenis: 'status',
        judul: 'Bahaya: Asap + Suhu Tinggi',
        detail: bagian.join(' · '),
        level: 'bahaya',
      });
    } else if (statusBaru === 'AMAN' && statusLama !== null) {
      catat(deviceId, {
        ts,
        jenis: 'status',
        judul: 'Kondisi Kembali Aman',
        detail: zona,
        level: 'info',
      });
    }
  }

  function tanganiTelemetri(deviceId, ts, data) {
    const prev = db.getPerangkat(deviceId);
    const zona = namaZonaRingkas(deviceId);

    // Bila sebelumnya terputus / offline, tandai kembali aktif saat telemetri masuk
    if (!prev?.online) {
      tanganiOnline(deviceId, true, ts);
    }

    // Pastikan perubahan status tercatat walau pesan topik .../status terlambat/hilang
    if (data.status && data.status !== prev?.status) {
      tanganiPerubahanStatus(deviceId, ts, data.status, {
        nilaiAsap: data.nilaiAsap,
        suhu: data.suhu,
      });
    }

    // Pantau kegagalan sensor DHT22 > 5 detik berturut-turut
    if (data.dht_ok === false) {
      if (!dhtGagalSejak.has(deviceId)) {
        dhtGagalSejak.set(deviceId, ts);
      } else if (
        ts - dhtGagalSejak.get(deviceId) >= DHT_GAGAL_MS &&
        !dhtGagalTercatat.get(deviceId)
      ) {
        dhtGagalTercatat.set(deviceId, true);
        catat(deviceId, {
          ts,
          jenis: 'sensor',
          judul: 'Sensor Suhu Gagal Dibaca',
          detail: zona,
          level: 'waspada',
        });
      }
    } else {
      dhtGagalSejak.delete(deviceId);
      dhtGagalTercatat.set(deviceId, false);
    }
  }

  function tanganiAksiKontrol(deviceId, ts, aksi, nilai) {
    const zona = namaZonaRingkas(deviceId);
    const petaJudul = {
      'ventilasi:buka': 'Ventilasi Dibuka Manual',
      'ventilasi:otomatis': 'Ventilasi Kembali Otomatis',
      'alarm:senyap': 'Alarm Disenyapkan',
      'alarm:aktifkan': 'Alarm Diaktifkan Kembali',
      'pompa:nyala': 'Pompa Air Dinyalakan',
      'pompa:mati': 'Pompa Air Dimatikan',
    };
    const judul = petaJudul[`${aksi}:${nilai}`] || `Kontrol ${aksi}: ${nilai}`;
    catat(deviceId, {
      ts,
      jenis: 'kontrol',
      judul,
      detail: `${zona} · dari dashboard`,
      level: 'info',
    });
  }

  function tanganiAnomaliAi(deviceId, ts, data, hasilAi) {
    // Hanya catat peringatan dini saat status alat masih AMAN agar tidak menduplikasi log status bahaya/waspada
    if (!hasilAi?.anomali?.terdeteksi || data.status !== 'AMAN') return;
    const prevTs = aiAnomaliTerakhir.get(deviceId) || 0;
    if (ts - prevTs < AI_COOLDOWN_MS) return;

    aiAnomaliTerakhir.set(deviceId, ts);
    const zona = namaZonaRingkas(deviceId);
    catat(deviceId, {
      ts,
      jenis: 'ai',
      judul: 'Peringatan Dini AI: Anomali Sensor',
      detail: `${zona} · ${hasilAi.anomali.alasan}`,
      level: 'waspada',
    });
  }

  return {
    tanganiOnline,
    tanganiWatchdogTerputus,
    tanganiPerubahanStatus,
    tanganiTelemetri,
    tanganiAksiKontrol,
    tanganiAnomaliAi,
  };
}

module.exports = { buatManajerKejadian };
