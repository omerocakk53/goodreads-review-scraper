'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const CSV_COLUMNS = [
  'review_id',
  'legacy_review_id',
  'review_url',
  'user_id',
  'user_name',
  'user_url',
  'user_is_author',
  'user_text_reviews_count',
  'rating',
  'precise_rating',
  'like_count',
  'comment_count',
  'created_at',
  'updated_at',
  'last_revision_at',
  'shelf',
  'tags',
  'spoiler',
  'recommend_for',
  'text',
  'text_html',
];

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  let str;
  if (Array.isArray(value)) str = value.join('; ');
  else if (typeof value === 'boolean') str = value ? 'true' : 'false';
  else str = String(value);
  str = str.replace(/\r\n?/g, '\n');
  if (/[",\n;]/.test(str) || /^\s|\s$/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(reviews, columns = CSV_COLUMNS) {
  const lines = [columns.join(',')];
  for (const r of reviews) {
    lines.push(columns.map((c) => csvEscape(r[c])).join(','));
  }
  // Excel'in UTF-8'i doğru tanıması için BOM + CRLF
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

async function ensureDirFor(filePath) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
}

async function writeFileSafe(filePath, content) {
  await ensureDirFor(filePath);
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    await fsp.writeFile(tmp, content, 'utf8');
    await fsp.rename(tmp, filePath);
  } catch (err) {
    try {
      await fsp.unlink(tmp);
    } catch {
      /* yok say */
    }
    await fsp.writeFile(filePath, content, 'utf8');
  }
  return filePath;
}

async function writeJson(filePath, data) {
  return writeFileSafe(filePath, JSON.stringify(data, null, 2) + '\n');
}

async function writeCsv(filePath, reviews) {
  return writeFileSafe(filePath, toCsv(reviews));
}

async function readCheckpoint(checkpointPath) {
  try {
    const text = await fsp.readFile(checkpointPath, 'utf8');
    return JSON.parse(text);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function writeCheckpoint(checkpointPath, data) {
  return writeFileSafe(checkpointPath, JSON.stringify(data));
}

async function removeFile(filePath) {
  try {
    await fsp.unlink(filePath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

// --output değerini ve biçimi yorumlayıp yazılacak dosya yollarını üretir.
function resolveOutputPaths({ output, bookId, format }) {
  const formats = format === 'both' ? ['json', 'csv'] : [format];
  let base;
  if (!output) {
    base = path.join('output', `${bookId}_reviews`);
  } else {
    const raw = String(output);
    let isDir = /[\\/]$/.test(raw);
    if (!isDir) {
      try {
        isDir = fs.statSync(raw).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (isDir) {
      base = path.join(raw, `${bookId}_reviews`);
    } else {
      base = raw.replace(/\.(json|csv)$/i, '');
    }
  }
  base = path.resolve(base);
  const files = {};
  for (const f of formats) files[f] = `${base}.${f}`;
  return {
    base,
    files,
    checkpoint: `${base}.checkpoint.json`,
  };
}

function buildJsonPayload({ info, crawler, serverFilters, serverDescriptions, postFilters, postDescriptions, finalReviews, sourceUrl, version, scrapedAt, hasServerFilter = false }) {
  const unique = crawler.uniqueCount;
  const apiTotal = crawler.totalCount;
  const textReviewsCount = info.stats.textReviewsCount;
  return {
    meta: {
      tool: 'goodreads-review-scraper',
      version,
      scraped_at: scrapedAt,
      source_url: sourceUrl,
      book: {
        legacy_id: info.legacyBookId,
        kca_id: info.bookId,
        work_id: info.workId,
        title: info.title,
        title_complete: info.titleComplete,
        author: info.author,
        url: info.bookUrl,
        image_url: info.imageUrl,
      },
      site_stats: {
        average_rating: info.stats.averageRating,
        ratings_count: info.stats.ratingsCount,
        text_reviews_count: textReviewsCount,
        language_counts: info.stats.textReviewsLanguageCounts,
      },
      crawl: {
        pages_fetched: crawler.pages,
        api_total_count: apiTotal,
        unique_reviews_fetched: unique,
        complete: crawler.complete,
        stop_reason: crawler.stopReason,
      },
      server_filters: {
        graphql: serverFilters,
        description: serverDescriptions,
      },
      post_filters: {
        options: {
          min_likes: postFilters.minLikes,
          after_date: postFilters.afterDate ? postFilters.afterDate.toISOString().slice(0, 10) : null,
          before_date: postFilters.beforeDate ? postFilters.beforeDate.toISOString().slice(0, 10) : null,
          text_contains: postFilters.textContains,
          exclude_spoilers: postFilters.excludeSpoilers,
          rated_only: postFilters.ratedOnly,
          limit: postFilters.limit,
        },
        description: postDescriptions,
      },
      result: {
        reviews_in_output: finalReviews.length,
        expected_api_total: apiTotal,
        missing_from_api: crawler.complete && apiTotal !== null ? Math.max(0, apiTotal - unique) : null,
        site_text_reviews_minus_api_total:
          !hasServerFilter && apiTotal !== null && textReviewsCount !== null ? textReviewsCount - apiTotal : null,
      },
    },
    reviews: finalReviews,
  };
}

module.exports = {
  CSV_COLUMNS,
  csvEscape,
  toCsv,
  writeJson,
  writeCsv,
  readCheckpoint,
  writeCheckpoint,
  removeFile,
  resolveOutputPaths,
  buildJsonPayload,
};
