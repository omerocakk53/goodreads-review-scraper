'use strict';

const readline = require('readline/promises');
const { VERSION } = require('./constants');
const { ScraperError, createLogger, formatDuration, parseInteger, parseDateArg } = require('./utils');
const { SORT_MAP } = require('./constants');
const {
  parseGoodreadsInput,
  settingsFromReviewFilters,
  buildGraphqlFilters,
  describeServerFilters,
  normalizePostFilters,
  describePostFilters,
  applyPostFilters,
} = require('./filters');
const { discoverBook, crawlReviews } = require('./goodreads');
const {
  writeJson,
  writeCsv,
  readCheckpoint,
  writeCheckpoint,
  removeFile,
  resolveOutputPaths,
  buildJsonPayload,
} = require('./output');

const OPTION_DEFS = [
  { name: 'url', arg: '<url>', group: 'Girdi', desc: 'Goodreads kitap/yorum URL\'si (konum argümanı olarak da verilebilir)' },
  { name: 'edition', arg: '<all|this>', group: 'Sunucu filtreleri', desc: 'all: tüm baskıların yorumları (varsayılan), this: yalnızca bu baskı' },
  { name: 'sort', arg: '<popular|newest|oldest>', group: 'Sunucu filtreleri', desc: 'Sıralama (varsayılan: popular)' },
  { name: 'rating', arg: '<1-5>', group: 'Sunucu filtreleri', desc: 'Yalnızca belirli puana sahip yorumlar' },
  { name: 'min-rating', arg: '<1-5>', group: 'Sunucu filtreleri', desc: 'En düşük puan' },
  { name: 'max-rating', arg: '<1-5>', group: 'Sunucu filtreleri', desc: 'En yüksek puan' },
  { name: 'language', arg: '<kod|all>', group: 'Sunucu filtreleri', desc: 'Yorum dili (örn. en, tr, nl; varsayılan: all)' },
  { name: 'search', arg: '<metin>', group: 'Sunucu filtreleri', desc: 'Yorum metninde sunucu tarafında arama' },
  { name: 'use-token', flag: true, group: 'Sunucu filtreleri', desc: 'URL\'deki after/başlangıç token\'ından devam et (varsayılan: ilk sayfadan başla)' },
  { name: 'min-likes', arg: '<n>', group: 'İndirme sonrası filtre', desc: 'En az n beğeni almış yorumlar' },
  { name: 'after-date', arg: '<YYYY-MM-DD>', group: 'İndirme sonrası filtre', desc: 'Bu tarihte veya sonrasında yazılanlar' },
  { name: 'before-date', arg: '<YYYY-MM-DD>', group: 'İndirme sonrası filtre', desc: 'Bu tarihte veya öncesinde yazılanlar' },
  { name: 'text-contains', arg: '<metin>', group: 'İndirme sonrası filtre', desc: 'Metin (büyük/küçük harf duyarsız) içeren yorumlar' },
  { name: 'exclude-spoilers', flag: true, group: 'İndirme sonrası filtre', desc: 'Spoiler işaretli yorumları hariç tut' },
  { name: 'rated-only', flag: true, group: 'İndirme sonrası filtre', desc: 'Puanı olmayan (0) yorumları hariç tut' },
  { name: 'limit', arg: '<n>', group: 'İndirme sonrası filtre', desc: 'Filtrelerden sonra en fazla n yorum yaz' },
  { name: 'page-size', arg: '<1-100>', group: 'İndirme', desc: 'Sayfa başına yorum (varsayılan: 100)' },
  { name: 'delay', arg: '<ms>', group: 'İndirme', desc: 'Sayfalar arası bekleme (varsayılan: 500ms)' },
  { name: 'max-pages', arg: '<n>', group: 'İndirme', desc: 'En fazla n sayfa çek (kısmi indirme)' },
  { name: 'max-reviews', arg: '<n>', group: 'İndirme', desc: 'En fazla n yorum çek (kısmi indirme)' },
  { name: 'timeout', arg: '<ms>', group: 'İndirme', desc: 'İstek zaman aşımı (varsayılan: 30000ms)' },
  { name: 'retries', arg: '<n>', group: 'İndirme', desc: 'Hata başına yeniden deneme sayısı (varsayılan: 4)' },
  { name: 'resume', flag: true, group: 'İndirme', desc: 'Yarım kalan indirmeye checkpoint dosyasından devam et' },
  { name: 'format', arg: '<both|json|csv>', group: 'Çıktı', desc: 'Çıktı biçimi (varsayılan: both)' },
  { name: 'output', alias: 'o', arg: '<yol>', group: 'Çıktı', desc: 'Çıktı dosya adı öneki veya klasör (varsayılan: output/<id>_reviews)' },
  { name: 'quiet', flag: true, group: 'Diğer', desc: 'Bilgi mesajlarını gizle (uyarı/hata ve özet yine yazılır)' },
  { name: 'help', alias: 'h', flag: true, group: 'Diğer', desc: 'Bu yardımı göster' },
  { name: 'version', alias: 'V', flag: true, group: 'Diğer', desc: 'Sürümü göster' },
];

const OPTION_BY_NAME = new Map();
for (const def of OPTION_DEFS) {
  OPTION_BY_NAME.set(def.name, def);
  if (def.alias) OPTION_BY_NAME.set(def.alias, def);
}

function camelCase(name) {
  return name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function parseArgs(argv) {
  const values = {};
  const explicit = new Set();
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      let name = token.slice(2);
      let inline = null;
      const eq = name.indexOf('=');
      if (eq >= 0) {
        inline = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      const def = OPTION_BY_NAME.get(name);
      if (!def) throw new ScraperError(`Bilinmeyen seçenek: --${name}. Yardım için --help kullanın.`, 'BAD_ARG');
      const key = camelCase(def.name);
      if (def.flag) {
        if (inline !== null) throw new ScraperError(`--${name} bir değer almaz.`, 'BAD_ARG');
        values[key] = true;
      } else {
        let value = inline;
        if (value === null) {
          value = argv[++i];
          if (value === undefined || (value.startsWith('--') && value.length > 2)) {
            throw new ScraperError(`--${name} için bir değer gerekli (${def.arg}).`, 'BAD_ARG');
          }
        }
        values[key] = value;
      }
      explicit.add(key);
    } else if (token.startsWith('-') && token.length > 1 && !/^-\d/.test(token)) {
      const alias = token.slice(1);
      const def = OPTION_BY_NAME.get(alias);
      if (!def) throw new ScraperError(`Bilinmeyen seçenek: ${token}. Yardım için --help kullanın.`, 'BAD_ARG');
      const key = camelCase(def.name);
      if (def.flag) {
        values[key] = true;
      } else {
        const value = argv[++i];
        if (value === undefined) throw new ScraperError(`${token} için bir değer gerekli (${def.arg}).`, 'BAD_ARG');
        values[key] = value;
      }
      explicit.add(key);
    } else {
      positionals.push(token);
    }
  }
  return { values, explicit, positionals };
}

function helpText() {
  const lines = [];
  lines.push(`Goodreads Yorum Çekici v${VERSION}`);
  lines.push('Goodreads kitap sayfasındaki tüm herkese açık yorumları çeker, filtreler ve JSON/CSV olarak kaydeder.');
  lines.push('');
  lines.push('KULLANIM');
  lines.push('  goodreads-scraper <goodreads-url-veya-kitap-id> [seçenekler]');
  lines.push('  goodreads-scraper --url <goodreads-url> [seçenekler]');
  lines.push('  goodreads-scraper            (argümansız çalıştırılırsa interaktif sorular sorar)');
  lines.push('');
  const groups = [...new Set(OPTION_DEFS.map((d) => d.group))];
  for (const group of groups) {
    lines.push(group.toUpperCase());
    for (const def of OPTION_DEFS.filter((d) => d.group === group)) {
      const left = `  ${def.alias ? `-${def.alias}, ` : '    '}--${def.name}${def.arg ? ' ' + def.arg : ''}`;
      lines.push(`${left.padEnd(40)}${def.desc}`);
    }
    lines.push('');
  }
  lines.push('ÖRNEKLER');
  lines.push('  # Tüm yorumları çek (JSON + CSV)');
  lines.push('  goodreads-scraper https://www.goodreads.com/book/show/28507895');
  lines.push('');
  lines.push('  # Sadece 5 yıldız veren, en az 5 beğeni almış yorumlar');
  lines.push('  goodreads-scraper 28507895 --rating 5 --min-likes 5');
  lines.push('  # 4-5 yıldız arası, en az 5 beğeni almış yorumlar');
  lines.push('  goodreads-scraper 28507895 --min-rating 4 --max-rating 5 --min-likes 5');
  lines.push('');
  lines.push('  # En yeni yorumlardan, İngilizce, 2020 sonrası, sadece CSV');
  lines.push('  goodreads-scraper 28507895 --sort newest --language en --after-date 2020-01-01 --format csv -o data/ada');
  lines.push('');
  lines.push('  # Yalnızca bu baskının yorumları, ilk 100 yorum, metinde "science" geçenler');
  lines.push('  goodreads-scraper 28507895 --edition this --max-reviews 100 --text-contains science');
  lines.push('');
  lines.push('NOTLAR');
  lines.push('  • URL bir reviewFilters parametresi içeriyorsa (ör. başka sayfadan kopyalanmışsa) sıralama, puan,');
  lines.push('    dil, arama ve baskı filtreleri otomatik okunur. URL\'deki after token\'ı varsayılan olarak yok sayılır');
  lines.push('    (tüm yorumlar ilk sayfadan çekilir); yalnızca o noktadan devam etmek için --use-token ekleyin.');
  lines.push('  • --limit ve diğer "indirme sonrası" filtreler tüm yorumlar indirildikten sonra uygulanır.');
  lines.push('  • CSV dosyası Excel uyumlu UTF-8 BOM ile yazılır; yorumun düz metni (text) ve ham HTML\'i (text_html) ayrı sütunlardadır.');
  return lines.join('\n');
}

function mergeAndValidateSettings(values, explicit, urlFilters) {
  const fromUrl = settingsFromReviewFilters(urlFilters);
  const s = {
    edition: fromUrl.edition || 'all',
    sort: fromUrl.sort || 'popular',
    language: fromUrl.language || 'all',
    ratingMin: fromUrl.ratingMin ?? null,
    ratingMax: fromUrl.ratingMax ?? null,
    searchText: fromUrl.searchText ?? null,
    after: fromUrl.after ?? null,
  };

  if (explicit.has('edition')) s.edition = String(values.edition).toLowerCase();
  if (explicit.has('sort')) s.sort = String(values.sort).toLowerCase();
  if (explicit.has('language')) s.language = String(values.language).toLowerCase();
  if (explicit.has('search')) s.searchText = String(values.search);

  if (explicit.has('rating')) {
    const r = parseInteger(values.rating, 'rating', { min: 1, max: 5 });
    s.ratingMin = r;
    s.ratingMax = r;
  } else {
    if (explicit.has('minRating')) {
      s.ratingMin = parseInteger(values.minRating, 'min-rating', { min: 1, max: 5 });
      if (s.ratingMax !== null && s.ratingMax < s.ratingMin) s.ratingMax = null;
    }
    if (explicit.has('maxRating')) {
      s.ratingMax = parseInteger(values.maxRating, 'max-rating', { min: 1, max: 5 });
      if (s.ratingMin !== null && s.ratingMin > s.ratingMax) s.ratingMin = null;
    }
  }

  if (!['all', 'this'].includes(s.edition)) {
    throw new ScraperError(`Geçersiz --edition değeri: "${s.edition}" (all veya this olmalı).`, 'BAD_ARG');
  }
  if (!SORT_MAP[s.sort]) {
    throw new ScraperError(`Geçersiz --sort değeri: "${s.sort}" (popular, newest veya oldest olmalı).`, 'BAD_ARG');
  }
  if (s.language !== 'all' && !/^[a-z]{2,3}$/.test(s.language)) {
    throw new ScraperError(`Geçersiz --language değeri: "${s.language}" (örn. en, tr, nl veya all).`, 'BAD_ARG');
  }
  if (s.ratingMin !== null && s.ratingMax !== null && s.ratingMin > s.ratingMax) {
    throw new ScraperError(`--min-rating (${s.ratingMin}) --max-rating (${s.ratingMax}) değerinden büyük olamaz.`, 'BAD_ARG');
  }
  if (s.searchText !== null && !s.searchText.trim()) s.searchText = null;

  return s;
}

function buildRuntimeOptions(values) {
  const num = (key, name, opts) => (values[key] === undefined ? null : parseInteger(values[key], name, opts));
  const opts = {
    pageSize: parseInteger(values.pageSize ?? 100, 'page-size', { min: 1, max: 100 }),
    delay: parseInteger(values.delay ?? 500, 'delay', { min: 0, max: 60000 }),
    timeout: parseInteger(values.timeout ?? 30000, 'timeout', { min: 1000, max: 300000 }),
    retries: parseInteger(values.retries ?? 4, 'retries', { min: 0, max: 10 }),
    maxPages: num('maxPages', 'max-pages', { min: 1, max: 100000 }),
    maxReviews: num('maxReviews', 'max-reviews', { min: 1, max: 100000000 }),
    minLikes: num('minLikes', 'min-likes', { min: 0, max: 100000000 }),
    limit: num('limit', 'limit', { min: 1, max: 100000000 }),
    afterDate: values.afterDate !== undefined ? parseDateArg(String(values.afterDate), 'after-date') : null,
    beforeDate: values.beforeDate !== undefined ? parseDateArg(String(values.beforeDate), 'before-date') : null,
    textContains: values.textContains !== undefined ? String(values.textContains) : null,
    excludeSpoilers: Boolean(values.excludeSpoilers),
    ratedOnly: Boolean(values.ratedOnly),
    format: String(values.format ?? 'both').toLowerCase(),
    output: values.output !== undefined ? String(values.output) : null,
    useToken: Boolean(values.useToken),
    resume: Boolean(values.resume),
    quiet: Boolean(values.quiet),
  };
  if (!['both', 'json', 'csv'].includes(opts.format)) {
    throw new ScraperError(`Geçersiz --format değeri: "${opts.format}" (both, json veya csv olmalı).`, 'BAD_ARG');
  }
  if (opts.afterDate && opts.beforeDate && opts.afterDate > opts.beforeDate) {
    throw new ScraperError('--after-date, --before-date değerinden sonra olamaz.', 'BAD_ARG');
  }
  return opts;
}

function trNumber(n) {
  return typeof n === 'number' ? n.toLocaleString('tr-TR') : String(n ?? '-');
}

function fmtPercent(part, total) {
  if (!total) return '';
  return ` (%${Math.min(100, Math.floor((part / total) * 100))})`;
}

async function runWithParsed(values, explicit, positionals) {
  const log = createLogger(Boolean(values.quiet));

  const input = values.url || positionals[0];
  if (!input) {
    throw new ScraperError('Goodreads URL veya kitap ID\'si gerekli. Örnek: goodreads-scraper https://www.goodreads.com/book/show/28507895', 'BAD_INPUT');
  }
  if (positionals.length > 1) {
    throw new ScraperError('Yalnızca tek bir URL/ID kabul edilir.', 'BAD_INPUT');
  }

  const parsedInput = parseGoodreadsInput(input);
  const settings = mergeAndValidateSettings(values, explicit, parsedInput.reviewFilters);
  const rt = buildRuntimeOptions(values);
  const postFilters = normalizePostFilters({
    minLikes: rt.minLikes,
    afterDate: rt.afterDate,
    beforeDate: rt.beforeDate,
    textContains: rt.textContains,
    excludeSpoilers: rt.excludeSpoilers,
    ratedOnly: rt.ratedOnly,
    limit: rt.limit,
  });
  const paths = resolveOutputPaths({ output: rt.output, bookId: parsedInput.bookId, format: rt.format });
  const startedAt = Date.now();

  log.info(`Goodreads Yorum Çekici v${VERSION}`);
  log.info(`Kitap sayfası okunuyor: https://www.goodreads.com/book/show/${parsedInput.bookId}/reviews`);
  const info = await discoverBook(parsedInput.bookId, { timeout: rt.timeout, retries: rt.retries, log });

  log.ok(`Kitap: ${info.title || '(başlık yok)'}${info.author ? ` — ${info.author}` : ''}`);
  log.step(`Kitap ID: ${info.legacyBookId} | Work ID: ${info.workId}`);
  const siteStats = [`${trNumber(info.stats.ratingsCount)} puan`, `${trNumber(info.stats.textReviewsCount)} metin yorumu`];
  if (info.stats.averageRating !== null) siteStats.unshift(`ortalama ${info.stats.averageRating}`);
  log.step(`Goodreads istatistikleri: ${siteStats.join(', ')}`);
  log.step(`__NEXT_DATA__ içinden alındı: workId + GraphQL uç noktası (${info.api.dataSource}) + API anahtarı`);

  const serverFilters = buildGraphqlFilters(settings, info);
  const serverDescriptions = describeServerFilters(serverFilters);
  const postDescriptions = describePostFilters(postFilters);
  log.info(`Sunucu filtreleri: ${serverDescriptions.join(' | ')}`);
  if (postDescriptions.length > 0) log.info(`İndirme sonrası filtreler: ${postDescriptions.join(' | ')}`);

  const startAfter = rt.useToken ? settings.after || null : null;
  if (settings.after && !rt.useToken && !rt.resume) {
    log.info('URL\'deki after token\'ı yok sayılıyor; tüm yorumlar ilk sayfadan çekilecek (--use-token ile o noktadan devam edilebilir).');
  }

  const filtersKey = JSON.stringify({ legacyBookId: info.legacyBookId, serverFilters });
  let resumeState = null;
  let checkpoint = null;
  if (rt.resume) {
    checkpoint = await readCheckpoint(paths.checkpoint);
    if (checkpoint) {
      if (checkpoint.filtersKey !== filtersKey) {
        throw new ScraperError(
          `Checkpoint farklı kitap/filtreye ait: ${paths.checkpoint}. --resume kaldırın veya farklı bir --output kullanın.`,
          'CHECKPOINT_MISMATCH'
        );
      }
      resumeState = checkpoint;
      log.info(
        `Checkpoint bulundu: ${trNumber(checkpoint.reviews ? checkpoint.reviews.length : 0)} yorum, ${checkpoint.pages || 0} sayfa — kaldığı yerden devam ediliyor.`
      );
    } else {
      log.warn(`--resume verildi ancak checkpoint bulunamadı: ${paths.checkpoint} (baştan başlanıyor).`);
    }
  }

  let crawler;
  if (checkpoint && checkpoint.nextAfter === null && Array.isArray(checkpoint.reviews)) {
    // Önceki çalışma tüm sayfaları bitirmiş, yalnızca çıktı yazımı kalmamış olabilir.
    crawler = {
      reviews: checkpoint.reviews,
      uniqueCount: checkpoint.reviews.length,
      totalCount: checkpoint.totalCount ?? null,
      pages: checkpoint.pages || 0,
      complete: true,
      stopReason: 'done',
      nextAfter: null,
    };
    log.info('Checkpoint tamamlanmış; çıktı dosyaları yeniden yazılıyor.');
  } else {
    crawler = await crawlReviews({
      info,
      filters: serverFilters,
      startAfter,
      pageSize: rt.pageSize,
      delay: rt.delay,
      timeout: rt.timeout,
      retries: rt.retries,
      maxPages: rt.maxPages,
      maxReviews: rt.maxReviews,
      resumeState,
      log,
      onPage: async (p) => {
        const sample = p.lastAdded
          ? ` | son: ${p.lastAdded.user_name || '?'} (${p.lastAdded.rating > 0 ? `${p.lastAdded.rating}★` : 'puansız'})`
          : '';
        log.step(
          `Sayfa ${p.page}: +${p.added} yeni, toplam ${trNumber(p.totalFetched)}/${trNumber(p.totalCount)}${fmtPercent(p.totalFetched, p.totalCount)}${sample}`
        );
        await writeCheckpoint(paths.checkpoint, {
          version: 1,
          savedAt: new Date().toISOString(),
          filtersKey,
          legacyBookId: info.legacyBookId,
          serverFilters,
          totalCount: p.totalCount,
          pages: p.page,
          nextAfter: p.nextToken,
          reviews: p.reviews,
        });
      },
    });
  }

  const finalReviews = applyPostFilters(crawler.reviews, postFilters);
  const scrapedAt = new Date().toISOString();
  const payload = buildJsonPayload({
    info,
    crawler,
    serverFilters,
    serverDescriptions,
    postFilters,
    postDescriptions,
    finalReviews,
    sourceUrl: parsedInput.url,
    version: VERSION,
    scrapedAt,
    hasServerFilter: Boolean(
      serverFilters.ratingMin || serverFilters.ratingMax || serverFilters.languageCode ||
      serverFilters.searchText || serverFilters.resourceType === 'BOOK'
    ),
  });

  const written = [];
  if (rt.format === 'both' || rt.format === 'json') {
    written.push(await writeJson(paths.files.json, payload));
  }
  if (rt.format === 'both' || rt.format === 'csv') {
    written.push(await writeCsv(paths.files.csv, finalReviews));
  }

  if (crawler.complete) {
    await removeFile(paths.checkpoint);
  }

  const duration = formatDuration(Date.now() - startedAt);
  const apiTotal = crawler.totalCount;
  const missing = crawler.complete && apiTotal !== null ? Math.max(0, apiTotal - crawler.uniqueCount) : null;

  log.info('');
  log.info('ÖZET');
  log.info(`  Kitap               : ${info.title || '-'}${info.author ? ` — ${info.author}` : ''}`);
  log.info(`  API toplam yorum    : ${trNumber(apiTotal)}`);
  log.info(`  Çekilen benzersiz   : ${trNumber(crawler.uniqueCount)} (${crawler.pages} sayfa)`);
  if (postDescriptions.length > 0) {
    log.info(`  Filtre sonrası çıktı: ${trNumber(finalReviews.length)}`);
  }
  log.info(`  API'de eksik        : ${missing === null ? '-' : trNumber(missing)}`);
  log.info(`  Durum               : ${crawler.complete ? 'tamamlandı' : `kısmi (${crawler.stopReason})`}`);
  log.info(`  Süre                : ${duration}`);
  for (const f of written) log.info(`  Yazıldı             : ${f}`);
  if (!crawler.complete) {
    log.warn(
      `İndirme tamamlanmadı (${crawler.stopReason}). Kalan yorumlar için aynı komuta --resume ekleyin. Checkpoint: ${paths.checkpoint}`
    );
  }
  const hasServerFilter = Boolean(
    serverFilters.ratingMin || serverFilters.ratingMax || serverFilters.languageCode ||
    serverFilters.searchText || serverFilters.resourceType === 'BOOK'
  );
  const gap = !hasServerFilter && apiTotal !== null && info.stats.textReviewsCount !== null
    ? info.stats.textReviewsCount - apiTotal
    : null;
  if (gap && gap > 0) {
    log.info(
      `  Not: Goodreads sayfası ${trNumber(info.stats.textReviewsCount)} metin yorumu gösteriyor; GraphQL listesi ${trNumber(apiTotal)} erişilebilir yorum döndürüyor (${trNumber(gap)} yorum API'de listelenmiyor; silinmiş/gizlenmiş olabilir veya istatistik gecikmesidir).`
    );
  }
  if (missing !== null && missing > 0) {
    log.warn(`API toplamı ile çekilen benzersiz yorum sayısı arasında ${missing} fark var (sayfalar arası tekrar veya API tutarsızlığı olabilir).`);
  }
  return payload;
}

async function interactive() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question, def = '') => {
    const answer = (await rl.question(question)).trim();
    return answer || def;
  };
  try {
    console.log(`Goodreads Yorum Çekici v${VERSION} — interaktif mod`);
    console.log('Boş bıraktığınız alanlarda varsayılan değerler kullanılır.\n');
    const url = await ask('1) Goodreads kitap URL\'si veya kitap ID\'si: ');
    if (!url) throw new ScraperError('URL/ID girilmedi.', 'BAD_INPUT');
    const sort = await ask('2) Sıralama [popular/newest/oldest] (popular): ', 'popular');
    const rating = await ask('3) Puan filtresi [1-5, boş = hepsi]: ');
    const language = await ask('4) Dil kodu [örn. en, tr; boş = hepsi]: ');
    const output = await ask('5) Çıktı dosyası/klasörü [varsayılan: output/<id>_reviews]: ');
    const values = { sort };
    const explicit = new Set(['sort']);
    if (rating) {
      values.rating = rating;
      explicit.add('rating');
    }
    if (language) {
      values.language = language;
      explicit.add('language');
    }
    if (output) {
      values.output = output;
      explicit.add('output');
    }
    await runWithParsed(values, explicit, [url]);
  } catch (err) {
    if (err instanceof ScraperError) {
      console.error(`[HATA] ${err.message}`);
      process.exitCode = 1;
    } else {
      console.error(`[HATA] Beklenmeyen hata: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    }
  }
  // Çift tıklanarak açılan pencerede özet/hataların okunabilmesi için kapanmadan önce bekle.
  try {
    console.log('');
    await ask('Kapatmak için Enter\'a basın...');
  } catch {
    /* girdi kapandıysa yok say */
  }
  rl.close();
}

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    console.error(`[HATA] ${err.message}`);
    process.exitCode = 2;
    return;
  }
  const { values, explicit, positionals } = parsed;

  if (values.help || values.h) {
    console.log(helpText());
    return;
  }
  if (values.version || values.V) {
    console.log(VERSION);
    return;
  }

  const hasInput = Boolean(values.url || positionals.length > 0 || explicit.has('url'));
  try {
    if (!hasInput) {
      if (process.stdin.isTTY && process.stdout.isTTY) {
        await interactive();
        return;
      }
      console.log(helpText());
      process.exitCode = 2;
      return;
    }
    await runWithParsed(values, explicit, positionals);
  } catch (err) {
    if (err instanceof ScraperError) {
      console.error(`[HATA] ${err.message}`);
      process.exitCode = 1;
    } else {
      console.error(`[HATA] Beklenmeyen hata: ${err && err.stack ? err.stack : err}`);
      process.exitCode = 1;
    }
  }
}

module.exports = { main, parseArgs, mergeAndValidateSettings, helpText };
