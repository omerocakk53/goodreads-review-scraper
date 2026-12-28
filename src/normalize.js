'use strict';

const { isoTimestamp } = require('./utils');

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
  middot: '·',
  bull: '•',
};

function decodeEntities(input) {
  if (!input) return '';
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, entity) => {
    if (entity[0] === '#') {
      const isHex = entity[1] === 'x' || entity[1] === 'X';
      const code = parseInt(isHex ? entity.slice(2) : entity.slice(1), isHex ? 16 : 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, lower) ? NAMED_ENTITIES[lower] : match;
  });
}

// Yorumun HTML gövdesini okunabilir düz metne çevirir.
function htmlToText(html) {
  if (!html) return '';
  let text = String(html);
  // Satır/sayfa sonu oluşturan etiketler
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, '\n');
  text = text.replace(/<li[^>]*>/gi, '- ');
  // Goodreads yorumlarına gömülü görseller
  text = text.replace(/<img[^>]*>/gi, (tag) => {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag);
    return src ? `\n[image: ${src[1]}]\n` : '';
  });
  // Kalan tüm etiketler
  text = text.replace(/<[^>]+>/g, '');
  text = decodeEntities(text);
  text = text.replace(/\r\n?/g, '\n');
  text = text.replace(/[ \t]+\n/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function shortReviewId(rawId) {
  if (!rawId) return null;
  // "kca://review:goodreads/amzn1.gr.review:goodreads.v1.5-GI-..." -> "5-GI-..."
  const m = /\.v\d+\.(.+)$/.exec(rawId);
  return m ? m[1] : rawId;
}

// GraphQL "Review" düğümünü düz, dışa aktarımı kolay bir nesneye dönüştürür.
function normalizeReview(node) {
  const creator = node.creator || {};
  const shelving = node.shelving || {};
  const shelf = shelving.shelf || {};
  const reviewUrl = shelving.webUrl || null;
  const legacyMatch = reviewUrl ? /\/review\/show\/(\d+)/.exec(reviewUrl) : null;
  const textHtml = node.text || '';
  const text = htmlToText(textHtml);
  const createdAt = isoTimestamp(node.createdAt);

  return {
    raw_id: node.id || null,
    review_id: shortReviewId(node.id),
    legacy_review_id: legacyMatch ? Number(legacyMatch[1]) : null,
    review_url: reviewUrl,
    user_id: creator.legacyId ?? null,
    user_name: creator.name ?? null,
    user_url: creator.webUrl ?? null,
    user_image: creator.imageUrlSquare ?? null,
    user_is_author: creator.isAuthor ?? null,
    user_text_reviews_count: creator.textReviewsCount ?? null,
    rating: Number.isFinite(Number(node.rating)) ? Number(node.rating) : null,
    precise_rating: Number.isFinite(Number(node.preciseRating)) ? Number(node.preciseRating) : null,
    created_at: createdAt,
    created_at_ms: node.createdAt ? Number(node.createdAt) : null,
    updated_at: isoTimestamp(node.updatedAt),
    last_revision_at: isoTimestamp(node.lastRevisionAt),
    like_count: node.likeCount ?? 0,
    comment_count: node.commentCount ?? 0,
    spoiler: Boolean(node.spoilerStatus),
    recommend_for: node.recommendFor ?? null,
    pre_release_book_source: node.preReleaseBookSource ?? null,
    shelf: shelf.name ?? null,
    shelf_display_name: shelf.displayName ?? null,
    tags: Array.isArray(shelving.taggings)
      ? shelving.taggings.map((t) => t && t.tag && t.tag.name).filter(Boolean)
      : [],
    text,
    text_html: textHtml,
    text_length: text.length,
  };
}

module.exports = { decodeEntities, htmlToText, normalizeReview, shortReviewId };
