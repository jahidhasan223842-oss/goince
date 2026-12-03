// Rich-text descriptions (fix/product-rich-text-editor).
//
// The Add/Edit Product form now edits the long Description and the
// Short Description with a WYSIWYG editor (Jodit, MIT, vendored in
// public/js/vendor), so those two fields store HTML. The product page
// renders the long description UNESCAPED (views/product.ejs), so every
// value that reaches the page must pass through this module:
//
//   sanitizeHtml()            — full allowlist for the long description
//   sanitizeShortDescription()— inline formatting only (b/i/u/s/a/br)
//   isHtml() / toEditorHtml() — old Markdown descriptions keep working:
//                               Markdown is converted to HTML when the
//                               editor opens it, and stays Markdown on
//                               the product page until it is re-saved.
//   renderDescriptionHtml()   — what the product page renders: stored
//                               HTML is sanitized, old Markdown still
//                               goes through marked exactly as before.
//   visibleText()             — visible characters only (tags excluded),
//                               used for the 300-character Short
//                               Description limit.
//
// No new dependency: the sanitizer is a small hand-rolled tag walker
// (a full HTML parser is unnecessary here — the input is editor output
// or admin-typed Markdown, and the allowlist is small). It is
// deliberately strict: unknown tags are unwrapped, dangerous tags
// (script/style/iframe/object/...) are dropped WITH their content,
// event-handler attributes (onclick etc.) are stripped, javascript:
// and data:text/html links are stripped, and inline styles keep only
// a short list of safe properties (colour, size, alignment).
//
// One deliberate exception: YouTube embeds. The editor's video button
// inserts a YouTube <iframe>; every other iframe is stripped, and a
// YouTube iframe is only kept when its src is exactly an https
// youtube.com / youtube-nocookie.com /embed/ URL.
'use strict';

const { marked } = require('marked');

// Short Description: 300 VISIBLE characters (HTML tags do not count).
const SHORT_DESC_MAX_VISIBLE = 300;

// Tags the long description may contain. Anything else is unwrapped
// (its text stays) except the DROP_CONTENT_TAGS below, which are
// removed together with everything inside them.
const ALLOWED_TAGS = new Set([
  'p', 'br', 'h1', 'h2', 'h3', 'h4',
  'blockquote', 'pre', 'code',
  'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'sub', 'sup',
  'ul', 'ol', 'li',
  'a', 'img',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'hr', 'span', 'div',
]);

// Tags removed WITH their content (a script's text must never leak
// onto the page, and neither must an embedded page or object).
const DROP_CONTENT_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'svg', 'form',
  'input', 'textarea', 'select', 'button', 'link', 'meta', 'title',
  'video', 'audio', 'source', 'track', 'noscript', 'template',
  'frame', 'frameset', 'base', 'applet',
]);

// Void (self-closing) elements — never expect a closing tag.
const VOID_TAGS = new Set(['br', 'hr', 'img', 'wbr']);

// Inline formatting only, for the Short Description. No headings,
// tables, images, lists or other block formatting: the short text is
// a card snippet and block markup would break the card layout.
const SHORT_ALLOWED_TAGS = new Set([
  'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'a', 'br', 'span',
]);

// Inline style properties the sanitizer keeps. Everything else
// (position, background images, animations, ...) is dropped.
const ALLOWED_STYLE_PROPS = new Set([
  'color', 'background-color', 'font-size', 'text-align',
  'line-height', 'width', 'height', 'float',
  'margin-left', 'margin-right', 'margin-top', 'margin-bottom',
]);
const SHORT_ALLOWED_STYLE_PROPS = new Set(['color', 'background-color']);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&#(\d+);/g, (m, n) => {
      const c = parseInt(n, 10);
      return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => {
      const c = parseInt(n, 16);
      return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : '';
    });
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeText(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// A URL is safe when it is relative, or http(s)/mailto. Anything that
// can run code (javascript:, data:text/html, vbscript:) is not.
function isSafeUrl(url) {
  const u = String(url || '').trim().replace(/[\u0000-\u0020]+/g, '');
  if (!u) return false;
  if (/^(javascript|vbscript|data\s*:)/i.test(u)) {
    // data: images are fine as an <img> src, never as a link target.
    return false;
  }
  return /^(https?:|mailto:|\/|#|[a-z0-9._~%+-]+\/|[a-z0-9._~%+-]+$)/i.test(u) || !/^[a-z][a-z0-9+.-]*:/i.test(u);
}

function isSafeImageSrc(src) {
  const s = String(src || '').trim();
  if (!s) return false;
  if (/^data:image\/(png|jpeg|gif|webp);/i.test(s)) return true;
  return isSafeUrl(s);
}

// YouTube embeds only: https://www.youtube.com/embed/<id> or the
// privacy-enhanced youtube-nocookie.com equivalent. Anything else
// that claims to be an iframe is stripped.
function youTubeEmbedSrc(src) {
  const m = String(src || '').trim().match(/^https:\/\/(?:www\.youtube\.com|www\.youtube-nocookie\.com)\/embed\/[A-Za-z0-9_-]+(?:\?[A-Za-z0-9_=&%+-]*)?$/);
  return m ? m[0] : null;
}

// Keep only allowlisted CSS declarations, and only with plain values
// (no url(), no expression(), no javascript:, no angle brackets).
function scrubStyle(style, allowedProps) {
  const out = [];
  for (const decl of String(style || '').split(';')) {
    const idx = decl.indexOf(':');
    if (idx < 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const value = decl.slice(idx + 1).trim();
    if (!allowedProps.has(prop) || !value) continue;
    if (/url\s*\(|expression\s*\(|javascript\s*:|[<>]/.test(value)) continue;
    if (!/^[a-z0-9#%.,()\-_ ]+$/i.test(value)) continue;
    out.push(prop + ': ' + value);
  }
  return out.join('; ');
}

// Parse the attributes of one tag into [name, value] pairs. Handles
// double-quoted, single-quoted, unquoted and valueless attributes.
function parseAttrs(attrText) {
  const attrs = [];
  const re = /([a-zA-Z_:][a-zA-Z0-9:._-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrText || '')) !== null) {
    attrs.push([m[1].toLowerCase(), m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''))]);
  }
  return attrs;
}

// ---------------------------------------------------------------------------
// Sanitizer core: walk the tags, rebuild only what is allowed.
// ---------------------------------------------------------------------------

function sanitizeWith(allowedTags, allowedStyleProps, html) {
  const input = String(html || '');
  let out = '';
  let i = 0;
  let dropDepth = 0; // > 0 while inside a DROP_CONTENT_TAGS element
  let dropTag = null;

  while (i < input.length) {
    const lt = input.indexOf('<', i);
    if (lt < 0) {
      if (dropDepth === 0) out += escapeText(input.slice(i));
      break;
    }
    if (dropDepth === 0 && lt > i) out += escapeText(input.slice(i, lt));

    // HTML comment: drop it entirely.
    if (input.startsWith('<!--', lt)) {
      const end = input.indexOf('-->', lt + 4);
      i = end < 0 ? input.length : end + 3;
      continue;
    }
    // <!DOCTYPE ...> / <? ... ?> : drop.
    if (input.startsWith('<!', lt) || input.startsWith('<?', lt)) {
      const end = input.indexOf('>', lt + 2);
      i = end < 0 ? input.length : end + 1;
      continue;
    }

    const gt = input.indexOf('>', lt + 1);
    if (gt < 0) {
      if (dropDepth === 0) out += escapeText(input.slice(lt));
      break;
    }
    const raw = input.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!raw) continue;

    const isClosing = raw.startsWith('/');
    const nameMatch = raw.replace(/^\//, '').match(/^[a-zA-Z][a-zA-Z0-9]*/);
    if (!nameMatch) continue;
    const tag = nameMatch[0].toLowerCase();
    const attrText = raw.replace(/^\/?[a-zA-Z][a-zA-Z0-9]*/, '').replace(/\/$/, '').trim();

    // Inside a dropped element: only its closing tag matters.
    if (dropDepth > 0) {
      if (isClosing && tag === dropTag) dropDepth = 0;
      else if (!isClosing && tag === dropTag) dropDepth += 1;
      continue;
    }

    if (DROP_CONTENT_TAGS.has(tag)) {
      // A YouTube iframe is the one exception (long description only):
      // keep it when the src is a real YouTube embed URL.
      if (!isClosing && tag === 'iframe' && allowedTags.has('iframe')) {
        const attrs = parseAttrs(attrText);
        const srcAttr = attrs.find(([n]) => n === 'src');
        const safeSrc = srcAttr && youTubeEmbedSrc(srcAttr[1]);
        if (safeSrc) {
          let kept = '<iframe src="' + escapeAttr(safeSrc) + '"';
          for (const [n, v] of attrs) {
            if (n === 'width' || n === 'height' || n === 'title') kept += ' ' + n + '="' + escapeAttr(v) + '"';
            if (n === 'allowfullscreen') kept += ' allowfullscreen';
            if (n === 'allow' && /^[a-z0-9; ,-]+$/i.test(v)) kept += ' allow="' + escapeAttr(v) + '"';
          }
          kept += '></iframe>';
          out += kept;
          continue;
        }
      }
      if (!isClosing && !VOID_TAGS.has(tag)) { dropDepth = 1; dropTag = tag; }
      continue;
    }

    if (!allowedTags.has(tag)) continue; // unknown tag: unwrap, keep text

    if (isClosing) {
      if (!VOID_TAGS.has(tag)) out += '</' + tag + '>';
      continue;
    }

    // Opening tag: rebuild with allowlisted attributes only.
    let kept = '<' + tag;
    for (const [name, value] of parseAttrs(attrText)) {
      if (name.startsWith('on')) continue; // onclick, onerror, ...
      if (name === 'style') {
        const clean = scrubStyle(value, allowedStyleProps);
        if (clean) kept += ' style="' + escapeAttr(clean) + '"';
        continue;
      }
      if (tag === 'a' && name === 'href') {
        if (isSafeUrl(value)) kept += ' href="' + escapeAttr(value.trim()) + '"';
        continue;
      }
      if (tag === 'a' && (name === 'target' || name === 'rel' || name === 'title')) {
        kept += ' ' + name + '="' + escapeAttr(value) + '"';
        continue;
      }
      if (tag === 'img' && name === 'src') {
        if (isSafeImageSrc(value)) kept += ' src="' + escapeAttr(value.trim()) + '"';
        continue;
      }
      if (tag === 'img' && (name === 'alt' || name === 'title' || name === 'width' || name === 'height')) {
        kept += ' ' + name + '="' + escapeAttr(value) + '"';
        continue;
      }
      if ((tag === 'td' || tag === 'th') && (name === 'colspan' || name === 'rowspan')) {
        if (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 20) kept += ' ' + name + '="' + value + '"';
        continue;
      }
    }
    // Links that open in a new tab always get noopener.
    if (tag === 'a' && /target="_blank"/.test(kept) && !/rel="/.test(kept)) {
      kept += ' rel="noopener"';
    }
    kept += '>';
    out += kept;
  }
  return out;
}

// Full allowlist for the long description. 'iframe' is listed so the
// YouTube exception in sanitizeWith can apply; every other iframe is
// dropped with its content.
function sanitizeHtml(html) {
  const tags = new Set(ALLOWED_TAGS);
  tags.add('iframe');
  return sanitizeWith(tags, ALLOWED_STYLE_PROPS, html);
}

// Inline formatting only, for the Short Description.
function sanitizeShortDescription(html) {
  return sanitizeWith(SHORT_ALLOWED_TAGS, SHORT_ALLOWED_STYLE_PROPS, html);
}

// ---------------------------------------------------------------------------
// Markdown compatibility + plain-text helpers
// ---------------------------------------------------------------------------

// True when a line starts with a Markdown block marker (heading,
// list item, quote, code fence). Editor HTML never has one: Jodit
// puts a tag at the start of every line, so a literal "## " or "- "
// at a line start can only come from a hand-typed Markdown
// description — including the mixed ones that start with a <p> and
// then carry Markdown headings (the live BINBOND description does
// exactly that). Those must keep going through marked.
function looksLikeMarkdown(value) {
  return String(value || '')
    .split('\n')
    .some((line) => /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```)/.test(line.trimStart()));
}

// True when the stored value already contains real HTML markup (an
// editor save) and is NOT Markdown. Plain text that merely mentions
// "<3" is not HTML, and a Markdown description that happens to
// contain a tag is still Markdown.
function isHtml(value) {
  if (looksLikeMarkdown(value)) return false;
  return /<(p|h[1-4]|ul|ol|li|strong|b|em|i|u|s|strike|sub|sup|a|br|table|thead|tbody|tr|th|td|div|span|blockquote|pre|code|hr|img)(\s[^>]*)?\/?>/i.test(String(value || ''));
}

// What the editor opens: stored HTML as-is; an old Markdown
// description converted to HTML so the editor shows its headings,
// bold text and lists instead of raw # and * characters. Nothing is
// lost — after the next save the value is stored as HTML.
function toEditorHtml(value) {
  if (!value) return '';
  if (isHtml(value)) return sanitizeHtml(String(value));
  return marked.parse(String(value));
}

// What the product page renders: stored HTML (sanitized), or old
// Markdown through marked exactly as before this change.
function renderDescriptionHtml(value) {
  if (!value) return '';
  if (isHtml(value)) return sanitizeHtml(String(value));
  return marked.parse(String(value));
}

// Visible text only: every tag removed, entities decoded, whitespace
// collapsed. Used for the Short Description character limit and for
// every place that must show plain text (meta description, compare
// table, product feed, video title).
function visibleText(html) {
  return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html) {
  return visibleText(html);
}

function shortDescriptionVisibleLength(value) {
  return visibleText(value).length;
}

// Sanitize a Short Description and report its visible length, so the
// 300-character limit can be enforced on the server as well as in the
// editor UI (HTML tags never count towards the limit).
function checkShortDescription(value) {
  const sanitized = sanitizeShortDescription(value || '');
  const visibleLength = visibleText(sanitized).length;
  return {
    value: sanitized,
    visibleLength,
    over: visibleLength > SHORT_DESC_MAX_VISIBLE,
  };
}

module.exports = {
  SHORT_DESC_MAX_VISIBLE,
  sanitizeHtml,
  sanitizeShortDescription,
  isHtml,
  toEditorHtml,
  renderDescriptionHtml,
  visibleText,
  stripTags,
  shortDescriptionVisibleLength,
  checkShortDescription,
};
