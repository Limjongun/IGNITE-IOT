/* ==========================================================================
   IGNITE — Aplikasi Dashboard Utama (Socket.IO, State, Render, Suara Alert)
   ========================================================================== */

(function () {
  const { formatRelatif, formatWaktuLog, formatUptime } = window.IgniteWaktu;
  const { setGauge, renderPenandaAmbang } = window.IgniteGauge;
  const { buatKontrol, tampilkanToast } = window.IgniteKontrol;

  const IKON_HERO = {
    aman: `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
        <path d="m9 12 2 2 4-4"/>
      </svg>`,
    waspada: `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/>
        <path d="M12 9v4"/>
        <path d="M12 17h.01"/>
      </svg>`,
    bahaya: `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>
      </svg>`,
    offline: `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <line x1="2" y1="2" x2="22" y2="22"/>
        <path d="M8.5 16.5a5 5 0 0 1 7 0"/>
        <path d="M2 8.82a15 15 0 0 1 4.17-2.65"/>
        <path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/>
        <path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/>
        <path d="M5 13a10 10 0 0 1 5.24-2.76"/>
        <line x1="12" y1="20" x2="12.01" y2="20"/>
      </svg>`,
  };

  // State global dashboard
  const state = {
    perangkat: [],
    kejadian: [],
    bufferAsap: [], // { ts, asap } selama 65 detik terakhir untuk chip delta 60 dtk
    temaSebelumnya: 'offline',
    suaraAktif: false,
    audioCtx: null,
  };

  // Referensi elemen DOM
  const elStatusKoneksi = document.getElementById('status-koneksi');
  const elTeksKoneksi = document.getElementById('teks-koneksi');
  const elPembaruan = document.getElementById('pembaruan-terakhir');
  const elSensorWaktu = document.getElementById('sensor-waktu');
  const elBannerOfflineWaktu = document.getElementById('banner-offline-waktu');

  const elHeroIkon = document.getElementById('hero-ikon');
  const elHeroStatus = document.getElementById('hero-status');
  const elHeroSubjudul = document.getElementById('hero-subjudul');
  const elJumlahArea = document.getElementById('jumlah-area');
  const elAlarmPill = document.getElementById('alarm-pill');
  const elStatusAlarm = document.getElementById('status-alarm');

  const elBagianSensor = document.getElementById('bagian-sensor');
  const elGaugeSuhu = document.getElementById('gauge-suhu');
  const elNilaiSuhu = document.getElementById('nilai-suhu');
  const elLabelSuhu = document.getElementById('label-suhu');
  const elChipLembap = document.getElementById('chip-lembap');
  const elSkalaAmbangSuhu = document.getElementById('skala-ambang-suhu');

  const elGaugeAsap = document.getElementById('gauge-asap');
  const elNilaiAsap = document.getElementById('nilai-asap');
  const elLabelAsap = document.getElementById('label-asap');
  const elChipDeltaAsap = document.getElementById('chip-delta-asap');
  const elSkalaAmbangAsap = document.getElementById('skala-ambang-asap');

  const elDaftarZona = document.getElementById('daftar-zona');
  const elChipFirmware = document.getElementById('chip-firmware');
  const elStatVentilasi = document.getElementById('stat-ventilasi');
  const elStatUptime = document.getElementById('stat-uptime');
  const elDaftarLog = document.getElementById('daftar-log');

  const btnSuara = document.getElementById('btn-suara');
  const elIkonSuara = document.getElementById('ikon-suara');
  const elTeksSuara = document.getElementById('teks-suara');

  function getPerangkatUtama() {
    return state.perangkat[0] || null;
  }

  function getAmbang(dev) {
    const info = dev?.info || {};
    const fiturPanas = info.fitur?.panas !== false;
    return {
      asap: Number(info.ambang_asap ?? 2000),
      suhuWaspada: Number(info.ambang_suhu_waspada ?? (fiturPanas ? 40 : 50)),
      suhuApi: Number(info.ambang_suhu_api ?? 50),
      fiturPanas,
    };
  }

  function petaStatusKeTema(dev) {
    if (!dev || !dev.online) return 'offline';
    const s = dev.telemetri?.status || dev.status || 'AMAN';
    if (s === 'API') return 'bahaya';
    if (s === 'ASAP' || s === 'PANAS') return 'waspada';
    return 'aman';
  }

  function petaStatusKeLabel(dev) {
    if (!dev || !dev.online) return 'OFFLINE';
    const s = dev.telemetri?.status || dev.status || 'AMAN';
    if (s === 'API') return 'BAHAYA';
    if (s === 'ASAP' || s === 'PANAS') return 'WASPADA';
    return 'AMAN';
  }

  function subjudulUntukPerangkat(dev) {
    if (!dev || !dev.online) {
      if (dev?.terakhir_dilihat) {
        return `Koneksi perangkat terputus · menampilkan pembacaan terakhir (${formatRelatif(dev.terakhir_dilihat)})`;
      }
      return 'Menunggu data telemetri pertama dari perangkat ESP32...';
    }
    const tel = dev.telemetri;
    const s = tel?.status || dev.status || 'AMAN';
    if (s === 'API') {
      return `Bahaya kebakaran terdeteksi! Suhu kritis (${tel?.suhu ?? '--'}°C), ventilasi terbuka penuh 180°`;
    }
    if (s === 'ASAP') {
      return `Kadar asap melewati ambang (${tel?.asap ?? '--'} ADC), ventilasi dibuka otomatis 90°`;
    }
    if (s === 'PANAS') {
      return `Suhu ruangan meningkat di atas ambang waspada (${tel?.suhu ?? '--'}°C), ventilasi dibuka otomatis 90°`;
    }
    if (tel?.mode_ventilasi === 'manual') {
      return `Semua parameter normal · ventilasi sedang dibuka manual (${tel.ventilasi}°)`;
    }
    return 'Semua parameter suhu dan asap berada dalam batas normal';
  }

  // ==================== SUARA PERINGATAN OPSIONAL (WEB AUDIO API) ====================
  function bunyikanSirineBahaya() {
    if (!state.suaraAktif) return;
    try {
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextCtor) return;
      if (!state.audioCtx) state.audioCtx = new AudioContextCtor();
      if (state.audioCtx.state === 'suspended') state.audioCtx.resume();

      const ctx = state.audioCtx;
      const now = ctx.currentTime;
      for (let i = 0; i < 3; i++) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(880, now + i * 0.28);
        osc.frequency.linearRampToValueAtTime(1320, now + i * 0.28 + 0.18);

        gain.gain.setValueAtTime(0.001, now + i * 0.28);
        gain.gain.exponentialRampToValueAtTime(0.14, now + i * 0.28 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.28 + 0.22);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.28);
        osc.stop(now + i * 0.28 + 0.24);
      }
    } catch {
      // Abaikan bila browser membatasi audio
    }
  }

  btnSuara.addEventListener('click', () => {
    state.suaraAktif = !state.suaraAktif;
    btnSuara.classList.toggle('aktif', state.suaraAktif);
    btnSuara.setAttribute('aria-pressed', String(state.suaraAktif));
    elIkonSuara.textContent = state.suaraAktif ? '🔔' : '🔇';
    elTeksSuara.textContent = state.suaraAktif ? 'Suara Aktif' : 'Aktifkan Suara';

    if (state.suaraAktif) {
      try {
        const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
        if (AudioContextCtor && !state.audioCtx) state.audioCtx = new AudioContextCtor();
        if (state.audioCtx?.state === 'suspended') state.audioCtx.resume();
      } catch {}
      tampilkanToast('Suara notifikasi bahaya diaktifkan', 'sukses');
    } else {
      tampilkanToast('Suara notifikasi dimatikan', 'info');
    }
  });

  // ==================== BUFFER DELTA ASAP 60 DETIK ====================
  function catatBufferAsap(ts, asap) {
    state.bufferAsap.push({ ts, asap });
    const batas = ts - 65_000;
    while (state.bufferAsap.length > 2 && state.bufferAsap[0].ts < batas) {
      state.bufferAsap.shift();
    }
  }

  function hitungDeltaAsap(sekarangAsap) {
    if (state.bufferAsap.length < 2 || sekarangAsap === null || sekarangAsap === undefined) {
      return null;
    }
    const ref = state.bufferAsap[0];
    return sekarangAsap - ref.asap;
  }

  // ==================== KONTROL DARURAT ====================
  const kontrol = buatKontrol(() => ({
    perangkatUtama: getPerangkatUtama(),
  }));

  // ==================== RENDER PENANDA AMBANG ====================
  function renderSemuaPenandaAmbang(dev) {
    const ambang = getAmbang(dev);
    const penandaSuhu = [];
    if (ambang.fiturPanas && ambang.suhuWaspada < ambang.suhuApi) {
      penandaSuhu.push({
        nilai: ambang.suhuWaspada,
        label: `Ambang Waspada (${ambang.suhuWaspada}°C)`,
      });
    }
    penandaSuhu.push({
      nilai: ambang.suhuApi,
      kelas: 'api',
      label: `Ambang Bahaya/Api (${ambang.suhuApi}°C)`,
    });
    renderPenandaAmbang(elGaugeSuhu, 0, 100, penandaSuhu);
    elSkalaAmbangSuhu.textContent =
      ambang.fiturPanas && ambang.suhuWaspada < ambang.suhuApi
        ? `Ambang ${ambang.suhuWaspada}° / ${ambang.suhuApi}°`
        : `Ambang ${ambang.suhuApi}°C`;

    renderPenandaAmbang(elGaugeAsap, 0, 4095, [
      { nilai: ambang.asap, kelas: 'api', label: `Ambang Asap (${ambang.asap} ADC)` },
    ]);
    elSkalaAmbangAsap.textContent = `Ambang ${ambang.asap} ADC`;
  }

  // ==================== RENDER UTAMA ====================
  function renderWaktu() {
    const dev = getPerangkatUtama();
    const ts = dev?.telemetri?.ts || dev?.terakhir_dilihat || null;
    const relatif = formatRelatif(ts);

    elPembaruan.textContent = ts ? relatif : 'Menunggu data...';
    if (!ts) {
      elSensorWaktu.textContent = 'Belum ada data';
      elBannerOfflineWaktu.textContent = '';
    } else if (!dev.online) {
      elSensorWaktu.textContent = `Data terakhir ${relatif}`;
      elBannerOfflineWaktu.textContent = `Terakhir aktif: ${relatif}`;
    } else {
      elSensorWaktu.textContent = `Diperbarui ${relatif.toLowerCase()}`;
      elBannerOfflineWaktu.textContent = '';
    }
  }

  function renderHeaderDanHero(dev) {
    const online = Boolean(dev?.online);
    const tema = petaStatusKeTema(dev);
    const labelStatus = petaStatusKeLabel(dev);

    // Ganti tema <body>
    document.body.dataset.tema = tema;

    // Bunyikan peringatan suara sekali saat baru masuk BAHAYA
    if (tema === 'bahaya' && state.temaSebelumnya !== 'bahaya') {
      bunyikanSirineBahaya();
    }
    state.temaSebelumnya = tema;

    // Indikator koneksi header
    elStatusKoneksi.classList.toggle('online', online);
    elStatusKoneksi.classList.toggle('offline', !online);
    elTeksKoneksi.textContent = online ? 'PERANGKAT TERHUBUNG' : 'PERANGKAT TERPUTUS';

    // Hero status
    elHeroIkon.innerHTML = IKON_HERO[tema] || IKON_HERO.offline;
    elHeroStatus.textContent = labelStatus;
    elHeroSubjudul.textContent = subjudulUntukPerangkat(dev);

    // Area terpantau
    const nArea = state.perangkat.length;
    elJumlahArea.textContent = `${nArea} Area`;

    // Status alarm
    if (!online || !dev?.telemetri) {
      elAlarmPill.dataset.alarm = 'offline';
      elStatusAlarm.textContent = 'Terputus';
    } else {
      const alarm = dev.telemetri.alarm || 'siaga';
      elAlarmPill.dataset.alarm = alarm;
      if (alarm === 'aktif') elStatusAlarm.textContent = 'Aktif';
      else if (alarm === 'senyap') elStatusAlarm.textContent = 'Disenyapkan';
      else elStatusAlarm.textContent = 'Siaga';
    }
  }

  function renderSensor(dev) {
    const online = Boolean(dev?.online);
    const tel = dev?.telemetri || null;
    const ambang = getAmbang(dev);

    elBagianSensor.classList.toggle('offline-dim', !online);

    // --- KARTU SUHU ---
    if (!tel) {
      setGauge(elGaugeSuhu, 0, 0, 100, 'offline');
      elNilaiSuhu.textContent = '--';
      elLabelSuhu.textContent = 'Offline';
      elLabelSuhu.className = 'gauge-status-pil offline';
      elChipLembap.textContent = '💧 --%';
    } else if (tel.dht_ok === false) {
      setGauge(elGaugeSuhu, tel.suhu, 0, 100, 'error');
      elNilaiSuhu.textContent = tel.suhu !== null ? Number(tel.suhu).toFixed(1) : '--';
      elLabelSuhu.textContent = 'Sensor error';
      elLabelSuhu.className = 'gauge-status-pil error';
      elChipLembap.textContent = '💧 Error';
    } else {
      const ambangAbnormal = ambang.fiturPanas ? ambang.suhuWaspada : ambang.suhuApi;
      const abnormal = tel.suhu >= ambangAbnormal;
      const mode = !online ? 'offline' : abnormal ? 'abnormal' : 'normal';
      setGauge(elGaugeSuhu, tel.suhu, 0, 100, mode);
      elNilaiSuhu.textContent = Number(tel.suhu).toFixed(1).replace(/\.0$/, '');
      elLabelSuhu.textContent = abnormal ? 'Abnormal' : 'Normal';
      elLabelSuhu.className = `gauge-status-pil ${abnormal ? 'abnormal' : 'normal'}`;
      elChipLembap.textContent =
        tel.lembap !== null && tel.lembap !== undefined
          ? `💧 ${Math.round(tel.lembap)}%`
          : '💧 --%';
    }

    // --- KARTU ASAP ---
    if (!tel) {
      setGauge(elGaugeAsap, 0, 0, 4095, 'offline');
      elNilaiAsap.textContent = '--';
      elLabelAsap.textContent = 'Offline';
      elLabelAsap.className = 'gauge-status-pil offline';
      elChipDeltaAsap.textContent = '— 0';
      elChipDeltaAsap.className = 'chip-kecil';
    } else {
      const abnormal = tel.asap >= ambang.asap;
      const mode = !online ? 'offline' : abnormal ? 'abnormal' : 'normal';
      setGauge(elGaugeAsap, tel.asap, 0, 4095, mode);
      elNilaiAsap.textContent = String(tel.asap);
      elLabelAsap.textContent = abnormal ? 'Abnormal' : 'Normal';
      elLabelAsap.className = `gauge-status-pil ${abnormal ? 'abnormal' : 'normal'}`;

      const delta = hitungDeltaAsap(tel.asap);
      if (delta === null || delta === 0) {
        elChipDeltaAsap.textContent = '— 0';
        elChipDeltaAsap.className = 'chip-kecil';
      } else if (delta > 0) {
        elChipDeltaAsap.textContent = `▲ ${delta}`;
        elChipDeltaAsap.className = 'chip-kecil naik';
      } else {
        elChipDeltaAsap.textContent = `▼ ${Math.abs(delta)}`;
        elChipDeltaAsap.className = 'chip-kecil turun';
      }
    }

    // --- KARTU ZONA & MINI STAT ---
    elChipFirmware.textContent = dev?.info?.firmware ? `v${dev.info.firmware}` : 'ESP32';
    elStatVentilasi.textContent = tel
      ? `${tel.ventilasi}° (${tel.mode_ventilasi === 'manual' ? 'Manual' : 'Otomatis'})`
      : '--°';
    elStatUptime.textContent = tel && online ? formatUptime(tel.uptime) : '--';

    elDaftarZona.innerHTML = '';
    for (const item of state.perangkat) {
      const temaZona = petaStatusKeTema(item);
      const labelZona = petaStatusKeLabel(item);

      const baris = document.createElement('div');
      baris.className = 'item-zona';

      const kiri = document.createElement('div');
      kiri.className = 'zona-kiri';

      const nomor = document.createElement('span');
      nomor.className = 'zona-nomor';
      nomor.textContent = item.nomor || '01';

      const teks = document.createElement('div');
      const nama = document.createElement('div');
      nama.className = 'zona-nama';
      nama.textContent = item.zona;

      const meta = document.createElement('div');
      meta.className = 'zona-meta';
      meta.textContent = item.online
        ? `${item.sensor} · ${item.device_id}`
        : `${item.sensor} · Terputus`;

      teks.appendChild(nama);
      teks.appendChild(meta);
      kiri.appendChild(nomor);
      kiri.appendChild(teks);

      const badge = document.createElement('span');
      badge.className = `badge-status ${temaZona}`;
      badge.textContent = labelZona;

      baris.appendChild(kiri);
      baris.appendChild(badge);
      elDaftarZona.appendChild(baris);
    }
  }

  function renderLog() {
    elDaftarLog.innerHTML = '';
    const daftar = state.kejadian.slice(0, 4);

    if (!daftar.length) {
      const li = document.createElement('li');
      li.className = 'log-kosong';
      li.textContent = 'Belum ada catatan kejadian.';
      elDaftarLog.appendChild(li);
      return;
    }

    for (const item of daftar) {
      const li = document.createElement('li');
      li.className = 'baris-log';

      const dot = document.createElement('span');
      dot.className = `log-dot ${item.level || 'info'}`;
      dot.setAttribute('aria-hidden', 'true');

      const konten = document.createElement('div');
      konten.className = 'log-konten';

      const judul = document.createElement('span');
      judul.className = 'log-judul';
      judul.textContent = item.judul;

      const detail = document.createElement('span');
      detail.className = 'log-detail';
      detail.textContent = item.detail || '';

      konten.appendChild(judul);
      if (item.detail) konten.appendChild(detail);

      const waktu = document.createElement('span');
      waktu.className = 'log-waktu';
      waktu.textContent = formatWaktuLog(item.ts);
      waktu.title = new Date(item.ts).toLocaleString('id-ID');

      li.appendChild(dot);
      li.appendChild(konten);
      li.appendChild(waktu);
      elDaftarLog.appendChild(li);
    }
  }

  function renderSemua() {
    const dev = getPerangkatUtama();
    renderSemuaPenandaAmbang(dev);
    renderHeaderDanHero(dev);
    renderSensor(dev);
    renderWaktu();
    kontrol.render();
    renderLog();
  }

  // ==================== AMBIL SNAPSHOT & SOCKET.IO ====================
  async function muatSnapshot() {
    try {
      const res = await fetch('/api/snapshot');
      if (!res.ok) return;
      const snap = await res.json();
      state.perangkat = Array.isArray(snap.perangkat) ? snap.perangkat : [];
      state.kejadian = Array.isArray(snap.kejadian) ? snap.kejadian : [];

      const utama = getPerangkatUtama();
      if (utama?.telemetri?.ts && Number.isInteger(utama.telemetri.asap)) {
        catatBufferAsap(utama.telemetri.ts, utama.telemetri.asap);
      }

      renderSemua();
    } catch (err) {
      console.error('Gagal mengambil snapshot:', err);
    }
  }

  function cariPerangkat(deviceId) {
    return state.perangkat.find((p) => p.device_id === deviceId) || null;
  }

  const socket = io();
  let pernahTerhubung = false;

  socket.on('connect', () => {
    if (pernahTerhubung) {
      tampilkanToast('Terhubung kembali ke server dashboard', 'sukses');
    }
    pernahTerhubung = true;
    // Ambil snapshot ulang setiap connect / reconnect agar tidak ada data bolong
    muatSnapshot();
  });

  socket.on('disconnect', () => {
    tampilkanToast('Koneksi ke server terputus, mencoba menyambung ulang...', 'error');
  });

  socket.on('telemetri', (data) => {
    const dev = cariPerangkat(data.device_id);
    if (!dev) return;

    dev.online = true;
    dev.status = data.status;
    dev.terakhir_dilihat = data.ts;
    dev.telemetri = data;

    if (dev === getPerangkatUtama()) {
      catatBufferAsap(data.ts, data.asap);
    }

    renderHeaderDanHero(getPerangkatUtama());
    renderSensor(getPerangkatUtama());
    renderWaktu();
    kontrol.render();
  });

  socket.on('perangkat', (ev) => {
    const dev = cariPerangkat(ev.device_id);
    if (!dev) return;

    dev.online = Boolean(ev.online);
    if (ev.terakhir_dilihat) dev.terakhir_dilihat = ev.terakhir_dilihat;

    renderHeaderDanHero(getPerangkatUtama());
    renderSensor(getPerangkatUtama());
    renderWaktu();
    kontrol.render();
  });

  socket.on('info', (info) => {
    const dev = cariPerangkat(info.device_id);
    if (!dev) return;
    dev.info = info;
    renderSemuaPenandaAmbang(getPerangkatUtama());
    renderSensor(getPerangkatUtama());
    kontrol.render();
  });

  socket.on('kejadian', (item) => {
    // Hindari duplikasi ID
    state.kejadian = [item, ...state.kejadian.filter((k) => k.id !== item.id)].slice(0, 10);
    renderLog();
  });

  // Perbarui teks waktu relatif setiap 1 detik di browser
  setInterval(() => {
    renderWaktu();
    // Perbarui waktu di log bila berganti hari / menit
    if (state.kejadian.length) renderLog();
  }, 1000);

  // Muat awal langsung
  muatSnapshot();
})();
