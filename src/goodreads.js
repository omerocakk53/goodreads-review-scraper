'use strict';

const {
  GRAPHQL_ENDPOINTS,
  DEFAULT_GRAPHQL_ENDPOINT,
  FALLBACK_API_KEY,
  USER_AGENT,
  REVIEWS_QUERY,
  BOOK_INFO_QUERY,
} = require('./constants');
const { ScraperError, sleep } = require('./utils');
const { normalizeReview } = require('./normalize');

const WAF_MESSAGE =
  'Goodreads geçici olarak istekleri engelliyor (AWS WAF / bot doğrulaması). Birkaç dakika bekleyip tekrar deneyin.';

function logRetry(log, message, attempt, retries) {
  if (log) log.warn(`${message} — yeniden deneme ${attempt}/${retries}`);
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeLanguageCounts(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => c && c.isoLanguageCode)
    .map((c) => ({ isoLanguageCode: c.isoLanguageCode, count: c.count }));
}

// HTML ve GraphQL keşif yollarının ortak çıktı biçimi.
function buildBookInfo({
  legacyBookId,
  bookId,
  workId,
  title,
  titleComplete,
  author,
  bookUrl,
  imageUrl,
  stats,
  dataSource,
  endpoint,
  apiKey,
  ssr,
}) {
  const s = stats || {};
  return {
    legacyBookId: Number(legacyBookId),
    bookId: bookId || null,
    workId,
    title: title || null,
    titleComplete: titleComplete || title || null,
    author: author || null,
    bookUrl: bookUrl || `https://www.goodreads.com/book/show/${legacyBookId}`,
    imageUrl: imageUrl || null,
    stats: {
      averageRating: s.averageRating ?? null,
      ratingsCount: s.ratingsCount ?? null,
      textReviewsCount: s.textReviewsCount ?? null,
      ratingsCountDist: s.ratingsCountDist ?? null,
      textReviewsLanguageCounts: normalizeLanguageCounts(s.textReviewsLanguageCounts),
    },
    api: { endpoint, apiKey, dataSource },
    ssr,
  };
}

// 1. YOL: Kitap sayfasını (SSR HTML) indirir, __NEXT_DATA__ içinden kitap/work kimliklerini,
// GraphQL uç noktasını ve API anahtarını çıkarır.
async function discoverBookFromHtml(bookId, { timeout = 30000, retries = 4, log = null } = {}) {
  const pageUrl = `https://www.goodreads.com/book/show/${bookId}/reviews`;
  const headers = {
    'user-agent': USER_AGENT,
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'accept-language': 'en-US,en;q=0.9',
  };

  let html = null;
  let lastError = null;
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    let retryable = true;
    try {
      const res = await fetchWithTimeout(pageUrl, { headers, redirect: 'follow' }, timeout);
      if (res.status === 404) {
        throw new ScraperError(`Kitap bulunamadı (404): ${pageUrl}`, 'BOOK_NOT_FOUND');
      }
      if (res.status === 202) {
        // AWS WAF challenge sayfası: kısa süreli yeniden denemelerle geçmez.
        const err = new ScraperError(`Goodreads kitap sayfası AWS WAF doğrulaması döndürdü (HTTP 202).`, 'WAF_BLOCKED');
        retryable = false;
        throw err;
      }
      const text = await res.text();
      if (res.ok && text.includes('id="__NEXT_DATA__"')) {
        html = text;
        break;
      }
      if (res.status === 403 || res.status === 429 || res.status >= 500) {
        lastError = new ScraperError(`Goodreads kitap sayfası beklenmeyen yanıt döndürdü: HTTP ${res.status}`, 'HTTP_ERROR');
      } else {
        lastError = new ScraperError('Kitap sayfasında __NEXT_DATA__ bulunamadı.', 'NO_NEXT_DATA');
      }
    } catch (err) {
      if (err instanceof ScraperError && (err.code === 'BOOK_NOT_FOUND' || err.code === 'WAF_BLOCKED')) throw err;
      lastError = err.name === 'AbortError'
        ? new ScraperError(`Kitap sayfası isteği zaman aşımına uğradı (${timeout}ms).`, 'TIMEOUT')
        : new ScraperError(`Kitap sayfası indirilemedi: ${err.message}`, 'NETWORK_ERROR');
    }
    if (retryable && attempt <= retries) {
      logRetry(log, lastError.message, attempt, retries);
      await sleep(1000 * attempt);
    } else if (!retryable) {
      break;
    }
  }
  if (!html) throw lastError || new ScraperError('Kitap sayfası indirilemedi.', 'HTTP_ERROR');

  const match = /<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new ScraperError('__NEXT_DATA__ betiği ayrıştırılamadı.', 'NO_NEXT_DATA');

  let nextData;
  try {
    nextData = JSON.parse(match[1]);
  } catch (err) {
    throw new ScraperError(`__NEXT_DATA__ JSON olarak çözümlenemedi: ${err.message}`, 'BAD_NEXT_DATA');
  }

  const pageProps = nextData && nextData.props && nextData.props.pageProps;
  const apollo = pageProps && pageProps.apolloState;
  if (!apollo || !apollo.ROOT_QUERY) {
    throw new ScraperError('__NEXT_DATA__ içinde beklenen apolloState/ROOT_QUERY alanları yok.', 'BAD_NEXT_DATA');
  }

  const rootQuery = apollo.ROOT_QUERY;
  // getBookByLegacyId anahtarı: getBookByLegacyId({"legacyId":"28507895"})
  let bookRef = null;
  const exactKey = `getBookByLegacyId({"legacyId":"${bookId}"})`;
  if (rootQuery[exactKey] && rootQuery[exactKey].__ref) {
    bookRef = rootQuery[exactKey].__ref;
  } else {
    const key = Object.keys(rootQuery).find((k) => k.startsWith('getBookByLegacyId('));
    if (key && rootQuery[key] && rootQuery[key].__ref) bookRef = rootQuery[key].__ref;
  }
  if (!bookRef) {
    const found = Object.keys(apollo).find(
      (k) => k.startsWith('Book:') && String(apollo[k].legacyId) === String(bookId)
    );
    if (found) bookRef = found;
  }
  if (!bookRef || !apollo[bookRef]) {
    throw new ScraperError('__NEXT_DATA__ içinde kitap kaydı bulunamadı.', 'BAD_NEXT_DATA');
  }

  const book = apollo[bookRef];
  const workRef = book.work && (book.work.__ref || book.work.id);
  const workKey = workRef && (workRef.startsWith('Work:') ? workRef : `Work:${workRef}`);
  const work = (workKey && apollo[workKey]) || {};
  const workId = work.id || (workRef ? String(workRef).replace(/^Work:/, '') : null);
  if (!workId) {
    throw new ScraperError('Kitabın work kimliği (workId) __NEXT_DATA__ içinde bulunamadı.', 'BAD_NEXT_DATA');
  }

  // Yazar bilgisi: primaryContributorEdge.node.__ref -> Contributor kaydı
  let author = null;
  const primary = book.primaryContributorEdge;
  if (primary && primary.node) {
    const contributorRef = primary.node.__ref || primary.node.id;
    const contributor = contributorRef && apollo[contributorRef];
    if (contributor && contributor.name) author = contributor.name;
    else if (primary.node.name) author = primary.node.name;
  }

  const dataSource = pageProps.dataSource && GRAPHQL_ENDPOINTS[pageProps.dataSource]
    ? pageProps.dataSource
    : 'Production';
  const endpoint = GRAPHQL_ENDPOINTS[dataSource] || DEFAULT_GRAPHQL_ENDPOINT;
  const apiKey = pageProps.apiKey || FALLBACK_API_KEY;
  const ssrReviews = rootQuery.getReviews || null;

  return buildBookInfo({
    legacyBookId: book.legacyId || bookId,
    bookId: book.id,
    workId,
    title: book.title,
    titleComplete: book.titleComplete,
    author,
    bookUrl: book.webUrl,
    imageUrl: book.imageUrl,
    stats: work.stats,
    dataSource,
    endpoint,
    apiKey,
    ssr: {
      pageUrl,
      source: 'html-next-data',
      totalCount: ssrReviews ? ssrReviews.totalCount ?? null : null,
      reviewsOnPage: ssrReviews && ssrReviews.edges ? ssrReviews.edges.length : 0,
      nextPageToken: ssrReviews && ssrReviews.pageInfo ? ssrReviews.pageInfo.nextPageToken ?? null : null,
      prevPageToken: ssrReviews && ssrReviews.pageInfo ? ssrReviews.pageInfo.prevPageToken ?? null : null,
    },
  });
}

// 2. YOL (yedek): HTML sayfası WAF nedeniyle alınamazsa kitap/work bilgisini doğrudan GraphQL'den çeker.
async function discoverBookViaGraphql(bookId, { timeout = 30000, retries = 4, log = null } = {}) {
  const legacyBookId = Number(bookId);
  if (!Number.isInteger(legacyBookId) || legacyBookId <= 0) {
    throw new ScraperError(`Geçersiz kitap ID'si: "${bookId}"`, 'BAD_INPUT');
  }
  const endpoint = DEFAULT_GRAPHQL_ENDPOINT;
  const apiKey = FALLBACK_API_KEY;
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'x-api-key': apiKey,
    origin: 'https://www.goodreads.com',
    referer: `https://www.goodreads.com/book/show/${legacyBookId}`,
    'user-agent': USER_AGENT,
  };
  const body = JSON.stringify({
    operationName: 'getBookByLegacyId',
    variables: { legacyId: legacyBookId },
    query: BOOK_INFO_QUERY,
  });

  let lastError = null;
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      const res = await fetchWithTimeout(endpoint, { method: 'POST', headers, body }, timeout);
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      const wafHit =
        res.status === 202 ||
        (json && Array.isArray(json.errors) && json.errors.some((e) => /WAF|Forbidden/i.test(`${e.errorType || ''} ${e.message || ''}`)));
      if (wafHit) throw new ScraperError('GraphQL uç noktası AWS WAF tarafından engellendi.', 'WAF_BLOCKED');

      const book = json && json.data && json.data.getBookByLegacyId;
      if (res.ok && book && book.work && book.work.id) {
        return buildBookInfo({
          legacyBookId: book.legacyId || legacyBookId,
          bookId: book.id,
          workId: book.work.id,
          title: book.title,
          titleComplete: book.titleComplete,
          author: book.primaryContributorEdge && book.primaryContributorEdge.node ? book.primaryContributorEdge.node.name : null,
          bookUrl: book.webUrl,
          imageUrl: book.imageUrl,
          stats: book.work.stats,
          dataSource: 'Production',
          endpoint,
          apiKey,
          ssr: {
            pageUrl: `https://www.goodreads.com/book/show/${legacyBookId}/reviews`,
            source: 'graphql-fallback',
            totalCount: null,
            reviewsOnPage: 0,
            nextPageToken: null,
            prevPageToken: null,
          },
        });
      }
      lastError = new ScraperError(
        `GraphQL kitap bilgisi alınamadı (HTTP ${res.status})${json && json.errors ? `: ${json.errors[0] && json.errors[0].message}` : ''}`,
        'GRAPHQL_ERROR'
      );
    } catch (err) {
      if (err instanceof ScraperError && err.code === 'WAF_BLOCKED') throw err;
      lastError = err.name === 'AbortError'
        ? new ScraperError(`GraphQL isteği zaman aşımına uğradı (${timeout}ms).`, 'TIMEOUT')
        : new ScraperError(`GraphQL isteği gönderilemedi: ${err.message}`, 'NETWORK_ERROR');
    }
    if (attempt <= retries) {
      logRetry(log, lastError.message, attempt, retries);
      await sleep(1000 * Math.pow(2, attempt - 1));
    }
  }
  throw lastError || new ScraperError('GraphQL kitap bilgisi alınamadı.', 'GRAPHQL_ERROR');
}

// Önce __NEXT_DATA__ (HTML), olmazsa doğrudan GraphQL.
async function discoverBook(bookId, opts = {}) {
  let htmlError = null;
  try {
    return await discoverBookFromHtml(bookId, opts);
  } catch (err) {
    htmlError = err;
    if (err.code === 'BOOK_NOT_FOUND') throw err;
    if (opts.log) {
      opts.log.warn(`Kitap sayfası HTML'inden bilgi alınamadı (${err.message}) — GraphQL üzerinden denenecek...`);
    }
  }
  try {
    return await discoverBookViaGraphql(bookId, opts);
  } catch (err) {
    const waf = htmlError.code === 'WAF_BLOCKED' || err.code === 'WAF_BLOCKED';
    throw new ScraperError(
      `Kitap bilgileri alınamadı. ${waf ? WAF_MESSAGE + ' ' : ''}(HTML: ${htmlError.message} | GraphQL: ${err.message})`,
      'DISCOVERY_FAILED'
    );
  }
}

function isWafResponse(status, text, json) {
  if (status === 202 && !(json && json.data && json.data.getReviews)) return true;
  if (json && Array.isArray(json.errors) && json.errors.some((e) => /WAF|Forbidden/i.test(`${e.errorType || ''} ${e.message || ''}`))) return true;
  return !json && /awsWaf|challenge\.js|WAF/i.test(text || '');
}

// Goodreads GraphQL getReviews isteği. Ağ/HTTP hatalarında üstel geri çekilmeyle yeniden dener.
async function fetchReviewsPage(info, filters, pagination, { timeout = 30000, retries = 4, log = null } = {}) {
  const body = JSON.stringify({
    operationName: 'getReviews',
    variables: { filters, pagination },
    query: REVIEWS_QUERY,
  });
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'x-api-key': info.api.apiKey,
    origin: 'https://www.goodreads.com',
    referer: info.bookUrl || 'https://www.goodreads.com/',
    'user-agent': USER_AGENT,
  };

  let lastError = null;
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      const res = await fetchWithTimeout(info.api.endpoint, { method: 'POST', headers, body }, timeout);
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }

      if (isWafResponse(res.status, text, json)) {
        // WAF engeli genellikle dakikalarca sürer; boşuna tekrar denemek yerine checkpoint'e güvenip dur.
        throw new ScraperError(
          `${WAF_MESSAGE} (HTTP ${res.status}). İndirilen sayfalar checkpoint dosyasında; bekledikten sonra --resume ile devam edebilirsiniz.`,
          'WAF_BLOCKED'
        );
      }

      if (res.ok && json && json.data && json.data.getReviews) {
        return json.data.getReviews;
      }

      const gqlErrors = json && Array.isArray(json.errors) ? json.errors : [];
      const gqlMessage = gqlErrors
        .slice(0, 2)
        .map((e) => e && e.message)
        .filter(Boolean)
        .join(' | ');
      lastError = new ScraperError(
        `GraphQL isteği başarısız (HTTP ${res.status})${gqlMessage ? `: ${gqlMessage}` : ''}`,
        'GRAPHQL_ERROR'
      );
    } catch (err) {
      if (err instanceof ScraperError && err.code === 'WAF_BLOCKED') throw err;
      lastError = err.name === 'AbortError'
        ? new ScraperError(`GraphQL isteği zaman aşımına uğradı (${timeout}ms).`, 'TIMEOUT')
        : new ScraperError(`GraphQL isteği gönderilemedi: ${err.message}`, 'NETWORK_ERROR');
    }

    if (attempt <= retries) {
      logRetry(log, lastError.message, attempt, retries);
      await sleep(1000 * Math.pow(2, attempt - 1));
    }
  }
  throw lastError || new ScraperError('GraphQL isteği başarısız oldu.', 'GRAPHQL_ERROR');
}

/**
 * Tüm yorum sayfalarını dolaşır.
 * resumeState: { reviews: [...], nextAfter: string|null, pages: number, totalCount: number|null }
 */
async function crawlReviews({
  info,
  filters,
  startAfter = null,
  pageSize = 100,
  delay = 500,
  timeout = 30000,
  retries = 4,
  maxPages = null,
  maxReviews = null,
  resumeState = null,
  log = null,
  onPage = null,
}) {
  const byId = new Map();
  const order = [];
  let pages = 0;
  let totalCount = null;

  if (resumeState && Array.isArray(resumeState.reviews)) {
    for (const r of resumeState.reviews) {
      if (r && r.raw_id && !byId.has(r.raw_id)) {
        byId.set(r.raw_id, r);
        order.push(r);
      }
    }
    pages = Number(resumeState.pages) || 0;
    totalCount = resumeState.totalCount ?? null;
  }

  let after = resumeState && resumeState.nextAfter !== undefined ? resumeState.nextAfter : startAfter || null;
  let complete = false;
  let stopReason = null;
  let lastNextToken = after;

  while (true) {
    pages += 1;
    // maxReviews verildiyse son sayfada yalnızca gereken kadarını iste;
    // böylece dönen nextPageToken kaldığı yerden devam etmek için doğru kalır.
    const remaining = maxReviews !== null ? Math.max(1, maxReviews - order.length) : pageSize;
    const limit = Math.min(pageSize, remaining);
    const page = await fetchReviewsPage(
      info,
      filters,
      { after: after || undefined, limit },
      { timeout, retries, log }
    );

    if (page.totalCount !== null && page.totalCount !== undefined) totalCount = page.totalCount;
    const edges = Array.isArray(page.edges) ? page.edges : [];
    let added = 0;
    const addedReviews = [];
    for (const edge of edges) {
      if (!edge || !edge.node) continue;
      const record = normalizeReview(edge.node);
      const key = record.raw_id || record.review_url;
      if (!key || byId.has(key)) continue;
      byId.set(key, record);
      order.push(record);
      added += 1;
      addedReviews.push(record);
    }

    const nextToken = page.pageInfo ? page.pageInfo.nextPageToken ?? null : null;
    lastNextToken = nextToken;

    const exhausted = !nextToken || edges.length === 0;
    if (exhausted) {
      complete = true;
      stopReason = 'done';
    }
    if (onPage) {
      await onPage({
        page: pages,
        added,
        totalFetched: order.length,
        totalCount,
        nextToken,
        complete,
        lastAdded: addedReviews.length > 0 ? addedReviews[addedReviews.length - 1] : null,
        reviews: order,
      });
    }

    const reachedMax = totalCount !== null && order.length >= totalCount;
    if (complete || reachedMax) {
      complete = true;
      if (!stopReason) stopReason = 'done';
      break;
    }
    if (maxReviews !== null && order.length >= maxReviews) {
      stopReason = 'max-reviews';
      break;
    }
    if (maxPages !== null && pages >= maxPages) {
      stopReason = 'max-pages';
      break;
    }
    if (nextToken === after) {
      // Aynı token tekrar gelirse sonsuz döngüye girmemek için dur.
      stopReason = 'token-stalled';
      break;
    }
    if (added === 0 && edges.length > 0) {
      stopReason = 'no-new-reviews';
      break;
    }

    after = nextToken;
    if (delay > 0) await sleep(delay);
  }

  return {
    reviews: order,
    uniqueCount: order.length,
    totalCount,
    pages,
    complete,
    stopReason,
    nextAfter: complete ? null : lastNextToken,
  };
}

module.exports = { discoverBook, discoverBookFromHtml, discoverBookViaGraphql, fetchReviewsPage, crawlReviews, isWafResponse };
