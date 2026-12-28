'use strict';

class ScraperError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'ScraperError';
    this.code = code || 'SCRAPER_ERROR';
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`;
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min === 0) return `${sec}sn`;
  return `${min}dk ${String(sec).padStart(2, '0')}sn`;
}

function createLogger(quiet) {
  const write = (stream, prefix, args) => {
    if (quiet && stream === process.stdout) return;
    stream.write(`${prefix}${args.map(String).join(' ')}\n`);
  };
  return {
    info: (...a) => write(process.stdout, '', a),
    step: (...a) => write(process.stdout, '  ', a),
    ok: (...a) => write(process.stdout, '[OK] ', a),
    warn: (...a) => write(process.stderr, '[UYARI] ', a),
    error: (...a) => write(process.stderr, '[HATA] ', a),
  };
}

function parseInteger(value, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ScraperError(`--${name} için geçersiz değer: "${value}" (beklenen: ${min}-${max} arası tam sayı)`, 'BAD_ARG');
  }
  return n;
}

function parseDateArg(value, name) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ScraperError(`--${name} için geçersiz tarih: "${value}" (beklenen format: YYYY-MM-DD)`, 'BAD_ARG');
  }
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new ScraperError(`--${name} için geçersiz tarih: "${value}"`, 'BAD_ARG');
  }
  return d;
}

function isoTimestamp(ms) {
  if (ms === null || ms === undefined) return null;
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return null;
  const d = new Date(n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

module.exports = {
  ScraperError,
  sleep,
  formatDuration,
  createLogger,
  parseInteger,
  parseDateArg,
  isoTimestamp,
};
