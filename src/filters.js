'use strict';

const { ScraperError } = require('./utils');
const { SORT_MAP } = require('./constants');

// Kullanıcının verdiği URL / ID / tam URL'den kitap ID'sini ve URL filtrelerini çıkarır.
function parseGoodreadsInput(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new ScraperError('Goodreads URL veya kitap ID\'si boş olamaz.', 'BAD_INPUT');

  if (/^\d+$/.test(raw)) {
    return { bookId: raw, url: `https://www.goodreads.com/book/show/${raw}`, reviewFilters: null };
  }

  let parsed;
  try {
    parsed = new URL(raw, 'https://www.goodreads.com');
  } catch {
    throw new ScraperError(`Geçersiz Goodreads adresi: "${raw}"`, 'BAD_INPUT');
  }

  const m = /\/book\/show\/(\d+)/.exec(parsed.pathname);
  if (!m) {
    throw new ScraperError(
      `Adresten kitap ID'si çıkarılamadı: "${raw}". Beklenen biçim: https://www.goodreads.com/book/show/<id>`,
      'BAD_INPUT'
    );
  }

  const filtersB64 = parsed.searchParams.get('reviewFilters');
  let reviewFilters = null;
  if (filtersB64) {
    try {
      reviewFilters = decodeReviewFilters(filtersB64);
    } catch {
      throw new ScraperError('URL içindeki reviewFilters parametresi çözümlenemedi (geçersiz base64/JSON).', 'BAD_INPUT');
    }
  }
  return { bookId: m[1], url: parsed.toString(), reviewFilters };
}

// Goodreads'in URL'de taşıdığı reviewFilters değeri: base64(JSON).
// Örnek: eyJhZnRlciI6Ik5EQTVMREUyTURZd056SXlOalE0TWpZIn0= -> {"after":"NDA5LDE2MDYwNzIyNjQ4MjY"}
function decodeReviewFilters(b64) {
  const normalized = String(b64).replace(/-/g, '+').replace(/_/g, '/');
  const json = Buffer.from(normalized, 'base64').toString('utf8');
  const obj = JSON.parse(json);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('reviewFilters bir nesne değil');
  return obj;
}

function encodeReviewFilters(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

// URL'deki reviewFilters alanlarını aracın iç ayarlarına dönüştürür.
function settingsFromReviewFilters(rf) {
  const out = {};
  if (!rf) return out;
  if (rf.sort && SORT_MAP[String(rf.sort).toLowerCase()]) out.sort = String(rf.sort).toLowerCase();
  if (rf.languageCode && rf.languageCode !== 'all') out.language = String(rf.languageCode);
  const min = Number(rf.ratingMin);
  const max = Number(rf.ratingMax);
  if (Number.isInteger(min) && min >= 1 && min <= 5) out.ratingMin = min;
  if (Number.isInteger(max) && max >= 1 && max <= 5) out.ratingMax = max;
  if (rf.searchText) out.searchText = String(rf.searchText);
  // URL'de bookId doluysa kullanıcı "bu baskının yorumları" filtresini seçmiştir.
  if (rf.bookId) out.edition = 'this';
  if (rf.after) out.after = String(rf.after);
  return out;
}

// Sunucu tarafı (GraphQL) filtre nesnesini üretir.
function buildGraphqlFilters(settings, info) {
  const edition = settings.edition === 'this' ? 'this' : 'all';
  const filters = edition === 'this'
    ? { resourceType: 'BOOK', resourceId: info.bookId }
    : { resourceType: 'WORK', resourceId: info.workId };

  if (settings.sort && settings.sort !== 'popular') {
    const sort = SORT_MAP[settings.sort];
    if (!sort) throw new ScraperError(`Geçersiz sıralama: "${settings.sort}"`, 'BAD_ARG');
    filters.sort = sort;
  }
  if (settings.language && settings.language !== 'all') filters.languageCode = settings.language;
  if (settings.ratingMin) filters.ratingMin = settings.ratingMin;
  if (settings.ratingMax) filters.ratingMax = settings.ratingMax;
  if (settings.searchText) filters.searchText = settings.searchText;
  return filters;
}

function describeServerFilters(filters) {
  const parts = [
    filters.resourceType === 'BOOK'
      ? 'Kapsam: yalnızca bu baskı'
      : 'Kapsam: tüm baskılar (work)',
  ];
  const sortLabels = { DEFAULT: 'popülerlik', NEWEST: 'en yeni', OLDEST: 'en eski' };
  parts.push(`Sıralama: ${sortLabels[filters.sort || 'DEFAULT']}`);
  if (filters.ratingMin || filters.ratingMax) {
    const min = filters.ratingMin || 1;
    const max = filters.ratingMax || 5;
    parts.push(min === max ? `Puan: ${min} yıldız` : `Puan: ${min}-${max} yıldız`);
  }
  if (filters.languageCode) parts.push(`Dil: ${filters.languageCode}`);
  if (filters.searchText) parts.push(`Yorum metninde arama: "${filters.searchText}"`);
  return parts;
}

// İstemci tarafı (indirme sonrası) filtreler
function normalizePostFilters(opts) {
  return {
    minLikes: opts.minLikes ?? null,
    afterDate: opts.afterDate ?? null, // Date | null
    beforeDate: opts.beforeDate ?? null, // Date | null
    textContains: opts.textContains ? String(opts.textContains).toLowerCase() : null,
    excludeSpoilers: Boolean(opts.excludeSpoilers),
    ratedOnly: Boolean(opts.ratedOnly),
    limit: opts.limit ?? null,
  };
}

function describePostFilters(pf) {
  const parts = [];
  if (pf.minLikes !== null) parts.push(`En az ${pf.minLikes} beğeni`);
  if (pf.afterDate) parts.push(`Tarih >= ${pf.afterDate.toISOString().slice(0, 10)}`);
  if (pf.beforeDate) parts.push(`Tarih <= ${pf.beforeDate.toISOString().slice(0, 10)}`);
  if (pf.textContains) parts.push(`Metin içerir: "${pf.textContains}"`);
  if (pf.excludeSpoilers) parts.push('Spoiler içerenler hariç');
  if (pf.ratedOnly) parts.push('Yalnızca puanı olanlar');
  if (pf.limit !== null) parts.push(`En fazla ${pf.limit} yorum`);
  return parts;
}

function applyPostFilters(reviews, pf) {
  const afterMs = pf.afterDate ? pf.afterDate.getTime() : null;
  const beforeMs = pf.beforeDate ? pf.beforeDate.getTime() + 24 * 60 * 60 * 1000 - 1 : null;
  let out = reviews.filter((r) => {
    if (pf.minLikes !== null && (r.like_count ?? 0) < pf.minLikes) return false;
    if (afterMs !== null && (!r.created_at_ms || r.created_at_ms < afterMs)) return false;
    if (beforeMs !== null && (!r.created_at_ms || r.created_at_ms > beforeMs)) return false;
    if (pf.excludeSpoilers && r.spoiler) return false;
    if (pf.ratedOnly && !(r.rating > 0)) return false;
    if (pf.textContains) {
      const haystack = `${r.text || ''}\n${r.text_html || ''}`.toLowerCase();
      if (!haystack.includes(pf.textContains)) return false;
    }
    return true;
  });
  if (pf.limit !== null) out = out.slice(0, pf.limit);
  return out;
}

module.exports = {
  parseGoodreadsInput,
  decodeReviewFilters,
  encodeReviewFilters,
  settingsFromReviewFilters,
  buildGraphqlFilters,
  describeServerFilters,
  normalizePostFilters,
  describePostFilters,
  applyPostFilters,
};
