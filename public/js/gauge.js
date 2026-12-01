/* ==========================================================================
   IGNITE — Komponen Gauge SVG Setengah Lingkaran (tanpa library eksternal)
   ========================================================================== */

window.IgniteGauge = (function () {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const CX = 60;
  const CY = 62;
  const R = 50;

  /**
   * Perbarui panjang busur dan kelas status warna (normal | abnormal | error | offline)
   */
  function setGauge(el, nilai, min, max, mode = 'normal') {
    if (!el) return;
    const pathNilai = el.querySelector('.gauge-nilai');
    if (!pathNilai) return;

    const persen =
      nilai === null || nilai === undefined || Number.isNaN(Number(nilai))
        ? 0
        : Math.max(0, Math.min(100, ((Number(nilai) - min) / (max - min)) * 100));

    pathNilai.setAttribute('stroke-dasharray', `${persen.toFixed(2)} 100`);
    pathNilai.classList.remove('normal', 'abnormal', 'error', 'offline');
    pathNilai.classList.add(mode);
  }

  /**
   * Gambar garis penanda ambang batas di sepanjang busur setengah lingkaran.
   * daftarAmbang: Array<{ nilai: number, kelas?: string, label?: string }>
   */
  function renderPenandaAmbang(el, min, max, daftarAmbang = []) {
    if (!el) return;
    const grup = el.querySelector('.gauge-penanda');
    if (!grup) return;

    grup.innerHTML = '';

    for (const item of daftarAmbang) {
      if (item.nilai === null || item.nilai === undefined) continue;
      const t = Math.max(0, Math.min(1, (item.nilai - min) / (max - min)));
      // Sudut: t=0 -> PI (kiri), t=1 -> 0 (kanan)
      const rad = Math.PI * (1 - t);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      const rDalam = R - 6.5;
      const rLuar = R + 6.5;

      const x1 = CX + rDalam * cos;
      const y1 = CY - rDalam * sin;
      const x2 = CX + rLuar * cos;
      const y2 = CY - rLuar * sin;

      const line = document.createElementNS(SVG_NS, 'line');
      line.setAttribute('x1', x1.toFixed(2));
      line.setAttribute('y1', y1.toFixed(2));
      line.setAttribute('x2', x2.toFixed(2));
      line.setAttribute('y2', y2.toFixed(2));
      line.setAttribute('class', `gauge-ambang ${item.kelas || ''}`.trim());

      if (item.label) {
        const title = document.createElementNS(SVG_NS, 'title');
        title.textContent = item.label;
        line.appendChild(title);
      }
      grup.appendChild(line);
    }
  }

  return { setGauge, renderPenandaAmbang };
})();
