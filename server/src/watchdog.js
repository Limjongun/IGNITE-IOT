function mulaiWatchdog({ db, kejadian, staleMs = 5000, intervalMs = 1000 }) {
  const timer = setInterval(() => {
    const sekarang = Date.now();
    const daftar = db.getSemuaPerangkat();

    for (const dev of daftar) {
      if (dev.online && dev.terakhir_dilihat && sekarang - dev.terakhir_dilihat > staleMs) {
        console.warn(
          `[WATCHDOG] ${dev.device_id} tidak mengirim data selama ${sekarang - dev.terakhir_dilihat} ms -> terputus`
        );
        kejadian.tanganiWatchdogTerputus(dev.device_id, sekarang, dev.terakhir_dilihat);
      }
    }
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    hentikan() {
      clearInterval(timer);
    },
  };
}

module.exports = { mulaiWatchdog };
