#!/usr/bin/env node
/**
 * Membuat server/.env otomatis dari server/.env.example bila belum ada,
 * serta memastikan folder server/data tersedia.
 */
const fs = require('fs');
const path = require('path');

const serverDir = path.resolve(__dirname, '..', 'server');
const envPath = path.join(serverDir, '.env');
const examplePath = path.join(serverDir, '.env.example');
const dataDir = path.join(serverDir, 'data');

fs.mkdirSync(dataDir, { recursive: true });

if (!fs.existsSync(envPath) && fs.existsSync(examplePath)) {
  fs.copyFileSync(examplePath, envPath);
  console.log('[SETUP] server/.env dibuat otomatis dari server/.env.example');
}
