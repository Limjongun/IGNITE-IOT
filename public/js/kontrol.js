/* ==========================================================================
   IGNITE — Kontrol Darurat (Non-optimistis, mengikuti state asli ESP32)
   ========================================================================== */

window.IgniteKontrol = (function () {
  const POWER_SVG = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
      <path d="M18.36 6.64a9 9 0 1 1-12.73 0"/>
      <line x1="12" y1="2" x2="12" y2="12"/>
    </svg>
  `;

  function tampilkanToast(pesan, tipe = 'info') {
    const wadah = document.getElementById('toast-wadah');
    if (!wadah) return;

    const el = document.createElement('div');
    el.className = `toast ${tipe}`;
    const ikon = tipe === 'error' ? '⚠' : tipe === 'sukses' ? '✓' : 'ℹ';

    const spanIkon = document.createElement('span');
    spanIkon.textContent = ikon;
    spanIkon.setAttribute('aria-hidden', 'true');

    const spanTeks = document.createElement('span');
    spanTeks.textContent = pesan;

    el.appendChild(spanIkon);
    el.appendChild(spanTeks);
    wadah.appendChild(el);

    setTimeout(() => {
      el.classList.add('keluar');
      setTimeout(() => el.remove(), 260);
    }, 4200);
  }

  function buatKontrol(getState) {
    const sedangLoading = {
      pompa: false,
      ventilasi: false,
      alarm: false,
    };

    const btnPompa = document.getElementById('btn-pompa');
    const btnVentilasi = document.getElementById('btn-ventilasi');
    const btnAlarm = document.getElementById('btn-alarm');

    const labelPompa = document.getElementById('label-btn-pompa');
    const ketPompa = document.getElementById('ket-btn-pompa');

    const labelVentilasi = document.getElementById('label-btn-ventilasi');
    const ketVentilasi = document.getElementById('ket-btn-ventilasi');

    const labelAlarm = document.getElementById('label-btn-alarm');
    const ketAlarm = document.getElementById('ket-btn-alarm');

    function setIkonTombol(btn, loading) {
      const box = btn.querySelector('.kontrol-ikon-power');
      if (!box) return;
      box.innerHTML = loading ? '<span class="spinner" aria-label="Memproses"></span>' : POWER_SVG;
    }

    function render() {
      const { perangkatUtama } = getState();
      const online = Boolean(perangkatUtama?.online);
      const tel = perangkatUtama?.telemetri || null;
      const info = perangkatUtama?.info || null;
      const status = tel?.status || perangkatUtama?.status || 'AMAN';

      // 1. Pompa Air / Relay (PIN_POMPA = GPIO 19, otomatis AKTIF saat BAHAYA)
      const fiturPompa = info?.fitur?.pompa !== false;
      const pompaNyala = Boolean(tel?.pompa);
      const pompaManual = tel?.mode_pompa === 'manual';
      btnPompa.classList.toggle('loading', sedangLoading.pompa);
      btnPompa.classList.toggle('aktif', online && fiturPompa && pompaNyala);
      setIkonTombol(btnPompa, sedangLoading.pompa);

      if (!fiturPompa) {
        btnPompa.disabled = true;
        labelPompa.textContent = 'Nyalakan Pompa';
        ketPompa.textContent = 'Tidak tersedia pada perangkat ini';
      } else if (!online || !tel) {
        btnPompa.disabled = true;
        labelPompa.textContent = pompaNyala ? 'Matikan Pompa' : 'Nyalakan Pompa';
        ketPompa.textContent = 'Perangkat terputus';
      } else {
        btnPompa.disabled = sedangLoading.pompa;
        labelPompa.textContent = pompaNyala ? 'Matikan Pompa' : 'Nyalakan Pompa';
        if (pompaNyala) {
          ketPompa.textContent =
            status === 'BAHAYA' && !pompaManual
              ? 'Aktif otomatis saat BAHAYA'
              : status === 'BAHAYA'
                ? 'Menyala · tetap aktif selama BAHAYA'
                : 'Menyala manual · mati otomatis setelah 2 menit';
        } else {
          ketPompa.textContent = 'Pompa mati · siap dinyalakan';
        }
      }

      // 2. Ventilasi / Servo (SERVO_TUTUP = 0°, SERVO_BUKA = 90°)
      const modeManual = tel?.mode_ventilasi === 'manual';
      const sudutServo = tel?.sudutServo ?? 0;
      btnVentilasi.classList.toggle('loading', sedangLoading.ventilasi);
      btnVentilasi.classList.toggle('aktif', online && modeManual);
      setIkonTombol(btnVentilasi, sedangLoading.ventilasi);

      if (!online || !tel) {
        btnVentilasi.disabled = true;
        labelVentilasi.textContent = 'Buka Ventilasi';
        ketVentilasi.textContent = 'Perangkat terputus';
      } else {
        btnVentilasi.disabled = sedangLoading.ventilasi;
        labelVentilasi.textContent = modeManual ? 'Kembali Otomatis' : 'Buka Ventilasi';
        if (status === 'BAHAYA') {
          ketVentilasi.textContent = `Terbuka (${sudutServo}°) · terkunci saat BAHAYA`;
        } else if (modeManual) {
          ketVentilasi.textContent = `Mode manual · terbuka ${sudutServo}°`;
        } else {
          ketVentilasi.textContent = `Mode otomatis · posisi ${sudutServo}°`;
        }
      }

      // 3. Alarm / Buzzer (sirene 2 nada, hanya aktif saat BAHAYA)
      const alarm = tel?.alarm || 'siaga';
      const alarmAktif = alarm === 'aktif';
      const alarmSenyap = alarm === 'senyap';
      btnAlarm.classList.toggle('loading', sedangLoading.alarm);
      btnAlarm.classList.toggle('aktif', online && alarmSenyap);
      setIkonTombol(btnAlarm, sedangLoading.alarm);

      if (!online || !tel) {
        btnAlarm.disabled = true;
        labelAlarm.textContent = 'Senyapkan Alarm';
        ketAlarm.textContent = 'Perangkat terputus';
      } else if (alarm === 'siaga') {
        btnAlarm.disabled = true;
        labelAlarm.textContent = 'Senyapkan Alarm';
        ketAlarm.textContent = 'Alarm siaga · sirene hanya berbunyi saat BAHAYA';
      } else if (alarmSenyap) {
        btnAlarm.disabled = sedangLoading.alarm;
        labelAlarm.textContent = 'Aktifkan Alarm';
        ketAlarm.textContent = 'Disenyapkan maks. 5 mnt · pompa & ventilasi tetap aktif';
      } else {
        btnAlarm.disabled = sedangLoading.alarm;
        labelAlarm.textContent = 'Senyapkan Alarm';
        ketAlarm.textContent = alarmAktif
          ? 'Sirene sedang berbunyi · klik untuk senyapkan'
          : 'Siap dikendalikan';
      }
    }

    async function kirim(aksi) {
      const { perangkatUtama } = getState();
      if (!perangkatUtama || !perangkatUtama.online || sedangLoading[aksi]) return;

      const tel = perangkatUtama.telemetri || {};
      let nilai;

      if (aksi === 'pompa') {
        nilai = tel.pompa ? 'mati' : 'nyala';
      } else if (aksi === 'ventilasi') {
        nilai = tel.mode_ventilasi === 'manual' ? 'otomatis' : 'buka';
      } else if (aksi === 'alarm') {
        nilai = tel.alarm === 'senyap' ? 'aktifkan' : 'senyap';
      } else {
        return;
      }

      // Mode non-optimistis: masuk loading, TIDAK mengubah state tombol sebelum ESP32 melapor
      sedangLoading[aksi] = true;
      render();

      try {
        const res = await fetch('/api/kontrol', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            device_id: perangkatUtama.device_id,
            aksi,
            nilai,
          }),
        });

        let body = {};
        try {
          body = await res.json();
        } catch {
          body = {};
        }

        if (res.ok && body.ok) {
          tampilkanToast(body.pesan || 'Perintah diterima perangkat', 'sukses');
        } else {
          tampilkanToast(body.pesan || 'Perangkat tidak merespons', 'error');
        }
      } catch {
        tampilkanToast('Gagal menghubungi server dashboard', 'error');
      } finally {
        sedangLoading[aksi] = false;
        render();
      }
    }

    btnPompa.addEventListener('click', () => kirim('pompa'));
    btnVentilasi.addEventListener('click', () => kirim('ventilasi'));
    btnAlarm.addEventListener('click', () => kirim('alarm'));

    setIkonTombol(btnPompa, false);
    setIkonTombol(btnVentilasi, false);
    setIkonTombol(btnAlarm, false);

    return { render, tampilkanToast };
  }

  return { buatKontrol, tampilkanToast };
})();
