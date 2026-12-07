const fs = require('fs');
const path = require('path');

function bukaSqlite(dbPath) {
  try {
    const BetterSqlite3 = require('better-sqlite3');
    return new BetterSqlite3(dbPath);
  } catch (err) {
    // Fallback ke built-in node:sqlite (Node.js 22+) bila native addon belum terkompilasi
    const { DatabaseSync } = require('node:sqlite');
    const nativeDb = new DatabaseSync(dbPath);
    return {
      pragma(str) {
        nativeDb.exec(`PRAGMA ${str}`);
      },
      exec(sql) {
        return nativeDb.exec(sql);
      },
      prepare(sql) {
        const stmt = nativeDb.prepare(sql);
        return {
          run(...args) {
            return stmt.run(...args);
          },
          get(...args) {
            return stmt.get(...args);
          },
          all(...args) {
            return stmt.all(...args);
          },
        };
      },
      close() {
        return nativeDb.close();
      },
    };
  }
}

function buatDb(dbPath, perangkatKonfig = {}) {
  const dir = path.dirname(path.resolve(dbPath));
  fs.mkdirSync(dir, { recursive: true });

  const db = bukaSqlite(dbPath);
  if (typeof db.pragma === 'function') {
    db.pragma('journal_mode = WAL');
  } else {
    db.exec('PRAGMA journal_mode = WAL');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS telemetri (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id   TEXT    NOT NULL,
      ts          INTEGER NOT NULL,
      nilaiAsap   INTEGER NOT NULL,
      suhu        REAL,
      kelembapan  REAL,
      dht_ok      INTEGER NOT NULL,
      status      TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_telemetri_dev_ts ON telemetri(device_id, ts);

    CREATE TABLE IF NOT EXISTS kejadian (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id  TEXT    NOT NULL,
      ts         INTEGER NOT NULL,
      jenis      TEXT    NOT NULL,
      judul      TEXT    NOT NULL,
      detail     TEXT,
      level      TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_kejadian_ts ON kejadian(ts DESC);

    CREATE TABLE IF NOT EXISTS perangkat (
      device_id         TEXT PRIMARY KEY,
      online            INTEGER NOT NULL DEFAULT 0,
      status            TEXT,
      terakhir_dilihat  INTEGER,
      info_json         TEXT,
      telemetri_json    TEXT
    );
  `);

  // Migrasi otomatis bila DB lama masih memakai kolom asap / lembap
  const kolomTel = db.prepare('PRAGMA table_info(telemetri)').all().map((c) => c.name);
  if (kolomTel.includes('asap') && !kolomTel.includes('nilaiAsap')) {
    db.exec('ALTER TABLE telemetri RENAME COLUMN asap TO nilaiAsap');
  }
  if (kolomTel.includes('lembap') && !kolomTel.includes('kelembapan')) {
    db.exec('ALTER TABLE telemetri RENAME COLUMN lembap TO kelembapan');
  }

  // Migrasi ringan bila tabel perangkat lama belum punya kolom info_json / telemetri_json
  const kolom = db.prepare('PRAGMA table_info(perangkat)').all().map((c) => c.name);
  if (!kolom.includes('info_json')) {
    db.exec('ALTER TABLE perangkat ADD COLUMN info_json TEXT');
  }
  if (!kolom.includes('telemetri_json')) {
    db.exec('ALTER TABLE perangkat ADD COLUMN telemetri_json TEXT');
  }

  // Pastikan setiap perangkat terdaftar di config/perangkat.json ada barisnya
  const stmtSeed = db.prepare(
    'INSERT OR IGNORE INTO perangkat (device_id, online, status, terakhir_dilihat) VALUES (?, 0, NULL, NULL)'
  );
  for (const deviceId of Object.keys(perangkatKonfig)) {
    stmtSeed.run(deviceId);
  }

  const stmtInsertTelemetri = db.prepare(`
    INSERT INTO telemetri (device_id, ts, nilaiAsap, suhu, kelembapan, dht_ok, status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtUpsertPerangkatTelemetri = db.prepare(`
    INSERT INTO perangkat (device_id, online, status, terakhir_dilihat, telemetri_json)
    VALUES (?, 1, ?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      online = 1,
      status = excluded.status,
      terakhir_dilihat = excluded.terakhir_dilihat,
      telemetri_json = excluded.telemetri_json
  `);

  const stmtSetOnline = db.prepare(`
    INSERT INTO perangkat (device_id, online, terakhir_dilihat)
    VALUES (?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      online = excluded.online,
      terakhir_dilihat = COALESCE(excluded.terakhir_dilihat, perangkat.terakhir_dilihat)
  `);

  const stmtSetStatus = db.prepare(`
    INSERT INTO perangkat (device_id, status)
    VALUES (?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      status = excluded.status
  `);

  const stmtSetInfo = db.prepare(`
    INSERT INTO perangkat (device_id, info_json)
    VALUES (?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      info_json = excluded.info_json
  `);

  const stmtGetPerangkat = db.prepare('SELECT * FROM perangkat WHERE device_id = ?');

  const stmtInsertKejadian = db.prepare(`
    INSERT INTO kejadian (device_id, ts, jenis, judul, detail, level)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const stmtHapusTelemetriLama = db.prepare('DELETE FROM telemetri WHERE ts < ?');

  function parseJsonAman(str) {
    if (!str) return null;
    try {
      return JSON.parse(str);
    } catch {
      return null;
    }
  }

  function normalisasiTelemetriLama(tel) {
    if (!tel || typeof tel !== 'object') return null;
    return {
      ...tel,
      nilaiAsap: tel.nilaiAsap ?? tel.asap ?? 0,
      kelembapan: tel.kelembapan ?? tel.lembap ?? null,
      sudutServo: tel.sudutServo ?? tel.ventilasi ?? 0,
    };
  }

  function formatBarisPerangkat(deviceId, row) {
    const meta = perangkatKonfig[deviceId] || {
      zona: deviceId,
      sensor: 'Sensor',
      nomor: '01',
    };
    return {
      device_id: deviceId,
      zona: meta.zona,
      sensor: meta.sensor,
      nomor: meta.nomor,
      online: Boolean(row?.online),
      status: row?.status || null,
      terakhir_dilihat: row?.terakhir_dilihat ?? null,
      info: parseJsonAman(row?.info_json),
      telemetri: normalisasiTelemetriLama(parseJsonAman(row?.telemetri_json)),
    };
  }

  function simpanTelemetri(deviceId, ts, data) {
    const payload = { device_id: deviceId, ts, ...data };
    stmtInsertTelemetri.run(
      deviceId,
      ts,
      data.nilaiAsap,
      data.suhu,
      data.kelembapan ?? null,
      data.dht_ok ? 1 : 0,
      data.status
    );
    stmtUpsertPerangkatTelemetri.run(deviceId, data.status, ts, JSON.stringify(payload));
  }

  function setOnlinePerangkat(deviceId, online, ts) {
    stmtSetOnline.run(deviceId, online ? 1 : 0, online ? ts : null);
  }

  function setStatusPerangkat(deviceId, status) {
    stmtSetStatus.run(deviceId, status);
  }

  function simpanInfo(deviceId, info) {
    stmtSetInfo.run(deviceId, JSON.stringify(info));
  }

  function getPerangkat(deviceId) {
    const row = stmtGetPerangkat.get(deviceId);
    return formatBarisPerangkat(deviceId, row);
  }

  function getSemuaPerangkat() {
    const ids = Object.keys(perangkatKonfig);
    return ids.map((id) => getPerangkat(id));
  }

  function tambahKejadian({ device_id, ts, jenis, judul, detail, level }) {
    const res = stmtInsertKejadian.run(device_id, ts, jenis, judul, detail ?? null, level);
    return {
      id: Number(res.lastInsertRowid),
      device_id,
      ts,
      jenis,
      judul,
      detail: detail ?? null,
      level,
    };
  }

  function getKejadian({ limit = 50, sebelum = null, level = null, jenis = null } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const where = [];
    const params = [];

    if (sebelum !== null && Number.isFinite(Number(sebelum))) {
      where.push('ts < ?');
      params.push(Number(sebelum));
    }
    if (level && ['info', 'waspada', 'bahaya'].includes(level)) {
      where.push('level = ?');
      params.push(level);
    }
    if (jenis && ['status', 'koneksi', 'kontrol', 'sensor', 'ai'].includes(jenis)) {
      where.push('jenis = ?');
      params.push(jenis);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(`SELECT * FROM kejadian ${whereSql} ORDER BY ts DESC, id DESC LIMIT ?`)
      .all(...params, safeLimit + 1);

    const hasMore = rows.length > safeLimit;
    const items = hasMore ? rows.slice(0, safeLimit) : rows;
    const nextSebelum = hasMore && items.length ? items[items.length - 1].ts : null;

    return { items, has_more: hasMore, next_sebelum: nextSebelum };
  }

  function getSemuaKejadianUntukCsv({ level = null, jenis = null, limit = 5000 } = {}) {
    const where = [];
    const params = [];
    if (level && ['info', 'waspada', 'bahaya'].includes(level)) {
      where.push('level = ?');
      params.push(level);
    }
    if (jenis && ['status', 'koneksi', 'kontrol', 'sensor', 'ai'].includes(jenis)) {
      where.push('jenis = ?');
      params.push(jenis);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    return db
      .prepare(`SELECT * FROM kejadian ${whereSql} ORDER BY ts DESC, id DESC LIMIT ?`)
      .all(...params, limit);
  }

  function getTelemetriHistoris({ deviceId, menit = 60 } = {}) {
    const safeMenit = Math.max(1, Math.min(1440, Number(menit) || 60));
    const sejak = Date.now() - safeMenit * 60 * 1000;

    const rows = db
      .prepare(
        `SELECT ts, nilaiAsap, suhu, kelembapan, dht_ok, status
         FROM telemetri
         WHERE device_id = ? AND ts >= ?
         ORDER BY ts ASC`
      )
      .all(deviceId, sejak);

    // Downsample ringan bila titik terlalu banyak (> 400) agar grafik tetap responsif
    const maxTitik = 400;
    if (rows.length <= maxTitik) {
      return rows.map((r) => ({ ...r, dht_ok: Boolean(r.dht_ok) }));
    }

    const step = Math.ceil(rows.length / maxTitik);
    const hasil = [];
    for (let i = 0; i < rows.length; i += step) {
      const slice = rows.slice(i, i + step);
      let maxAsap = slice[0].nilaiAsap;
      let maxSuhu = slice[0].suhu;
      const last = slice[slice.length - 1];
      for (const item of slice) {
        if (item.nilaiAsap > maxAsap) maxAsap = item.nilaiAsap;
        if (item.suhu !== null && (maxSuhu === null || item.suhu > maxSuhu)) maxSuhu = item.suhu;
      }
      hasil.push({
        ts: last.ts,
        nilaiAsap: maxAsap,
        suhu: maxSuhu,
        kelembapan: last.kelembapan,
        dht_ok: Boolean(last.dht_ok),
        status: last.status,
      });
    }
    return hasil;
  }

  function bersihkanRetensi(retensiHari = 7) {
    const batas = Date.now() - Math.max(1, Number(retensiHari) || 7) * 24 * 60 * 60 * 1000;
    const res = stmtHapusTelemetriLama.run(batas);
    return res.changes || 0;
  }

  function tutup() {
    db.close();
  }

  return {
    simpanTelemetri,
    setOnlinePerangkat,
    setStatusPerangkat,
    simpanInfo,
    getPerangkat,
    getSemuaPerangkat,
    tambahKejadian,
    getKejadian,
    getSemuaKejadianUntukCsv,
    getTelemetriHistoris,
    bersihkanRetensi,
    tutup,
  };
}

module.exports = { buatDb };
