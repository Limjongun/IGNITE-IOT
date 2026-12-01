/* ==========================================================================
   IGNITE — Helper Format Waktu (Relatif, Log Kejadian, Uptime)
   ========================================================================== */

window.IgniteWaktu = (function () {
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  /**
   * Format waktu relatif untuk "Pembaruan terakhir":
   * "Baru saja" (< 3 dtk), "12 detik lalu", "3 menit lalu", "2 jam lalu"
   */
  function formatRelatif(ts, sekarang = Date.now()) {
    if (!ts) return 'Belum ada data';
    const selisihDetik = Math.max(0, Math.floor((sekarang - ts) / 1000));
    if (selisihDetik < 3) return 'Baru saja';
    if (selisihDetik < 60) return `${selisihDetik} detik lalu`;
    const menit = Math.floor(selisihDetik / 60);
    if (menit < 60) return `${menit} menit lalu`;
    const jam = Math.floor(menit / 60);
    if (jam < 24) return `${jam} jam lalu`;
    const hari = Math.floor(jam / 24);
    return `${hari} hari lalu`;
  }

  /**
   * Format waktu baris Log Kejadian (sesuai Figma):
   * Hari ini -> "HH.mm" (mis. "11.01")
   * Kemarin  -> "Kemarin"
   * Lebih lama -> "dd/MM" (mis. "28/11")
   */
  function formatWaktuLog(ts, sekarang = Date.now()) {
    if (!ts) return '-';
    const d = new Date(ts);
    const now = new Date(sekarang);

    const awalHariIni = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const awalKemarin = awalHariIni - 24 * 60 * 60 * 1000;

    if (ts >= awalHariIni) {
      return `${pad2(d.getHours())}.${pad2(d.getMinutes())}`;
    }
    if (ts >= awalKemarin) {
      return 'Kemarin';
    }
    return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
  }

  /**
   * Format lengkap untuk tabel halaman riwayat: "dd/MM/yyyy HH:mm:ss"
   */
  function formatLengkap(ts) {
    if (!ts) return '-';
    const d = new Date(ts);
    return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  /**
   * Format jam singkat untuk sumbu grafik: "HH:mm"
   */
  function formatJamMenit(ts) {
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  /**
   * Format uptime ESP32 (ms) menjadi ringkas: "1j 24m" atau "45 dtk"
   */
  function formatUptime(ms) {
    if (ms === null || ms === undefined || Number.isNaN(Number(ms))) return '--';
    const totalDetik = Math.max(0, Math.floor(Number(ms) / 1000));
    const jam = Math.floor(totalDetik / 3600);
    const menit = Math.floor((totalDetik % 3600) / 60);
    const detik = totalDetik % 60;
    if (jam > 0) return `${jam}j ${menit}m`;
    if (menit > 0) return `${menit}m ${detik}d`;
    return `${detik} dtk`;
  }

  return {
    formatRelatif,
    formatWaktuLog,
    formatLengkap,
    formatJamMenit,
    formatUptime,
  };
})();
