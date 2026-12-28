'use strict';

const VERSION = '1.0.0';

// Goodreads web uygulamasının kullandığı genel (herkese açık) GraphQL uç noktaları.
// Kaynak: goodreads.com/_next/static/chunks/_app-*.js içindeki yapılandırma.
const GRAPHQL_ENDPOINTS = {
  Production: 'https://kxbwmqov6jgg3daaamb744ycu4.appsync-api.us-east-1.amazonaws.com/graphql',
  Preprod: 'https://gychkpo36vhkzfbi6dge4i2isq.appsync-api.us-east-1.amazonaws.com/graphql',
  Beta: 'https://xyzz4knmqzbzfchtjwfdsqnls4.appsync-api.us-east-1.amazonaws.com/graphql',
  Development: 'https://xyzz4knmqzbzfchtjwfdsqnls4.appsync-api.us-east-1.amazonaws.com/graphql',
};

// Sayfa __NEXT_DATA__ içinde apiKey bulunamazsa kullanılan yedek anahtar.
const FALLBACK_API_KEY = 'da2-qadjawzt4vafhfci5we3sf65pe';

const DEFAULT_GRAPHQL_ENDPOINT = GRAPHQL_ENDPOINTS.Production;

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Goodreads'in yorum listesi sayfasının kullandığı sorgunun aynısı.
// Not: viewerHasLiked alanı oturum açmamış isteklerde "Unauthorized" döndürdüğü için çıkarıldı.
const REVIEWS_QUERY = `query getReviews($filters: BookReviewsFilterInput!, $pagination: PaginationInput) {
  getReviews(filters: $filters, pagination: $pagination) {
    totalCount
    edges {
      node {
        __typename
        id
        recommendFor
        updatedAt
        createdAt
        spoilerStatus
        lastRevisionAt
        text
        rating
        preciseRating
        preReleaseBookSource
        likeCount
        commentCount
        creator {
          __typename
          id
          legacyId
          imageUrlSquare
          isAuthor
          textReviewsCount
          name
          webUrl
        }
        shelving {
          shelf {
            name
            displayName
            webUrl
          }
          taggings {
            tag {
              name
              webUrl
            }
          }
          webUrl
        }
      }
    }
    pageInfo {
      prevPageToken
      nextPageToken
    }
  }
}`;

// Kitap sayfası HTML'i (WAF nedeniyle) alınamadığında doğrudan GraphQL'den kitap/work bilgisi çekmek için.
const BOOK_INFO_QUERY = `query getBookByLegacyId($legacyId: Int!) {
  getBookByLegacyId(legacyId: $legacyId) {
    id
    legacyId
    title
    titleComplete
    imageUrl
    webUrl
    primaryContributorEdge {
      node {
        name
      }
    }
    work {
      id
      stats {
        averageRating
        ratingsCount
        textReviewsCount
        ratingsCountDist
        textReviewsLanguageCounts {
          count
          isoLanguageCode
        }
      }
    }
  }
}`;

const SORT_MAP = {
  popular: 'DEFAULT',
  newest: 'NEWEST',
  oldest: 'OLDEST',
};

module.exports = {
  VERSION,
  GRAPHQL_ENDPOINTS,
  DEFAULT_GRAPHQL_ENDPOINT,
  FALLBACK_API_KEY,
  USER_AGENT,
  REVIEWS_QUERY,
  BOOK_INFO_QUERY,
  SORT_MAP,
};
