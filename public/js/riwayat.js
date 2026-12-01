/* ==========================================================================
   IGNITE — Halaman Riwayat Kejadian & Grafik Historis Telemetri
   ========================================================================== */

(function () {
  const { formatLengkap, formatJamMenit } = window.IgniteWaktu;

  const state = {
    level: '',
    jenis: '',
    menit: 60,
    items: [],
    hasMore: false,
    nextSebelum: null,
    ambang: { asap: 2000, suhuWaspada: 40, suhuApi: 50 },
  };

  const tabelBody = document.getElementById('tabel-body');
  const muatLagiBungkus = document.getElementById('muat-lagi-bungkus');
  const btnMuatLagi = document.getElementById('btn-muat-lagi');
  const filterJenis = document.getElementById('filter-jenis');
  const btnEksporCsv = document.getElementById('btn-ekspor-csv');
  const wadahGrafikSuhu = document.getElementById('wadah-grafik-suhu');
  const wadahGrafikAsap = document.getElementById('wadah-grafik-asap');
  const infoGrafikSuhu = document.getElementById('info-grafik-suhu');
  const infoGrafikAsap = document.getElementById('info-grafik-asap');

  function perbaruiLinkCsv() {
    const params = new URLSearchParams();
    if (state.level) params.set('level', state.level);
    if (state.jenis) params.set('jenis', state.jenis);
    const qs = params.toString();
    btnEksporCsv.href = qs ? `/api/kejadian.csv?${qs}` : '/api/kejadian.csv';
  }

  function buatBarisTabel(item) {
    const tr = document.createElement('tr');

    const tdWaktu = document.createElement('td');
    tdWaktu.textContent = formatLengkap(item.ts);
    tdWaktu.style.whiteSpace = 'nowrap';
    tdWaktu.style.fontVariantNumeric = 'tabular-nums';
    tdWaktu.style.color = 'var(--teks-redup)';

    const tdLevel = document.createElement('td');
    const badge = document.createElement('span');
    const kelasBadge =
      item.level === 'bahaya' ? 'bahaya' : item.level === 'waspada' ? 'waspada' : 'aman';
    badge.className = `badge-status ${kelasBadge}`;
    badge.textContent = item.level;
    tdLevel.appendChild(badge);

    const tdJenis = document.createElement('td');
    const tag = document.createElement('span');
    tag.className = 'tag-jenis';
    tag.textContent = item.jenis;
    tdJenis.appendChild(tag);

    const tdJudul = document.createElement('td');
    tdJudul.textContent = item.judul;
    tdJudul.style.fontWeight = '600';

    const tdDetail = document.createElement('td');
    tdDetail.textContent = item.detail || '-';
    tdDetail.style.color = 'var(--teks-redup)';

    tr.append(tdWaktu, tdLevel, tdJenis, tdJudul, tdDetail);
    return tr;
  }

  function renderTabel() {
    tabelBody.innerHTML = '';
    if (!state.items.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'log-kosong';
      td.textContent = 'Tidak ada kejadian yang sesuai dengan filter.';
      tr.appendChild(td);
      tabelBody.appendChild(tr);
    } else {
      for (const item of state.items) {
        tabelBody.appendChild(buatBarisTabel(item));
      }
    }
    muatLagiBungkus.style.display = state.hasMore ? 'flex' : 'none';
  }

  async function muatKejadian(append = false) {
    const params = new URLSearchParams({ limit: '50' });
    if (state.level) params.set('level', state.level);
    if (state.jenis) params.set('jenis', state.jenis);
    if (append && state.nextSebelum) params.set('sebelum', String(state.nextSebelum));

    btnMuatLagi.disabled = true;
    try {
      const res = await fetch(`/api/kejadian?${params.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      if (append) {
        const existing = new Set(state.items.map((x) => x.id));
        const baru = data.items.filter((x) => !existing.has(x.id));
        state.items = [...state.items, ...baru];
      } else {
        state.items = data.items || [];
      }
      state.hasMore = Boolean(data.has_more);
      state.nextSebelum = data.next_sebelum ?? null;
      renderTabel();
    } finally {
      btnMuatLagi.disabled = false;
    }
  }

  // ==================== GRAFIK SVG HISTORIS ====================
  function gambarGrafikSvg(wadah, points, { minY, maxY, warna, ambangList = [], satuan = '' }) {
    if (!points.length) {
      wadah.className = 'grafik-kosong';
      wadah.textContent = 'Belum ada data telemetri pada rentang waktu ini.';
      return;
    }

    const W = 520;
    const H = 185;
    const padL = 38;
    const padR = 12;
    const padT = 14;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const minTs = points[0].ts;
    const maxTs = points[points.length - 1].ts;
    const spanTs = Math.max(1000, maxTs - minTs);

    const xOf = (ts) =>
      points.length === 1
        ? padL + innerW / 2
        : padL + ((ts - minTs) / spanTs) * innerW;
    const yOf = (v) => {
      const clamped = Math.max(minY, Math.min(maxY, v));
      return padT + innerH - ((clamped - minY) / (maxY - minY)) * innerH;
    };

    const coords = points.map((p) => `${xOf(p.ts).toFixed(1)},${yOf(p.val).toFixed(1)}`);
    const linePath = `M ${coords.join(' L ')}`;
    const areaPath = `${linePath} L ${xOf(maxTs).toFixed(1)},${(padT + innerH).toFixed(1)} L ${xOf(minTs).toFixed(1)},${(padT + innerH).toFixed(1)} Z`;

    const gridYs = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const val = Math.round(minY + t * (maxY - minY));
      const y = yOf(val).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
        <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" fill="#6b7280" font-size="10">${val}</text>
      `;
    });

    const ambangLines = ambangList
      .filter((a) => a.val >= minY && a.val <= maxY)
      .map((a) => {
        const y = yOf(a.val).toFixed(1);
        return `
          <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${a.warna}" stroke-dasharray="4 4" stroke-width="1.2" opacity="0.75"/>
          <text x="${W - padR - 2}" y="${Number(y) - 3}" text-anchor="end" fill="${a.warna}" font-size="9.5" opacity="0.9">${a.label}</text>
        `;
      });

    const tLabelKiri = formatJamMenit(minTs);
    const tLabelTengah = formatJamMenit(minTs + spanTs / 2);
    const tLabelKanan = formatJamMenit(maxTs);
    const gradId = `grad-${Math.random().toString(36).slice(2, 8)}`;

    const lastPt = points[points.length - 1];
    wadah.className = '';
    wadah.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" class="grafik-svg" role="img" aria-label="Grafik historis ${satuan}">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${warna}" stop-opacity="0.32"/>
            <stop offset="100%" stop-color="${warna}" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        ${gridYs.join('')}
        ${ambangLines.join('')}
        <path d="${areaPath}" fill="url(#${gradId})"/>
        <path d="${linePath}" fill="none" stroke="${warna}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        <circle cx="${xOf(lastPt.ts).toFixed(1)}" cy="${yOf(lastPt.val).toFixed(1)}" r="3.5" fill="${warna}" stroke="#050505" stroke-width="1.5"/>
        <text x="${padL}" y="${H - 6}" text-anchor="start" fill="#9ca3af" font-size="10">${tLabelKiri}</text>
        <text x="${padL + innerW / 2}" y="${H - 6}" text-anchor="middle" fill="#9ca3af" font-size="10">${tLabelTengah}</text>
        <text x="${W - padR}" y="${H - 6}" text-anchor="end" fill="#9ca3af" font-size="10">${tLabelKanan}</text>
      </svg>
    `;
  }

  async function muatGrafik() {
    try {
      const res = await fetch(`/api/telemetri?menit=${state.menit}`);
      if (!res.ok) return;
      const data = await res.json();
      const items = data.items || [];

      const ptsSuhu = items
        .filter((r) => typeof r.suhu === 'number')
        .map((r) => ({ ts: r.ts, val: r.suhu }));
      const ptsAsap = items
        .filter((r) => typeof r.asap === 'number')
        .map((r) => ({ ts: r.ts, val: r.asap }));

      if (ptsSuhu.length) {
        const maxS = Math.max(...ptsSuhu.map((p) => p.val));
        const lastS = ptsSuhu[ptsSuhu.length - 1].val;
        infoGrafikSuhu.textContent = `Terakhir ${lastS.toFixed(1)}°C · Puncak ${maxS.toFixed(1)}°C`;
      } else {
        infoGrafikSuhu.textContent = '--';
      }

      if (ptsAsap.length) {
        const maxA = Math.max(...ptsAsap.map((p) => p.val));
        const lastA = ptsAsap[ptsAsap.length - 1].val;
        infoGrafikAsap.textContent = `Terakhir ${lastA} · Puncak ${maxA} ADC`;
      } else {
        infoGrafikAsap.textContent = '--';
      }

      gambarGrafikSvg(wadahGrafikSuhu, ptsSuhu, {
        minY: 0,
        maxY: 100,
        warna: '#f5b400',
        satuan: 'Suhu °C',
        ambangList: [
          { val: state.ambang.suhuWaspada, warna: '#f5b400', label: `Waspada ${state.ambang.suhuWaspada}°C` },
          { val: state.ambang.suhuApi, warna: '#ef233c', label: `Api ${state.ambang.suhuApi}°C` },
        ],
      });

      gambarGrafikSvg(wadahGrafikAsap, ptsAsap, {
        minY: 0,
        maxY: 4095,
        warna: '#22c55e',
        satuan: 'Asap ADC',
        ambangList: [
          { val: state.ambang.asap, warna: '#ef233c', label: `Ambang ${state.ambang.asap}` },
        ],
      });
    } catch (err) {
      console.error('Gagal memuat grafik telemetri:', err);
    }
  }

  // Sinkronkan tema halaman & ambang dengan snapshot perangkat
  async function muatTemaDanAmbang() {
    try {
      const res = await fetch('/api/snapshot');
      if (!res.ok) return;
      const snap = await res.json();
      const dev = snap.perangkat?.[0];
      if (!dev) return;

      if (dev.info) {
        state.ambang.asap = Number(dev.info.ambang_asap ?? 2000);
        state.ambang.suhuWaspada = Number(dev.info.ambang_suhu_waspada ?? 40);
        state.ambang.suhuApi = Number(dev.info.ambang_suhu_api ?? 50);
      }

      if (!dev.online) document.body.dataset.tema = 'offline';
      else if (dev.status === 'API') document.body.dataset.tema = 'bahaya';
      else if (dev.status === 'ASAP' || dev.status === 'PANAS') document.body.dataset.tema = 'waspada';
      else document.body.dataset.tema = 'aman';
    } catch {}
  }

  // Event filter level
  document.querySelectorAll('[data-level]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-level]').forEach((b) => b.classList.remove('aktif'));
      btn.classList.add('aktif');
      state.level = btn.dataset.level;
      perbaruiLinkCsv();
      muatKejadian(false);
    });
  });

  // Event filter jenis
  filterJenis.addEventListener('change', () => {
    state.jenis = filterJenis.value;
    perbaruiLinkCsv();
    muatKejadian(false);
  });

  // Event rentang waktu grafik
  document.querySelectorAll('[data-menit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-menit]').forEach((b) => b.classList.remove('aktif'));
      btn.classList.add('aktif');
      state.menit = Number(btn.dataset.menit);
      muatGrafik();
    });
  });

  btnMuatLagi.addEventListener('click', () => muatKejadian(true));

  // Pembaruan realtime via Socket.IO
  const socket = io();
  socket.on('kejadian', (item) => {
    if (state.level && item.level !== state.level) return;
    if (state.jenis && item.jenis !== state.jenis) return;
    state.items = [item, ...state.items.filter((x) => x.id !== item.id)];
    renderTabel();
  });

  // Inisialisasi
  perbaruiLinkCsv();
  muatTemaDanAmbang().then(() => {
    muatGrafik();
    muatKejadian(false);
  });
})();
