#!/usr/bin/env node
'use strict';

// Derlenmiş ikiliyi "temiz makine" koşullarına yakın bir ortamda dener:
// boş HOME, minimal PATH, geçici çalışma klasörü. Ağ erişimi gerekir.
// Kullanım: node scripts/smoke-test.js [ikili-yolu]

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '..');
const exeName = process.platform === 'win32' ? 'goodreads-scraper.exe' : 'goodreads-scraper';
const binary = path.resolve(process.argv[2] || path.join(root, 'dist', exeName));

if (!fs.existsSync(binary)) {
  console.error(`İkili bulunamadı: ${binary}`);
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gr-smoke-'));
const outPrefix = path.join(tmp, 'out');

const cleanEnv = {
  PATH: process.platform === 'win32' ? `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}` : '/usr/bin:/bin',
  HOME: tmp,
  USERPROFILE: tmp,
  TMPDIR: tmp,
  TEMP: tmp,
  TMP: tmp,
  SystemRoot: process.env.SystemRoot || '',
  windir: process.env.windir || process.env.SystemRoot || '',
  SystemDrive: process.env.SystemDrive || 'C:',
  ComSpec: process.env.ComSpec || '',
};

const args = ['28507895', '--language', 'nl', '--max-reviews', '2', '--format', 'json', '--delay', '0', '-o', outPrefix, '--quiet'];
console.log(`Temiz ortamda çalıştırılıyor: ${binary}`);
const started = Date.now();
// SMOKE_ARCH=x86_64: Apple Silicon üzerinde Intel ikilisini Rosetta ile çalıştırmak için.
const spawnCmd = process.env.SMOKE_ARCH ? 'arch' : binary;
const spawnArgs = process.env.SMOKE_ARCH ? [`-${process.env.SMOKE_ARCH}`, binary, ...args] : args;
const res = spawnSync(spawnCmd, spawnArgs, { cwd: tmp, env: cleanEnv, encoding: 'utf8', timeout: 120000 });

if (res.error) {
  console.error('Çalıştırma hatası:', res.error.message);
  process.exit(1);
}
process.stdout.write(res.stdout || '');
process.stderr.write(res.stderr || '');

const jsonPath = `${outPrefix}.json`;
if (res.status !== 0 || !fs.existsSync(jsonPath)) {
  console.error(`BAŞARISIZ: çıkış kodu=${res.status}, çıktı dosyası=${fs.existsSync(jsonPath)}`);
  process.exit(1);
}
const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const ok = data && Array.isArray(data.reviews) && data.reviews.length === 2;
const elapsed = Date.now() - started;

fs.rmSync(tmp, { recursive: true, force: true });
if (!ok) {
  console.error('BAŞARISIZ: beklenen 2 yorum yok.');
  process.exit(1);
}
console.log(`BAŞARILI: ${path.basename(binary)} temiz ortamda çalıştı, 2 yorum aldı ve ${elapsed} ms'de çıktı.`);
