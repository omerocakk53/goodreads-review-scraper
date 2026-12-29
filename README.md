# 📚 Goodreads Yorum Çekici

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A518-3c873a?logo=node.js&logoColor=white)](https://nodejs.org)
[![Bağımlılık](https://img.shields.io/badge/çalışma%20zamanı%20bağımlılığı-0-brightgreen)](#)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0078d7)](#6-exe-olarak-derleme)
[![Lisans](https://img.shields.io/badge/kullanım-kişisel%20%2F%20araştırma-orange)](#8-sınırlamalar)

Goodreads kitap sayfasındaki **tüm herkese açık yorumları** çeken, sunucu tarafında ve indirme sonrasında filtreleyen, sonuçları **JSON + CSV** olarak kaydeden sıfır bağımlılıklı bir Node.js CLI aracıdır. `@yao-pkg/pkg` ile tek dosyalık Windows `.exe` (ve macOS/Linux) çalıştırılabilirine dönüştürülebilir.

> **Örnek çalıştırma:** <https://www.goodreads.com/book/show/28507895> (*Ada Twist, Scientist*) → 1.210 erişilebilir yorumun tamamı, 13 sayfa, ~21 saniye, 0 eksik.

### ✨ Özellikler

- 🔎 **Tam veri:** Yorum metni (düz metin + ham HTML), puan, tarihler, beğeni/yorum sayısı, spoiler, raf, etiketler, yorumcu bilgisi ve yorum URL'si
- 🧩 **İki katmanlı filtreleme:** GraphQL tarafında sıralama / puan / dil / arama / baskı; indirme sonrasında beğeni / tarih / metin / spoiler / puansızlar
- 💾 **JSON + CSV çıktısı:** Excel uyumlu UTF-8 BOM'lu CSV ve zengin meta veri içeren JSON
- 🔗 **URL'deki `reviewFilters`'ı anlar:** Goodreads arayüzünde filtrelediğiniz sayfanın adresini yapıştırmanız yeterli
- 🛡️ **Sağlam indirme:** AWS WAF engeline karşı otomatik GraphQL yedeği, üstel geri çekilmeli yeniden deneme, checkpoint + `--resume` ile kaldığı yerden devam
- 🖥️ **Çift tıklanabilir `.exe`:** Argümansız çalıştırınca interaktif sorular sorar
- 📦 **Sıfır çalışma zamanı bağımlılığı:** Yalnızca Node.js 18+ yerleşik `fetch`'i kullanır

### 📑 İçindekiler

1. [Site analizi: veri nerede ve nasıl geliyor?](#1-site-analizi-veri-nerede-ve-nasıl-geliyor)
2. [Hızlı başlangıç](#2-hızlı-başlangıç)
3. [Kullanım ve seçenekler](#3-kullanım-ve-seçenekler)
4. [Çıktı biçimi](#4-çıktı-biçimi)
5. [Sağlamlık, WAF ve checkpoint](#5-sağlamlık-waf-ve-checkpoint)
6. [`.exe` olarak derleme](#6-exe-olarak-derleme)
7. [Proje yapısı](#7-proje-yapısı)
8. [Sınırlamalar](#8-sınırlamalar)

---

## 1. Site analizi: veri nerede ve nasıl geliyor?

### 1.1 Sayfa yapısı ve `__NEXT_DATA__`

`https://www.goodreads.com/book/show/<id>/reviews` sayfası Next.js (SSR) ile üretiliyor. HTML içinde gövdelenmiş şu etiket var:

```html
<script id="__NEXT_DATA__" type="application/json">{ ... }</script>
```

Bu JSON'un içindeki `props.pageProps.apolloState`, Apollo GraphQL önbelleğinin düzleştirilmiş hâli:

| Anahtar | İçerik |
| --- | --- |
| `ROOT_QUERY.getBookByLegacyId({"legacyId":"28507895"})` | `{ "__ref": "Book:kca://book/..." }` → kitap kaydına referans |
| `ROOT_QUERY.getReviews` | `{ totalCount, edges: [{ node: { "__ref": "Review:..." } }], pageInfo: { prevPageToken, nextPageToken } }` |
| `Review:kca://review:...` | Yorumun kendisi: `text`, `rating`, `preciseRating`, `createdAt`, `updatedAt`, `lastRevisionAt`, `likeCount`, `commentCount`, `spoilerStatus`, `recommendFor`, `creator` (User ref), `shelving` (Shelf ref) |
| `User:<legacyId>` | Kullanıcı: ad, profil URL'si, avatar, `isAuthor`, `textReviewsCount` |
| `Shelving:{...}` | Raf adı, etiketler (`taggings`), yorumun web adresi (`webUrl` → `/review/show/<id>`) |
| `Work:kca://work/...` | `stats`: `averageRating`, `ratingsCount`, `ratingsCountDist`, `textReviewsCount`, `textReviewsLanguageCounts`; `editions.webUrl` |

`pageProps` ayrıca şunları veriyor: `dataSource: "Production"`, `apiKey: "da2-..."`, `query`, `locale`.

**Önemli sınır:** `__NEXT_DATA__` yalnızca **ilk 30 yorumu** taşır. Devamı için `pageInfo.nextPageToken` vardır. Sayfa sunucu tarafında `?reviewFilters=...` parametresini **dikkate almaz** (aşağıda); yani HTML'i farklı token'larla çekerek sayfalama yapılamaz. Bu yüzden araç HTML'i yalnızca keşif için kullanır.

### 1.2 URL'deki `reviewFilters` ve GraphQL

Yorumlar sayfasında filtre uygulandığında URL şu biçime girer:

```
/reviews?reviewFilters=eyJhZnRlciI6Ik5EQTVMREUyTURZd056SXlOalE0TWpZIn0%3D
```

Bu değer `base64(JSON)`'dur:

```json
{ "after": "NDA5LDE2MDYwNzIyNjQ4MjY" }
```

Kullanıcının verdiği URL'deki `after` token'ı, ilk sayfanın `nextPageToken` değerinin aynısıdır (yani 2. sayfanın başlangıcı). `reviewFilters` içinde taşınabilen alanlar (Goodreads istemci kodundan):

| Alan | Anlamı | Örnek |
| --- | --- | --- |
| `after` | Sayfalama token'ı (önceki sayfanın `nextPageToken`'ı) | `"NDA5LDE2MDYw..."` |
| `sort` | `DEFAULT` (popüler), `NEWEST`, `OLDEST` | `"NEWEST"` |
| `ratingMin` / `ratingMax` | Puan aralığı (1-5) | `4`, `5` |
| `languageCode` | Yorum dili; `null`/`"all"` = tüm diller | `"en"` |
| `searchText` | Yorum metninde arama | `"science"` |
| `bookId` | Yalnızca bu baskı seçiliyse baskının KCA kimliği | `"kca://book/..."` |

İstemci bu durumu okuyup şu GraphQL sorgusunu gönderiyor (kaynak: `_next/static/chunks/9368-*.js`):

```graphql
query getReviews($filters: BookReviewsFilterInput!, $pagination: PaginationInput) {
  getReviews(filters: $filters, pagination: $pagination) { ... }
}
```

- **Uç nokta:** `https://kxbwmqov6jgg3daaamb744ycu4.appsync-api.us-east-1.amazonaws.com/graphql` (Production; `_app-*.js` içindeki yapılandırma)
- **Kimlik doğrulama:** `x-api-key: <pageProps.apiKey>` (herkese açık, sayfa HTML'inde gömülü)
- **`filters`:** `resourceType: "WORK"` + `resourceId: workId` (tüm baskılar) **veya** `resourceType: "BOOK"` + `resourceId: bookId` (yalnızca bu baskı); opsiyonel `sort`, `languageCode`, `ratingMin`, `ratingMax`, `searchText`
- **`pagination`:** `{ after, limit }` — `limit` en fazla **100** (daha büyük değerde API `null` döndürüyor)
- `viewerHasLiked` alanı oturumsuz isteklerde `Unauthorized` hatası verdiği için sorgudan çıkarıldı.
- `createdAt` gibi alanlar API'de bazen bilimsel gösterimle (`1.793105052452E12`) döner; JS `Number` olarak sorunsuz okur, aracın ISO tarihe çevirir.

Araç bu nedenle sayfa HTML'inden `workId`, `bookId`, uç nokta ve API anahtarını alır; yorumların tamamını **doğrudan GraphQL'den 100'erli sayfalarla** çeker. HTML sayfası AWS WAF tarafından engellenirse (HTTP 202) kitap bilgisi aynı GraphQL uç noktasından `getBookByLegacyId` sorgusuyla alınır.

### 1.3 "1216" ile "1210" farkı

- Goodreads istatistiği (`work.stats.textReviewsCount`): **1.216** metin yorumu (sayfada "1,216 reviews" görünür).
- GraphQL `getReviews.totalCount`: **1.210**.
- Kapsamlı testte `DEFAULT`, `NEWEST` ve dil filtreli (`en`) taramaların birleşimi de **1.210 tekil yorum** verdi; 41 sayfanın tamamı (30'arlı) hatasız, tekrarsız indi.

Yani 6 yorum Goodreads'in genel istatistiğine dâhil ama herkese açık yorum listesinde (API'de) dönmüyor (silinmiş/gizlenmiş yorum ya da istatistik gecikmesi). Araç, çıktının `meta.result` bölümünde bu farkı açıkça raporlar:

```json
"result": {
  "reviews_in_output": 1210,
  "expected_api_total": 1210,
  "missing_from_api": 0,
  "site_text_reviews_minus_api_total": 6
}
```

---

## 2. Hızlı başlangıç

Gereksinim: Node.js 18+ (fetch yerleşik). Çalıştırmak için ek paket gerekmez.

```bash
# Tüm yorumları çek (JSON + CSV → output/28507895_reviews.json ve .csv)
node bin/goodreads-scraper.js https://www.goodreads.com/book/show/28507895

# Kitap ID'siyle
npm start -- 28507895

# Argümansız çalıştırınca interaktif sorular sorar (exe'ye çift tıklama senaryosu)
node bin/goodreads-scraper.js
```

Hazır çalıştırılabilirler (Node.js veya kütüphane gerekmez) → **[Releases · v1.0.0](https://github.com/omerocakk53/goodreads-review-scraper/releases/tag/v1.0.0)**

| Platform | İndirilecek dosya |
| --- | --- |
| Windows 10/11 x64 | [`goodreads-scraper.exe`](https://github.com/omerocakk53/goodreads-review-scraper/releases/download/v1.0.0/goodreads-scraper.exe) |
| macOS Apple Silicon (M1–M4) | [`goodreads-scraper-macos-arm64`](https://github.com/omerocakk53/goodreads-review-scraper/releases/download/v1.0.0/goodreads-scraper-macos-arm64) |
| macOS Intel | [`goodreads-scraper-macos-x64`](https://github.com/omerocakk53/goodreads-review-scraper/releases/download/v1.0.0/goodreads-scraper-macos-x64) |
| Linux x64 (glibc) | [`goodreads-scraper-linux`](https://github.com/omerocakk53/goodreads-review-scraper/releases/download/v1.0.0/goodreads-scraper-linux) |

```bat
:: Windows
goodreads-scraper.exe https://www.goodreads.com/book/show/28507895
goodreads-scraper.exe            :: interaktif mod
goodreads-scraper.exe --help
```

```bash
# macOS / Linux: indirdikten sonra çalıştırma izni verin, ardından çalıştırın
chmod +x goodreads-scraper-macos-arm64
./goodreads-scraper-macos-arm64 28507895
./goodreads-scraper-macos-arm64            # interaktif mod
```

Depoyu klonlayıp denemek için:

```bash
git clone https://github.com/omerocakk53/goodreads-review-scraper.git
cd goodreads-review-scraper
node bin/goodreads-scraper.js 28507895
```

---

## 3. Kullanım ve seçenekler

```
goodreads-scraper <goodreads-url-veya-kitap-id> [seçenekler]
goodreads-scraper --url <url> [seçenekler]
```

### Girdi

| Seçenek | Açıklama |
| --- | --- |
| konum argümanı / `--url <url>` | Kitap URL'si (`/book/show/<id>`, slug'lı veya `/reviews` sayfası) ya da yalnızca sayısal ID |

URL bir `reviewFilters` içeriyorsa **sıralama, puan, dil, arama ve baskı filtreleri otomatik okunur**; açıkça verilen CLI seçenekleri URL'dekini ezer. URL'deki `after` token'ı varsayılan olarak **yok sayılır** (tüm yorumlar ilk sayfadan çekilir); yalnızca o noktadan devam etmek için `--use-token` kullanılır.

### Sunucu filtreleri (GraphQL'e gider; toplam sayıyı ve sayfalamayı değiştirir)

| Seçenek | Açıklama |
| --- | --- |
| `--edition <all\|this>` | `all`: tüm baskıların yorumları (`WORK`, varsayılan) · `this`: yalnızca bu baskı (`BOOK`) |
| `--sort <popular\|newest\|oldest>` | Sıralama (varsayılan `popular`) |
| `--rating <1-5>` | Tam puan filtresi (ör. yalnızca 5 yıldız) |
| `--min-rating <1-5>` / `--max-rating <1-5>` | Puan aralığı (ör. 4-5 yıldız) |
| `--language <kod\|all>` | Yorum dili (`en`, `tr`, `nl`…; varsayılan `all`) |
| `--search <metin>` | Yorum metninde sunucu tarafında arama |
| `--use-token` | URL'deki `after` token'ından devam et |

### İndirme sonrası filtreler (tüm yorumlar indirildikten sonra uygulanır)

| Seçenek | Açıklama |
| --- | --- |
| `--min-likes <n>` | En az `n` beğeni almış yorumlar |
| `--after-date <YYYY-MM-DD>` / `--before-date <YYYY-MM-DD>` | Yazılma tarihi aralığı (dâhil) |
| `--text-contains <metin>` | Metin içinde arama (büyük/küçük harf duyarsız) |
| `--exclude-spoilers` | Spoiler işaretli yorumları hariç tut |
| `--rated-only` | Puanı olmayan (`rating: 0`) yorumları hariç tut |
| `--limit <n>` | Filtrelerden sonra en fazla `n` yorum yaz |

> Not: `--rating` gibi sunucu filtreleri API'de `rating: 0` olan (puansız) yorumları zaten kapsam dışında bırakır. Tüm yorumlarda 103 tanesi puansızdır.

### İndirme / sağlamlık

| Seçenek | Varsayılan | Açıklama |
| --- | --- | --- |
| `--page-size <1-100>` | `100` | Sayfa başına yorum (API üst sınırı 100) |
| `--delay <ms>` | `500` | Sayfalar arası bekleme (WAF'a yakalanmamak için) |
| `--timeout <ms>` | `30000` | İstek zaman aşımı |
| `--retries <n>` | `4` | Ağ/5xx hatalarında üstel geri çekilmeli yeniden deneme |
| `--max-pages <n>` | — | Kısmi indirme: en fazla `n` sayfa |
| `--max-reviews <n>` | — | Kısmi indirme: en fazla `n` yorum (son sayfa gerektiği kadar istenir) |
| `--resume` | kapalı | Yarım kalan indirmeye `*.checkpoint.json` dosyasından devam et |

### Çıktı / diğer

| Seçenek | Varsayılan | Açıklama |
| --- | --- | --- |
| `--format <both\|json\|csv>` | `both` | Çıktı biçimi |
| `-o, --output <yol>` | `output/<id>_reviews` | Dosya adı öneki veya var olan klasör (`.json`/`.csv` uzantıları otomatik eklenir) |
| `--quiet` | kapalı | Bilgi mesajlarını gizle (uyarılar ve özet kalır) |
| `-h, --help` / `-V, --version` | | Yardım / sürüm |

### Örnekler

```bash
# 1) Tüm yorumlar (önerilen)
node bin/goodreads-scraper.js 28507895

# 2) Yalnızca 5 yıldız veren, en az 20 beğeni almış yorumlar → CSV
node bin/goodreads-scraper.js 28507895 --rating 5 --min-likes 20 --format csv -o data/ada_5yildiz

# 3) 4-5 yıldız, İngilizce, 2020 sonrası, en yeni sıralamayla
node bin/goodreads-scraper.js 28507895 --min-rating 4 --max-rating 5 --language en --sort newest --after-date 2020-01-01

# 4) Yalnızca bu baskı, metninde "science" geçen ilk 100 yorum
node bin/goodreads-scraper.js 28507895 --edition this --text-contains science --limit 100

# 5) Kısmi indirip sonra tamamlama (WAF engeli vb. durumlarda)
node bin/goodreads-scraper.js 28507895 --max-pages 3 -o data/ada
node bin/goodreads-scraper.js 28507895 --resume -o data/ada

# 6) Kullanıcının verdiği gibi token içeren URL: filtreler okunur, baştan başlanır
node bin/goodreads-scraper.js "https://www.goodreads.com/book/show/28507895/reviews?reviewFilters=eyJhZnRlciI6Ik5EQTVMREUyTURZd056SXlOalE0TWpZIn0%3D"
# ... yalnızca token'dan sonrasını (2. sayfadan itibaren) almak için:
node bin/goodreads-scraper.js "https://www.goodreads.com/book/show/28507895/reviews?reviewFilters=eyJhZnRlciI6Ik5EQTVMREUyTURZd056SXlOalE0TWpZIn0%3D" --use-token
```

---

## 4. Çıktı biçimi

### JSON

```jsonc
{
  "meta": {
    "tool": "goodreads-review-scraper",
    "version": "1.0.0",
    "scraped_at": "2026-12-28T...",
    "source_url": "...",
    "book": { "legacy_id": 28507895, "kca_id": "...", "work_id": "...", "title": "Ada Twist, Scientist", "author": "Andrea Beaty", "url": "...", "image_url": "..." },
    "site_stats": { "average_rating": 4.47, "ratings_count": 9077, "text_reviews_count": 1216, "language_counts": [ ... ] },
    "crawl": { "pages_fetched": 13, "api_total_count": 1210, "unique_reviews_fetched": 1210, "complete": true, "stop_reason": "done" },
    "server_filters": { "graphql": { ... }, "description": [ ... ] },
    "post_filters": { "options": { ... }, "description": [ ... ] },
    "result": { "reviews_in_output": 1210, "expected_api_total": 1210, "missing_from_api": 0, "site_text_reviews_minus_api_total": 6 }
  },
  "reviews": [ { /* aşağıdaki alanlar */ } ]
}
```

Her yorum kaydı:

| Alan | Açıklama |
| --- | --- |
| `raw_id`, `review_id` | GraphQL kimliği ve kısa kimliği |
| `legacy_review_id`, `review_url` | Sayısal yorum ID'si ve `goodreads.com/review/show/<id>` adresi |
| `user_id`, `user_name`, `user_url`, `user_image` | Yorumcu bilgileri |
| `user_is_author`, `user_text_reviews_count` | Yorumcu yazar mı, toplam kaç metin yorumu var |
| `rating`, `precise_rating` | 0-5 tam puan ve ondalıklı puan (`0` = puan verilmemiş) |
| `created_at`, `created_at_ms`, `updated_at`, `last_revision_at` | ISO 8601 tarihler (UTC) + milisaniye |
| `like_count`, `comment_count` | Beğeni ve yorum sayısı |
| `spoiler`, `recommend_for`, `pre_release_book_source` | Spoiler işareti, tavsiye metni, ön kopya kaynağı |
| `shelf`, `shelf_display_name`, `tags` | Yorumcunun kitabı koyduğu raf ve raf etiketleri |
| `text` | HTML'den arındırılmış, satır sonları korunmuş **düz metin** (gömülü görseller `[image: URL]` olarak) |
| `text_html` | Goodreads'ten gelen **ham HTML** |
| `text_length` | Düz metin uzunluğu |

### CSV

UTF-8 BOM + CRLF ile yazılır (Excel'de Türkçe karakterler bozulmaz). Sütunlar:

`review_id, legacy_review_id, review_url, user_id, user_name, user_url, user_is_author, user_text_reviews_count, rating, precise_rating, like_count, comment_count, created_at, updated_at, last_revision_at, shelf, tags, spoiler, recommend_for, text, text_html`

- `tags` noktalı virgülle ayrılır (`childrens;picture-books`).
- Çok satırlı yorumlar RFC 4180 uyumlu şekilde tırnaklanır.

---

## 5. Sağlamlık, WAF ve checkpoint

- **Keşif:** Önce kitap sayfası indirilir, `__NEXT_DATA__` ayrıştırılır. Sayfa HTTP 202 (AWS WAF challenge) döndürürse veya `__NEXT_DATA__` yoksa araç otomatik olarak GraphQL `getBookByLegacyId` sorgusuna düşer.
- **Yeniden deneme:** Ağ hataları, zaman aşımı, 429 ve 5xx yanıtlarında üstel geri çekilmeyle (`1s, 2s, 4s, 8s`) tekrar dener.
- **WAF engeli:** GraphQL isteği WAF tarafından engellenirse boşuna tekrar denemez; o ana kadar indirilen sayfalar checkpoint'tedir. Birkaç dakika bekleyip aynı komuta `--resume` eklemek yeterlidir. Normal tam tarama 100'lük sayfalarla ~13 istek ve 500ms aralıkla WAF tetiklemeden tamamlanır.
- **Checkpoint:** Her sayfadan sonra `<output>.checkpoint.json` atomik olarak yazılır (filtre imzası, sayfa sayısı, `nextAfter` token'ı, o ana kadarki yorumlar). Başarılı ve tam çalışmada otomatik silinir. `--resume` yalnızca aynı kitap + aynı sunucu filtresiyle çalışır; farklıysa net bir hata verir.
- **Tekilleştirme:** Yorumlar `raw_id` ile tekilleştirilir; aynı token tekrar gelirse veya yeni yorum gelmeyen sayfada sonsuz döngüye girilmez.
- **Kısmi indirme:** `--max-pages` / `--max-reviews` sonrası checkpoint korunur; `--resume` kaldığı yerden devam eder (son sayfa gerektiği kadar istenir, böylece token kaybı olmaz).

---

## 6. Tek dosyalık çalıştırılabilirler (`.exe`, macOS, Linux)

`@yao-pkg/pkg` geliştirme bağımlılığı olarak tanımlıdır; çalışma zamanı bağımlılığı **yoktur**. Derlenen dosya **kapalı kutu**dur: Node.js çalışma zamanı, tüm kaynak kod ve `fetch` (undici) dâhil gerekli her şey ikilinin içine gömülüdür. Hedef bilgisayarda Node.js, npm, `node_modules` veya proje dosyaları gerekmez; yalnızca ağ erişimi yeterlidir.

- **Windows `.exe`:** Yalnızca Windows'un kendi sistem DLL'lerini (`KERNEL32`, `WS2_32`, `CRYPT32`, `ADVAPI32`, `USER32`, `SHELL32`, `IPHLPAPI`, `dbghelp`, `ole32`, `USERENV`, `WINMM`) kullanır; `VCRUNTIME`/`.NET`/Node.js kurulumu istemez. Windows 10/11 x64'te çalışır.
- **macOS:** Apple Silicon için `goodreads-scraper-macos-arm64`, Intel için `goodreads-scraper-macos-x64` (geleneksel `/usr/lib` ve sistem framework'leri dışında bağımlılık yoktur).
- **Linux:** `goodreads-scraper-linux` (glibc tabanlı dağıtımlar, x64).

```bash
npm install
npm run build:win     # dist/goodreads-scraper.exe              (node22-win-x64)
npm run build:mac     # dist/goodreads-scraper-macos-arm64 + -x64 (Apple Silicon + Intel)
npm run build:linux   # dist/goodreads-scraper-linux            (node22-linux-x64)
npm run build:all     # üç platform
npm run smoke -- dist/goodreads-scraper.exe   # temiz ortam duman testi (Windows)
npm run smoke -- dist/goodreads-scraper-macos-arm64
SMOKE_ARCH=x86_64 npm run smoke -- dist/goodreads-scraper-macos-x64  # Apple Silicon'da Rosetta ile Intel testi
```

**Temiz makine testi (`npm run smoke`):** İkiliyi boş bir `HOME`, minimal `PATH` ve geçici bir çalışma klasörüyle çalıştırır; Node.js'e veya proje dosyalarına erişim yoktur. `--language nl --max-reviews 2` ile gerçek bir GraphQL isteği atar, çıktı dosyasını doğrular ve sürecin kendiliğinden kapandığını kontrol eder.

**Neden GitHub Actions?** Windows `.exe` Windows'ta, macOS ikilileri macOS'ta, Linux ikilisi Linux'ta derlenip **aynı platformda** duman testinden geçirilir. Her `main` push'unda çalışır ve derlenmiş dosyalar **Actions → çalıştırma → Artifacts** altından indirilebilir:

| Artefakt | Dosya |
| --- | --- |
| `goodreads-scraper-win-x64` | `goodreads-scraper.exe` |
| `goodreads-scraper-macos` | `goodreads-scraper-macos-arm64`, `goodreads-scraper-macos-x64` |
| `goodreads-scraper-linux-x64` | `goodreads-scraper-linux` |

`v1.0.0` gibi bir etiket (`git tag v1.0.0 && git push --tags`) atıldığında aynı dosyalar otomatik olarak GitHub Release'e eklenir.

**Kilitlenme / hemen kapanma:** İş bitince araç `process.exit` ile açıkça çıkar; `fetch` keep-alive bağlantıları veya `readline` zamanlayıcıları süreci arkada bekletmez. Argümansız (çift tıklama) modda işlem bitince özet ve dosya yolları ekranda kalır, **"Kapatmak için Enter'a basın..."** istemi çıkar; Enter'a basınca pencere kapanır. Hata olsa bile bu istem gösterilir.

> Not: `dist/` klasörü `.gitignore`'da olduğu için derlenmiş dosya depoda bulunmaz; ya [Releases](https://github.com/omerocakk53/goodreads-review-scraper/releases) sayfasındaki hazır dosyaları, ya Actions artefaktlarını ya da yukarıdaki komutları kullanın. Windows exe macOS üzerinde çapraz derlense de asıl/test edilmiş derleme CI'daki Windows çalıştırmasıdır. İlk çalıştırmada SmartScreen uyarısı çıkarsa "Daha fazla bilgi → Yine de çalıştır" seçilebilir (ikili imzasızdır).

---

## 7. Proje yapısı

```
.
├── bin/goodreads-scraper.js   # CLI giriş noktası
├── src/
│   ├── cli.js                 # argüman ayrıştırma, interaktif mod, akış, özet
│   ├── constants.js           # GraphQL uç noktaları, sorgular, sabitler
│   ├── goodreads.js           # __NEXT_DATA__ keşfi, GraphQL istemcisi, sayfalama, checkpoint callback
│   ├── filters.js             # reviewFilters çözümü, GraphQL filtreleri, indirme sonrası filtreler
│   ├── normalize.js           # Review düğümü → düz kayıt, HTML → metin
│   ├── output.js              # JSON/CSV/checkpoint yazımı, meta oluşturma
│   └── utils.js               # hata sınıfı, logger, tarih/sayı doğrulama
├── scripts/smoke-test.js      # derlenmiş ikili için temiz ortam duman testi
├── .github/workflows/build.yml # Windows/macOS/Linux derleme + test + Release
├── dist/                      # derlenmiş çalıştırılabilirler (git'e girmez)
├── output/                    # varsayılan çıktı klasörü (git'e girmez)
├── .gitignore
├── package.json
└── README.md
```

---

## 8. Sınırlamalar

- Yalnızca **herkese açık** yorumlar çekilir; silinmiş/gizlenmiş yorumlara erişilemez (1216 − 1210 = 6 fark buradan gelir).
- `--language` filtresi Goodreads'in dil tespitine dayanır. Bu kitapta sayfa istatistiğindeki dil dağılımı toplamı 1.200'dür (en 1173, nl 12, fi 4, bg 3, es 2, diğer 6 dil 1'er); yani 1.210 yorumun 10 tanesine dil etiketi atanmamıştır ve `--language` filtresi bu yorumları dışarıda bırakır. Ayrıca `--language en` filtresi 1.167 yorum döndürür (istatistiki 1.173'ten farklı olabilir; dil etiketi istatistiği gecikmeli/ayrı hesaplanıyor olabilir).
- Goodreads GraphQL şeması haber verilmeden değişebilir; uç nokta/API anahtarı `src/constants.js` içinden güncellenebilir, birincil kaynak `__NEXT_DATA__` içindeki `pageProps` değerleridir.
- Aşırı sıklıkta istek Goodreads'in AWS WAF engelini tetikleyebilir; varsayılan `--delay 500` ve `--page-size 100` bu yüzden seçilmiştir. Çok büyük kitaplarda `--delay` değerini artırmak ve `--resume` kullanmak önerilir.
- Bu araç yalnızca kişisel/araştırma amaçlı veri toplama içindir; Goodreads kullanım şartlarına ve ilgili mevzuata uygun kullanım kullanıcının sorumluluğundadır.
