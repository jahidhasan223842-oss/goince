// Automatic replies for live chat (feat/chat-auto-reply).
//
// A small knowledge engine — NO external AI service, no API key, no
// new dependency. It answers customer questions from LIVE website
// data only:
//
//   - products / delivery / payment / contact / return policy come
//     from the shop over HTTPS (POST /api/chat/knowledge on the
//     shop, shared-secret guarded, lib/chat-shop-api.js in the shop
//     root). This service NEVER queries the shop DB (delta -> shop
//     MySQL is firewall-blocked).
//   - operating hours, greeting and the owner FAQ come from this
//     service's own config (console Settings).
//
// Honesty rule: a price, stock count, charge or phone number is
// only ever stated when it came from that live data. When the shop
// cannot be reached, or the question is not understood, the engine
// reports "not answered" and the caller sends the owner's fallback
// message with a Human Support button instead of inventing an
// answer.
//
// Intents work in English, Bangla script and common Banglish
// (Romanized Bangla) keywords. Owner rule (2026-12-15): EVERY
// automatic reply is in Bangla script, whatever language the
// customer typed in. Product names, prices and links stay exactly
// as they are; owner-written FAQ answers stay as entered.
//
// This module is pure (no DB, no fetch): server.js owns the shop
// fetch + caching, the message inserts and the escalation state,
// so every intent here is unit-testable with a stubbed knowledge
// object.
'use strict';

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
function toEnDigits(text) {
  return String(text || '').replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}
function hasBangla(text) {
  return /[\u0980-\u09FF]/.test(String(text || ''));
}
function normalize(text) {
  // \p{M} keeps Bangla combining marks (ি া ় ্) — without it
  // ঘড়িটার tokenizes mangled and synonyms/stopwords never match.
  return toEnDigits(String(text || '').toLowerCase())
    .replace(/[^\p{L}\p{M}\p{N}\s+#]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function tokensOf(text) {
  return normalize(text).split(' ').filter(Boolean);
}

// Words that carry no product meaning in a question (English +
// Bangla + Banglish + the intent words themselves), so "BINBOND
// watch er dam koto?" matches on {binbond, watch}.
const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'what', 'whats', 'how', 'much',
  'many', 'do', 'does', 'did', 'you', 'your', 'yours', 'i', 'me', 'my',
  'we', 'our', 'please', 'pls', 'plz', 'can', 'could', 'will', 'would',
  'want', 'need', 'looking', 'for', 'of', 'to', 'in', 'on', 'at', 'and',
  'or', 'with', 'this', 'that', 'it', 'its', 'there', 'any', 'have',
  'has', 'get', 'give', 'tell', 'show', 'know', 'about', 'hi', 'hello',
  'hey', 'thanks', 'thank', 'ok', 'okay', 'yes', 'no', 'not', 'from',
  'price', 'cost', 'rate', 'tk', 'taka', 'bdt', 'delivery', 'charge',
  'shipping', 'stock', 'available', 'availability', 'order', 'buy',
  'product', 'products', 'item', 'items', 'sell', 'selling', 'list',
  'dam', 'daam', 'koto', 'koto', 'ache', 'ase', 'hobe', 'ki', 'er',
  'ta', 'ti', 'gulo', 'gula', 'eta', 'eita', 'oita', 'amake', 'bolen',
  'bolun', 'janaben', 'janate', 'chai', 'lagbe', 'pawa', 'jabe', 'jay',
  'কি', 'কী', 'এর', 'টা', 'টি', 'গুলো', 'এটা', 'ওটা', 'আমাকে', 'বলুন',
  'জানাবেন', 'চাই', 'লাগবে', 'পাওয়া', 'যাবে', 'যায়', 'হবে', 'আছে',
  'দাম', 'কত', 'টাকা', 'ডেলিভারি', 'চার্জ', 'স্টক', 'পণ্য', 'অর্ডার',
  'কিনতে', 'কিনব', 'দিন', 'দেন', 'করুন', 'করে', 'থেকে', 'জন্য', 'আর',
  'বা', 'না', 'নেই', 'হয়', 'কেমন', 'কখন', 'কোথায়', 'কোথায়',
]);

function contentTokens(text) {
  return tokensOf(text).filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

// Synonyms (feat/chat-advanced): customers ask in Bangla script,
// Banglish and English for the same thing ("ghori" / "ঘড়ি" /
// "watch"). Each group expands to the English product-name words,
// so matching works whichever language the question used. This is
// vocabulary only — prices/stock still come from live shop data.
const SYNONYMS = {
  ghori: ['watch'], 'ঘড়ি': ['watch'], 'ঘড়ি': ['watch'], wristwatch: ['watch'],
  juta: ['shoe', 'shoes', 'sneaker', 'sneakers'], 'জুতা': ['shoe', 'shoes', 'sneaker'],
  'জুতো': ['shoe', 'shoes'], sandal: ['sandal', 'shoe'], 'স্যান্ডেল': ['sandal'],
  bag: ['bag', 'backpack'], 'ব্যাগ': ['bag', 'backpack'], backpack: ['backpack', 'bag'],
  chosma: ['sunglasses', 'glasses'], 'চশমা': ['sunglasses', 'glasses'],
  sunglass: ['sunglasses'], sunglasses: ['sunglasses', 'glasses'],
  perfume: ['perfume', 'attar', 'fragrance'], 'পারফিউম': ['perfume', 'attar'],
  attar: ['attar', 'perfume'], 'আতর': ['attar', 'perfume'],
  selai: ['sewing'], 'সেলাই': ['sewing'], machine: ['machine'],
  'মেশিন': ['machine'], chopper: ['chopper', 'cutter'], 'চপার': ['chopper'],
  blender: ['blender', 'mixer'], mixer: ['mixer', 'blender'], 'ব্লেন্ডার': ['blender'],
  fan: ['fan'], 'ফ্যান': ['fan'], light: ['light', 'lamp'], 'লাইট': ['light', 'lamp'],
  lamp: ['lamp', 'light'], torch: ['torch', 'light'], 'টর্চ': ['torch'],
  earphone: ['earphone', 'earbuds', 'headphone'], earbuds: ['earbuds', 'earphone'],
  headphone: ['headphone', 'earphone'], 'ইয়ারফোন': ['earphone', 'earbuds'],
  speaker: ['speaker'], 'স্পিকার': ['speaker'],
  wallet: ['wallet', 'purse'], 'ওয়ালেট': ['wallet'], purse: ['purse', 'wallet'],
  belt: ['belt'], 'বেল্ট': ['belt'], cap: ['cap', 'hat'], 'টুপি': ['cap', 'hat'],
  shirt: ['shirt', 'tshirt'], 'শার্ট': ['shirt'], tshirt: ['tshirt', 'shirt'],
  pant: ['pant', 'pants', 'trouser'], 'প্যান্ট': ['pant', 'pants'],
  dress: ['dress'], 'ড্রেস': ['dress'], saree: ['saree', 'sari'], 'শাড়ি': ['saree'],
  panjabi: ['panjabi'], 'পাঞ্জাবি': ['panjabi'],
  trimmer: ['trimmer', 'shaver'], shaver: ['shaver', 'trimmer'],
  'ট্রিমার': ['trimmer'], razor: ['razor', 'shaver'],
  cream: ['cream'], 'ক্রিম': ['cream'], soap: ['soap'], 'সাবান': ['soap'],
  shampoo: ['shampoo'], 'শ্যাম্পু': ['shampoo'],
  toy: ['toy'], 'খেলনা': ['toy'], book: ['book'], 'বই': ['book'],
  kettle: ['kettle'], 'কেটলি': ['kettle'], cooker: ['cooker'], 'কুকার': ['cooker'],
  iron: ['iron'], 'ইস্ত্রি': ['iron'], heater: ['heater'], 'হিটার': ['heater'],
  charger: ['charger', 'cable'], 'চার্জার': ['charger'], cable: ['cable', 'charger'],
  mobile: ['mobile', 'phone'], phone: ['phone', 'mobile'], 'মোবাইল': ['mobile', 'phone'],
  laptop: ['laptop'], computer: ['computer', 'laptop'],
  camera: ['camera'], 'ক্যামেরা': ['camera'],
  jewellery: ['jewellery', 'jewelry', 'necklace'], jewelry: ['jewelry', 'jewellery'],
  necklace: ['necklace'], 'গহনা': ['jewellery', 'necklace'],
  lipstick: ['lipstick'], 'লিপস্টিক': ['lipstick'],
  makeup: ['makeup', 'lipstick', 'cream'], 'মেকআপ': ['makeup'],
  kitchen: ['kitchen'], 'রান্নাঘর': ['kitchen'],
  gift: ['gift'], 'উপহার': ['gift'],
};
function expandSynonyms(tokens) {
  const out = [];
  for (const t of tokens || []) {
    if (!out.includes(t)) out.push(t);
    for (const s of SYNONYMS[t] || []) if (!out.includes(s)) out.push(s);
    // Bangla suffixes (ঘড়িটার, জুতাটা): stem-prefix synonym match.
    if (/[\u0980-\u09FF]/.test(t)) {
      for (const key of Object.keys(SYNONYMS)) {
        if (key.length >= 3 && t.length > key.length && t.startsWith(key)) {
          for (const syn of SYNONYMS[key]) if (!out.includes(syn)) out.push(syn);
        }
      }
    }
  }
  return out;
}

// Small edit-distance for fuzzy product matching ("binbond" vs
// "binbond", "wacth" vs "watch"). Bounded: only short tokens.
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}
function tokenMatches(queryToken, nameToken) {
  if (queryToken === nameToken) return 3;
  if (queryToken.length >= 3 && nameToken.startsWith(queryToken)) return 2;
  if (nameToken.length >= 3 && queryToken.startsWith(nameToken)) return 2;
  if (queryToken.length >= 5 && editDistance(queryToken, nameToken) <= 1) return 2;
  if (queryToken.length >= 8 && editDistance(queryToken, nameToken) <= 2) return 1;
  return 0;
}

// Score every product against the question's content tokens.
// Name tokens weigh most, brand/tags less. A match needs real
// overlap: at least one strong token hit, and (for multi-token
// names) a fair share of the name covered — so "watch" alone can
// find watches, but one common word cannot claim a long name.
function matchProducts(text, products) {
  const query = expandSynonyms(contentTokens(text));
  if (!query.length || !Array.isArray(products) || !products.length) return [];
  const scored = [];
  for (const p of products) {
    const nameTokens = contentTokens(p.name || '');
    if (!nameTokens.length) continue;
    const extraTokens = contentTokens([p.brand || '', p.tags || '', p.category || ''].join(' '));
    // Score per NAME token (best query word for it), so synonym
    // expansion ("juta" -> shoe/shoes/sneaker) can never count the
    // same name word three times. Brand/tags/category hits count
    // too, once per query word, so "ghori" finds the Watches
    // category even when a product name does not say "watch".
    let score = 0;
    let strongHits = 0;
    const matchedQuery = new Set();
    for (const nt of nameTokens) {
      let best = 0; let bestQt = null;
      for (const qt of query) {
        const s = tokenMatches(qt, nt);
        if (s > best) { best = s; bestQt = qt; }
      }
      if (best >= 2) { strongHits += 1; matchedQuery.add(bestQt); }
      score += best;
    }
    for (const qt of query) {
      if (matchedQuery.has(qt)) continue;
      for (const et of extraTokens) {
        if (tokenMatches(qt, et) >= 2) { score += 2; strongHits += 1; break; }
      }
    }
    if (!strongHits) continue;
    // Coverage guard for long names: one hit on a 6-word name is
    // weak unless the query itself was that single word.
    if (nameTokens.length >= 5 && strongHits === 1 && query.length > 1) continue;
    scored.push({ product: p, score, strongHits });
  }
  scored.sort((a, b) => (b.score - a.score) || (b.strongHits - a.strongHits));
  return scored;
}

// ---------- knowledge cleaning (never trust the wire shape) ----------
function cleanMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function cleanText(value, max) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max || 200);
}
function cleanProduct(raw) {
  const p = raw || {};
  const id = Number(p.id);
  const name = cleanText(p.name, 255);
  const price = cleanMoney(p.price);
  if (!Number.isFinite(id) || id <= 0 || !name || price === null) return null;
  const path = cleanText(p.url || p.path, 255);
  return {
    id,
    name,
    price,
    compareAtPrice: cleanMoney(p.compareAtPrice),
    stock: Number.isFinite(Number(p.stock)) ? Number(p.stock) : null,
    freeDelivery: !!(p.freeDelivery || p.free_shipping),
    deliveryTime: cleanText(p.deliveryTime, 100) || null,
    brand: cleanText(p.brand, 100) || null,
    tags: cleanText(p.tags, 500) || null,
    category: cleanText(p.category, 100) || null,
    codAllowed: p.codAllowed === false ? false : true,
    // Card image: only a shop uploads path, never an external URL.
    image: /^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*\.(webp|jpg|jpeg|png|gif)$/i
      .test(cleanText(p.image, 255)) ? cleanText(p.image, 255) : null,
    // Only a shop product path is ever linked; anything else is
    // rebuilt from the id, so a bad payload cannot send customers
    // to an external site.
    path: /^\/product\/[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(path) ? path : '/product/' + id,
  };
}
function cleanKnowledge(raw) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true) return null;
  const products = (Array.isArray(raw.products) ? raw.products : [])
    .map(cleanProduct).filter(Boolean).slice(0, 500);
  const d = raw.delivery || {};
  const pay = raw.payment || {};
  const contact = raw.contact || {};
  const ret = raw.returnPolicy || {};
  return {
    shopName: cleanText(raw.shopName, 80) || null,
    products,
    delivery: {
      inside: cleanMoney(d.inside),
      outside: cleanMoney(d.outside),
      daysText: cleanText(d.daysText, 200) || null,
      insideDays: cleanText(d.insideDays, 60) || null,
      outsideDays: cleanText(d.outsideDays, 60) || null,
      insideMin: Number.isFinite(Number(d.insideMin)) ? Number(d.insideMin) : null,
      insideMax: Number.isFinite(Number(d.insideMax)) ? Number(d.insideMax) : null,
      outsideMin: Number.isFinite(Number(d.outsideMin)) ? Number(d.outsideMin) : null,
      outsideMax: Number.isFinite(Number(d.outsideMax)) ? Number(d.outsideMax) : null,
    },
    payment: {
      cod: pay.cod === true ? true : pay.cod === false ? false : null,
      methods: (Array.isArray(pay.methods) ? pay.methods : []).slice(0, 12)
        .map((m) => ({
          name: cleanText(m && m.name, 60),
          number: cleanText(m && m.number, 32) || null,
          type: cleanText(m && m.type, 40) || null,
        })).filter((m) => m.name),
    },
    contact: {
      phone: cleanText(contact.phone, 32) || null,
      email: cleanText(contact.email, 120) || null,
      address: cleanText(contact.address, 300) || null,
      hoursText: cleanText(contact.hoursText, 200) || null,
    },
    returnPolicy: {
      hours: Number.isFinite(Number(ret.hours)) && Number(ret.hours) > 0
        ? Number(ret.hours) : 24,
      text: cleanText(ret.text, 400) || null,
    },
  };
}

// ---------- formatting ----------
function money(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  const whole = Number.isInteger(v) ? String(v) : v.toFixed(2);
  const [intPart, frac] = whole.split('.');
  const grouped = Number(intPart).toLocaleString('en-IN');
  return '৳' + grouped + (frac ? '.' + frac : '');
}
function productLink(p, shopBaseUrl) {
  const base = String(shopBaseUrl || '').replace(/\/+$/, '');
  return /^https?:\/\/[^/\s]+$/i.test(base) ? base + p.path : p.path;
}
function stockText(p, bn) {
  if (p.stock === null || p.stock === undefined) return '';
  if (p.stock <= 0) return bn ? 'এখন স্টকে নেই।' : 'Out of stock right now.';
  if (p.stock <= 5) {
    return bn ? `স্টকে আছে — মাত্র ${p.stock}টি বাকি।`
      : `In stock — only ${p.stock} left.`;
  }
  return bn ? 'স্টকে আছে।' : 'In stock.';
}
function productLine(p, shopBaseUrl, bn) {
  const was = p.compareAtPrice && p.compareAtPrice > p.price
    ? (bn ? ` (আগের দাম ${money(p.compareAtPrice)})` : ` (was ${money(p.compareAtPrice)})`)
    : '';
  const free = p.freeDelivery
    ? (bn ? ' ফ্রি ডেলিভারি।' : ' Free delivery.')
    : '';
  const stock = stockText(p, bn);
  return `${p.name} — ${money(p.price)}${was}.${stock ? ' ' + stock : ''}${free} `
    + (bn ? 'দেখুন: ' : 'View: ') + productLink(p, shopBaseUrl);
}

// Operating-hours summary from the chat config (console Settings >
// Hours). Today first, then the general pattern when it differs.
function hoursSummary(cfg, bn, now) {
  const hours = (cfg && cfg.hours) || {};
  const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const labelsEn = { sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday' };
  const labelsBn = { sun: 'রবিবার', mon: 'সোমবার', tue: 'মঙ্গলবার', wed: 'বুধবার', thu: 'বৃহস্পতিবার', fri: 'শুক্রবার', sat: 'শনিবার' };
  const fmt = (t) => {
    const [h, m] = String(t || '').split(':').map(Number);
    if (!Number.isFinite(h)) return String(t || '');
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const clock = h12 + ':' + String(m || 0).padStart(2, '0');
    if (!bn) return clock + ' ' + (h >= 12 ? 'PM' : 'AM');
    const part = h < 12 ? 'সকাল' : h < 16 ? 'দুপুর' : h < 19 ? 'বিকাল' : 'রাত';
    return part + ' ' + clock;
  };
  const rowText = (row) => (!row || row.closed
    ? (bn ? 'বন্ধ' : 'closed')
    : fmt(row.open) + '–' + fmt(row.close));
  let todayKey = null;
  try {
    todayKey = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka', weekday: 'short',
    }).format(now || new Date()).toLowerCase().slice(0, 3);
  } catch (e) { todayKey = null; }
  const allSame = days.every((d) => rowText(hours[d]) === rowText(hours[days[0]]));
  if (allSame) {
    if (!hours[days[0]] || hours[days[0]].closed) return null;
    return bn
      ? `আমরা প্রতিদিন ${rowText(hours[days[0]])} পর্যন্ত খোলা থাকি (বাংলাদেশ সময়)।`
      : `We are open every day, ${rowText(hours[days[0]])} (Bangladesh time).`;
  }
  const parts = days.map((d) => `${bn ? labelsBn[d] : labelsEn[d]}: ${rowText(hours[d])}`);
  const today = todayKey && hours[todayKey]
    ? (bn
      ? `আজ ${rowText(hours[todayKey]) === 'বন্ধ' ? 'বন্ধ' : rowText(hours[todayKey]) + ' পর্যন্ত খোলা'}। `
      : `Today: ${rowText(hours[todayKey])}. `)
    : '';
  return today + (bn ? 'সাপ্তাহিক সময় (বাংলাদেশ সময়): ' : 'Weekly hours (Bangladesh time): ')
    + parts.join(', ') + '.';
}

// ---------- intent patterns (EN + Bangla + Banglish) ----------
const RE = {
  human: /\b(human|agent|representative|real person|talk to (someone|a person|support)|customer care|support team|operator)\b|মানুষ|এজেন্ট|কাস্টমার কেয়ার|কাস্টমার কেয়ার|প্রতিনিধি|manush|agent er sathe|support e kotha/i,
  greeting: /^(hi+|hello+|hey+|assalamu alaikum|salam|good (morning|afternoon|evening)|হাই|হ্যালো|আসসালামু আলাইকুম|সালাম|শুভ সকাল|শুভ সন্ধ্যা)[\s!.]*$/i,
  thanks: /\b(thanks|thank you|thx|dhonnobad)\b|ধন্যবাদ|শুকরিয়া/i,
  bye: /^(bye|goodbye|allah hafez|আল্লাহ হাফেজ|বিদায়)[\s!.]*$/i,
  price: /\b(price|cost|rate|how much|dam|daam|koto taka)\b|দাম|কত টাকা|কতো টাকা|মূল্য/i,
  stock: /\b(stock|available|availability|in stock|out of stock|ache ki|ase ki|pawa jabe)\b|স্টক|আছে কি|আছে কিনা|পাওয়া যাবে|পাওয়া যাবে|এভেইলেবল/i,
  delivery: /\b(delivery|shipping|deliver|charge|courier|home delivery|pathate|pathano|delivery charge|delivery time|kotodin|koydin)\b|ডেলিভারি|পাঠাতে|পাঠানো|কতদিন|কয়দিন|কুরিয়ার|হোম ডেলিভারি/i,
  payment: /\b(payment|pay|cod|cash on delivery|bkash|nagad|rocket|upay|advance|taka pathabo|payment method)\b|পেমেন্ট|ক্যাশ অন ডেলিভারি|বিকাশ|নগদ|রকেট|টাকা পাঠাব|অগ্রিম/i,
  returnPolicy: /\b(return|refund|exchange|replace|replacement|defective|damaged|wrong product|ferot)\b|ফেরত|রিটার্ন|রিফান্ড|এক্সচেঞ্জ|বদলি|ত্রুটিপূর্ণ|নষ্ট|ভুল পণ্য/i,
  order: /\b(order|track|tracking|parcel|my order|order status)\b|অর্ডার|ট্র্যাক|পার্সেল/i,
  contact: /\b(phone|mobile|number|call|whatsapp|contact|hotline|email|address|location|shop address)\b|যোগাযোগ|ফোন|মোবাইল|নম্বর|কল|হোয়াটসঅ্যাপ|ঠিকানা|ইমেইল/i,
  hours: /\b(open|opening|hours|closing|close time|when.*open|kokhon khola)\b|খোলা|বন্ধ কখন|সময়সূচি|কখন খোলা/i,
  productList: /\b(product list|all products|what (do you|products)|show.*products|ki ki product|ki ki ache|products ache)\b|কী কী পণ্য|কি কি পণ্য|কী কী আছে|পণ্যের তালিকা|সব পণ্য/i,
  haveProduct: /\b(do you have|have you got|is there|available)\b|আছে কি|আছে কিনা|পাওয়া যাবে কি/i,
  warranty: /\b(warranty|guarantee)\b|ওয়ারেন্টি|গ্যারান্টি/i,
  discount: /\b(discount|offer|coupon|promo)\b|ছাড়|অফার|কুপন/i,
  website: /\b(website|site link|web address)\b|ওয়েবসাইট|ওয়েবসাইট/i,
};

function extractOrderLookup(text) {
  const en = toEnDigits(String(text || ''));
  const phoneMatch = en.match(/(?:\+?880|0)1[3-9]\d{8}/);
  let phone = null;
  if (phoneMatch) {
    phone = phoneMatch[0].replace(/^\+?880/, '0');
    if (!phone.startsWith('0')) phone = '0' + phone;
  }
  // Order number: after order/#, or a bare 3-8 digit number that is
  // not the phone itself.
  let orderNumber = null;
  const labelled = en.match(/(?:order|অর্ডার|#)\s*(?:no\.?|number|id|নম্বর)?\s*[:#]?\s*(\d{1,8})/i);
  if (labelled) orderNumber = labelled[1];
  if (!orderNumber && phone) {
    const rest = en.replace(phoneMatch[0], ' ');
    const bare = rest.match(/\b(\d{3,8})\b/);
    if (bare) orderNumber = bare[1];
  }
  return { orderNumber, phone };
}

// FAQ match: strong token overlap with an owner-written question.
function matchFaq(text, faqs) {
  const query = new Set(contentTokens(text));
  if (!query.size || !Array.isArray(faqs)) return null;
  let best = null;
  for (const faq of faqs) {
    const qTokens = contentTokens(faq && faq.question);
    if (!qTokens.length) continue;
    const hits = qTokens.filter((t) => query.has(t)).length;
    const ratio = hits / qTokens.length;
    // One distinctive word ("warranty?") can match a one-word FAQ;
    // longer questions need a strong overlap.
    const strong = qTokens.length === 1
      ? hits === 1 && qTokens[0].length >= 4
      : hits >= 2 && ratio >= 0.6;
    if (strong && (!best || ratio > best.ratio)) {
      best = { faq, ratio, hits };
    }
  }
  return best ? best.faq : null;
}

function answered(intent, text, extra) {
  return { answered: true, intent, text, showHumanButton: false, ...(extra || {}) };
}

// Product card payload for the widget/console (order-from-chat):
// everything on it came from the live knowledge; the order form
// re-validates price/stock on the shop server at submit time, so
// a stale card can never create a wrong-priced order.
function productCard(p, knowledge, shopBaseUrl) {
  if (!p) return null;
  const d = (knowledge && knowledge.delivery) || {};
  const base = String(shopBaseUrl || '').replace(/\/+$/, '');
  const abs = (path) => (/^https?:\/\/[^/\s]+$/i.test(base) && path ? base + path : path);
  return {
    id: p.id,
    name: p.name,
    price: p.price,
    compareAtPrice: p.compareAtPrice && p.compareAtPrice > p.price ? p.compareAtPrice : null,
    stock: p.stock,
    freeDelivery: !!p.freeDelivery,
    codAllowed: p.codAllowed !== false
      && !(knowledge && knowledge.payment && knowledge.payment.cod === false),
    imageUrl: p.image ? abs(p.image) : null,
    url: abs(p.path),
    deliveryInside: d.inside === undefined ? null : d.inside,
    deliveryOutside: d.outside === undefined ? null : d.outside,
  };
}
function cardsFor(matches, knowledge, shopBaseUrl, limit) {
  return (matches || []).slice(0, limit || 3)
    .map((m) => productCard(m.product || m, knowledge, shopBaseUrl))
    .filter(Boolean);
}
function unanswered(intent, text) {
  // text may be a specific "could not find X" line; null means the
  // caller uses the owner's editable fallback message.
  return { answered: false, intent: intent || 'unknown', text: text || null, showHumanButton: true };
}

// Budget intent (feat/chat-advanced): "1000 takar moddhe ghori",
// "under ৳1,500", "১০০০ টাকার মধ্যে", "budget 500-1000", "kom dame
// valo kichu", "cheap watch". Returns {max, min} or null. Numbers
// that are phone/order numbers never count (too long / labelled).
function parseBudget(rawText) {
  const text = normalize(rawText);
  const cheap = /\b(cheap|cheapest|sosta|kom dam|kom dame|low price|budget)\b|সস্তা|কম দাম|কম দামে|বাজেট/.test(text)
    || /সস্তা|কম দাম|বাজেট/.test(String(rawText || ''));
  const range = text.match(/\b(\d{2,6})\s*(?:-|to|theke|থেকে)\s*(\d{2,6})\b/);
  const amounts = [...text.matchAll(/(?:৳|tk|taka|টাকা)?\s*\b(\d{2,6})\b\s*(?:tk|taka|টাকা)?/g)]
    .map((m) => Number(m[1])).filter((n) => n >= 50 && n <= 500000);
  const under = /\b(under|below|within|moddhe|moddhe|vitore|bhitore|max|maximum|porjonto)\b|মধ্যে|ভিতরে|পর্যন্ত|নিচে/.test(text)
    || /মধ্যে|ভিতরে|পর্যন্ত|নিচে/.test(String(rawText || ''));
  if (range) {
    const a = Number(range[1]); const b = Number(range[2]);
    if (a >= 50 && b > a) return { min: a, max: b };
  }
  if ((under || cheap) && amounts.length) {
    return { min: 0, max: Math.max(...amounts) };
  }
  if (cheap) return { min: 0, max: null }; // cheapest-first, no cap stated
  return null;
}
// Recommend from live knowledge only: in-stock first, inside the
// budget, closest to the budget (best value for the money) or
// cheapest when no cap was stated. Never invents a product.
function recommendProducts(knowledge, opts) {
  const o = opts || {};
  const all = ((knowledge && knowledge.products) || [])
    .filter((p) => p.stock === null || p.stock === undefined || p.stock > 0);
  let pool = all;
  if (o.matches && o.matches.length) {
    const ids = new Set(o.matches.map((m) => (m.product || m).id));
    const narrowed = all.filter((p) => ids.has(p.id));
    if (narrowed.length) pool = narrowed;
  }
  if (o.max !== null && o.max !== undefined) {
    pool = pool.filter((p) => p.price <= o.max && p.price >= (o.min || 0));
  }
  const sorted = [...pool].sort((a, b) => (o.max
    ? b.price - a.price // closest to budget first
    : a.price - b.price)); // cheapest first
  return sorted.slice(0, 3);
}

// answerQuestion({ text, knowledge, cfg, faqs, shopBaseUrl, now })
// knowledge: cleanKnowledge() output or null (shop unreachable).
// cfg: chat config (hours, deliveryInside/Outside, shopName).
// faqs: enabled owner FAQ rows (already variable-substituted).
function answerQuestion(input) {
  const opts = input || {};
  const rawText = String(opts.text || '').trim();
  const cfg = opts.cfg || {};
  const knowledge = opts.knowledge || null;
  const shopBaseUrl = opts.shopBaseUrl || '';
  // Bangla by default, always (owner rule) — the bn ternaries below
  // keep the Bangla wording in one place per answer.
  const bn = true;
  const text = normalize(rawText);
  if (!text || !/[\p{L}\p{N}]/u.test(text)) {
    return { answered: false, intent: 'empty', text: null, showHumanButton: false, skip: true };
  }
  const shopName = (knowledge && knowledge.shopName) || cfg.shopName || 'Goince';

  // Human request wins over everything.
  if (RE.human.test(rawText) || RE.human.test(text)) {
    return {
      answered: true, intent: 'human', showHumanButton: false, escalate: true,
      text: bn
        ? 'ঠিক আছে, আমি আপনাকে আমাদের সাপোর্ট টিমের সাথে যুক্ত করছি। অনুগ্রহ করে একটু অপেক্ষা করুন।'
        : 'Okay, I am connecting you to our support team. Please wait a moment.',
    };
  }

  // Buy / order-from-chat intent (feat/chat-advanced): "order
  // korte chai", "kinte chai", "নিতে চাই", "buy this", "COD te
  // order korbo". Distinct from order STATUS (track/where is my
  // order), which falls through to the lookup below. The answer
  // carries the product card; the widget's COD form on the card
  // creates the real shop order.
  const buyIntent = !/\b(status|track|tracking|where|kothay|কোথায়|কোথায়)\b/i.test(rawText)
    && (/\b(order korte|order korbo|order dibo|order dite|kinte chai|kinbo|nite chai|buy|purchase|checkout|cash on delivery te|booking dite)\b/i.test(text)
      || /অর্ডার করতে|অর্ডার করব|অর্ডার দিতে|কিনতে চাই|কিনব|নিতে চাই|বুকিং/.test(rawText));
  const productsEarly = knowledge ? knowledge.products : [];
  const contextProduct = opts.contextProductId
    ? productsEarly.find((p) => Number(p.id) === Number(opts.contextProductId)) || null
    : null;
  if (buyIntent) {
    const found = matchProducts(rawText, productsEarly);
    const target = (found[0] && found[0].product) || contextProduct;
    if (target) {
      const card = productCard(target, knowledge, shopBaseUrl);
      if (target.stock !== null && target.stock !== undefined && target.stock <= 0) {
        return answered('order-out-of-stock',
          `দুঃখিত, ${target.name} এখন স্টকে নেই। অন্য পণ্য দেখতে চাইলে নাম লিখুন, অথবা মানব সাপোর্টে যোগাযোগ করুন।`,
          { cards: [card] });
      }
      return answered('order-offer',
        `অবশ্যই! ${target.name} — ${money(target.price)}${target.freeDelivery ? ' (ফ্রি ডেলিভারি)' : ''}। `
        + 'নিচের কার্ডে "অর্ডার করুন" চাপ দিয়ে নাম, মোবাইল নম্বর ও ঠিকানা দিন — '
        + 'ক্যাশ অন ডেলিভারিতে অর্ডার হয়ে যাবে, পণ্য হাতে পেয়ে টাকা দেবেন।',
        { cards: [card], offerOrder: true });
    }
    if (knowledge && productsEarly.length) {
      const recs = recommendProducts(knowledge, {});
      return answered('order-which',
        'কোন পণ্যটি অর্ডার করতে চান? পণ্যের নাম লিখুন, অথবা নিচের পণ্যগুলো থেকে বেছে নিন — কার্ডে "অর্ডার করুন" চাপলেই ক্যাশ অন ডেলিভারিতে অর্ডার করা যাবে।',
        { cards: cardsFor(recs, knowledge, shopBaseUrl), offerOrder: true });
    }
    return unanswered('order-offer');
  }

  // Order status: with order number + phone the caller performs
  // the real lookup; without them, explain how.
  if (RE.order.test(rawText) || RE.order.test(text)) {
    const lookup = extractOrderLookup(rawText);
    if (lookup.orderNumber && lookup.phone) {
      return {
        answered: true, intent: 'order-lookup', showHumanButton: false,
        orderNumber: lookup.orderNumber, phone: lookup.phone, text: null,
      };
    }
    // A product question that merely says "order" ("how to order
    // X") is not a status check.
    if (!/\b(how|kivabe|কীভাবে|কিভাবে)\b/i.test(rawText)) {
      return answered('order-help', bn
        ? 'আপনার অর্ডারের অবস্থা জানতে অর্ডার নম্বর ও মোবাইল নম্বরটি এখানে লিখুন (যেমন: অর্ডার 1234, 01XXXXXXXXX), অথবা চ্যাটের অর্ডার ট্র্যাক বাটনটি ব্যবহার করুন।'
        : 'To check your order, please write your order number and mobile number here (for example: order 1234, 01XXXXXXXXX), or use the "Track my order" button in this chat.');
    }
  }

  const products = knowledge ? knowledge.products : [];
  const matches = matchProducts(rawText, products);
  const best = matches[0] || null;
  const closeMatches = best
    ? matches.filter((m) => m.score >= best.score - 1).slice(0, 3)
    : [];

  // Budget / recommendation (feat/chat-advanced): "1000 takar
  // moddhe ghori ache?", "kom dame valo kichu dekhan", "cheap
  // watch under 1500". Live in-stock products only, with cards.
  const budget = parseBudget(rawText);
  if (budget && knowledge) {
    const recs = recommendProducts(knowledge, {
      min: budget.min, max: budget.max, matches,
    });
    if (recs.length) {
      const head = budget.max
        ? `${money(budget.max)}-এর মধ্যে এই পণ্যগুলো আছে:`
        : 'কম দামে এই পণ্যগুলো আছে:';
      const lines = recs.map((p) => '• ' + productLine(p, shopBaseUrl, bn));
      return answered('recommend',
        head + '\n' + lines.join('\n')
        + '\nপছন্দ হলে কার্ডে "অর্ডার করুন" চাপ দিয়ে ক্যাশ অন ডেলিভারিতে অর্ডার করতে পারবেন।',
        { cards: cardsFor(recs, knowledge, shopBaseUrl), offerOrder: true });
    }
    return answered('recommend-none', budget.max
      ? `দুঃখিত, ${money(budget.max)}-এর মধ্যে এখন স্টকে কোনো পণ্য পাইনি। বাজেট একটু বাড়ালে বা অন্য পণ্যের নাম লিখলে আমি খুঁজে দেখতে পারি।`
      : 'দুঃখিত, এখন স্টকে কোনো পণ্য পাইনি। মানব সাপোর্টে যোগাযোগ করুন।');
  }
  if (budget && !knowledge) return unanswered('recommend');

  // Negotiation ("dam kom hobe?", "discount den"): honest answer
  // from the live listed price — never a made-up discount.
  if (/\b(dam kom|kom hobe|discount|offer|coupon|promo|less price|reduce)\b/i.test(text)
    || /দাম কম|কম হবে|ছাড়|অফার|কুপন/.test(rawText)) {
    if (best) {
      const p = best.product;
      const was = p.compareAtPrice && p.compareAtPrice > p.price
        ? ` আগের দাম ${money(p.compareAtPrice)} থেকে কমে এখন ${money(p.price)}।` : '';
      return answered('discount',
        `${p.name}-এর দাম ${money(p.price)}।${was} এর বাইরে আলাদা ছাড়ের তথ্য আমার কাছে নেই — `
        + 'বেশি ছাড়ের জন্য মানব সাপোর্টে জিজ্ঞেস করুন। চাইলে কার্ড থেকে সরাসরি অর্ডার করতে পারবেন।',
        { cards: cardsFor([best], knowledge, shopBaseUrl), offerOrder: true });
    }
    return answered('discount-clarify',
      'কোন পণ্যের ছাড়ের কথা বলছেন? পণ্যের নাম লিখলে বর্তমান দাম ও অফার থাকলে তা জানিয়ে দেব।');
  }

  // Price of a named product.
  if (RE.price.test(rawText) || RE.price.test(text)) {
    if (best) {
      if (closeMatches.length > 1 && best.strongHits < 2) {
        const lines = closeMatches.map((m) => '• ' + productLine(m.product, shopBaseUrl, bn));
        return answered('price-list', (bn
          ? 'আমি কয়েকটি পণ্য পেয়েছি:\n'
          : 'I found a few products:\n') + lines.join('\n'),
          { cards: cardsFor(closeMatches, knowledge, shopBaseUrl), offerOrder: true });
      }
      return answered('price', productLine(best.product, shopBaseUrl, bn)
          + '\nচাইলে নিচের কার্ড থেকে ক্যাশ অন ডেলিভারিতে অর্ডার করতে পারবেন।',
          { cards: cardsFor([best], knowledge, shopBaseUrl), offerOrder: true });
    }
    if (!knowledge) return unanswered('price');
    if (contentTokens(rawText).length) {
      return unanswered('price-not-found', bn
        ? 'দুঃখিত, ওই নামে কোনো পণ্য খুঁজে পাইনি। পণ্যের সঠিক নামটি লিখুন, অথবা মানব সাপোর্টে যোগাযোগ করুন।'
        : 'Sorry, I could not find a product with that name. Please check the product name, or contact human support.');
    }
    return answered('price-clarify', bn
      ? 'কোন পণ্যের দাম জানতে চান? পণ্যের নামটি লিখুন।'
      : 'Which product\'s price would you like to know? Please write the product name.');
  }

  // Stock / availability of a named product.
  if (RE.stock.test(rawText) || RE.stock.test(text)
    || (best && RE.haveProduct.test(rawText))) {
    if (best) return answered('stock', productLine(best.product, shopBaseUrl, bn),
        { cards: cardsFor([best], knowledge, shopBaseUrl), offerOrder: true });
    if (knowledge && contentTokens(rawText).length) {
      return unanswered('stock-not-found', bn
        ? 'দুঃখিত, ওই নামে কোনো পণ্য খুঁজে পাইনি। পণ্যের সঠিক নামটি লিখুন, অথবা মানব সাপোর্টে যোগাযোগ করুন।'
        : 'Sorry, I could not find a product with that name. Please check the product name, or contact human support.');
    }
    if (!knowledge) return unanswered('stock');
  }

  // Product list / search.
  if (RE.productList.test(rawText) || RE.productList.test(text)) {
    if (knowledge && products.length) {
      const lines = products.slice(0, 5)
        .map((p) => '• ' + productLine(p, shopBaseUrl, bn));
      const more = products.length > 5
        ? (bn ? `\nআরও পণ্য দেখুন: ${shopBaseUrl}` : `\nSee all products: ${shopBaseUrl}`)
        : '';
      return answered('product-list', (bn
        ? `${shopName}-এ আমাদের কিছু পণ্য:\n`
        : `Some of our products at ${shopName}:\n`) + lines.join('\n') + more,
        { cards: cardsFor(products.slice(0, 3), knowledge, shopBaseUrl), offerOrder: true });
    }
    return unanswered('product-list');
  }

  // Payment methods / COD / bKash etc.
  if (RE.payment.test(rawText) || RE.payment.test(text)) {
    if (!knowledge) return unanswered('payment');
    const methods = knowledge.payment.methods;
    const asked = ['bkash', 'nagad', 'rocket', 'upay']
      .find((name) => text.includes(name)
        || rawText.includes({ bkash: 'বিকাশ', nagad: 'নগদ', rocket: 'রকেট', upay: 'উপায়' }[name]));
    if (asked) {
      const found = methods.find((m) => m.name.toLowerCase().includes(asked));
      if (found) {
        return answered('payment-method', bn
          ? `হ্যাঁ, ${found.name}-এ পেমেন্ট করা যাবে${found.number ? ` — নম্বর: ${found.number}` : ''}। অর্ডারের সময় চেকআউটে বিস্তারিত দেখতে পাবেন।`
          : `Yes, you can pay with ${found.name}${found.number ? ` — number: ${found.number}` : ''}. You will see the details at checkout when you order.`);
      }
      const askedBn = { bkash: 'বিকাশ', nagad: 'নগদ', rocket: 'রকেট', upay: 'উপায়' }[asked] || asked;
      return answered('payment-method-missing', bn
        ? `দুঃখিত, ${askedBn} আমাদের পেমেন্ট তালিকায় নেই। ${paymentSummary(knowledge, bn)}`
        : `Sorry, ${asked} is not in our payment list. ${paymentSummary(knowledge, bn)}`);
    }
    const summary = paymentSummary(knowledge, bn);
    if (summary) return answered('payment', summary);
    return unanswered('payment');
  }


  // Delivery charge / time (a named free-delivery product wins).
  if (RE.delivery.test(rawText) || RE.delivery.test(text)) {
    if (best && best.product.freeDelivery) {
      return answered('delivery-free', (bn
        ? `${best.product.name}-এ ফ্রি ডেলিভারি। `
        : `${best.product.name} has free delivery. `)
        + productLine(best.product, shopBaseUrl, bn));
    }
    const inside = knowledge && knowledge.delivery.inside !== null
      ? knowledge.delivery.inside : cfg.deliveryInside;
    const outside = knowledge && knowledge.delivery.outside !== null
      ? knowledge.delivery.outside : cfg.deliveryOutside;
    const dd = knowledge ? knowledge.delivery : {};
    const days = dd.insideMin !== null && dd.insideMin !== undefined
      && dd.outsideMin !== null && dd.outsideMin !== undefined
      ? (bn
        ? `ঢাকার ভিতরে ${dd.insideMin}–${dd.insideMax} দিন, ঢাকার বাইরে ${dd.outsideMin}–${dd.outsideMax} দিন`
        : `Inside Dhaka ${dd.insideMin}–${dd.insideMax} days, Outside Dhaka ${dd.outsideMin}–${dd.outsideMax} days`)
      // Shop daysText is English site copy — never paste it into a
      // Bangla answer; the min/max branch above is the Bangla form.
      : (dd.daysText && hasBangla(dd.daysText) ? dd.daysText : null);
    if (inside !== null && inside !== undefined
      && outside !== null && outside !== undefined) {
      const charge = bn
        ? `ডেলিভারি চার্জ: ঢাকার ভিতরে ${money(inside)}, ঢাকার বাইরে ${money(outside)}।`
        : `Delivery charge: ${money(inside)} inside Dhaka, ${money(outside)} outside Dhaka.`;
      const time = days
        ? (bn ? ` ডেলিভারির সময়: ${days}।` : ` Delivery time: ${days}.`)
        : '';
      const ownTime = best && best.product.deliveryTime
        ? (bn ? ` এই পণ্যের ডেলিভারি: ${banglaDaysText(best.product.deliveryTime)}।`
          : ` For this product: ${best.product.deliveryTime}.`)
        : '';
      return answered('delivery', charge + time + ownTime);
    }
    return unanswered('delivery');
  }

  // Return / refund policy.
  if (RE.returnPolicy.test(rawText) || RE.returnPolicy.test(text)) {
    const hours = knowledge ? knowledge.returnPolicy.hours : 24;
    const custom = knowledge && knowledge.returnPolicy.text;
    const link = shopBaseUrl ? ` ${shopBaseUrl.replace(/\/+$/, '')}/return-policy` : '';
    // The shop's return-policy text is English site copy; the
    // Bangla answer below states the same live hour count + link.
    if (custom && !bn) return answered('return', custom + link);
    return answered('return', bn
      ? `ত্রুটিপূর্ণ বা ভুল পণ্য পেলে ডেলিভারির ${hours} ঘণ্টার মধ্যে জানালে আমরা বদলি বা রিফান্ডের ব্যবস্থা করব। বিস্তারিত:${link}`
      : `If you receive a defective or wrong product, let us know within ${hours} hours of delivery and we will arrange a replacement or refund. Details:${link}`);
  }

  // Contact phone / address.
  if (RE.contact.test(rawText) || RE.contact.test(text)) {
    const contact = knowledge ? knowledge.contact : {};
    if (contact.phone || contact.email || contact.address) {
      const parts = [];
      if (contact.phone) parts.push((bn ? 'ফোন/হোয়াটসঅ্যাপ: ' : 'Phone/WhatsApp: ') + contact.phone);
      if (contact.email) parts.push((bn ? 'ইমেইল: ' : 'Email: ') + contact.email);
      if (contact.address) parts.push((bn ? 'ঠিকানা: ' : 'Address: ') + contact.address);
      return answered('contact', parts.join('\n'));
    }
    return unanswered('contact');
  }

  // Operating hours.
  if (RE.hours.test(rawText) || RE.hours.test(text)) {
    const summary = hoursSummary(cfg, bn, opts.now)
      || (knowledge && knowledge.contact.hoursText);
    if (summary) return answered('hours', summary);
    return unanswered('hours');
  }

  // Website link.
  if (RE.website.test(rawText) || RE.website.test(text)) {
    if (shopBaseUrl) {
      return answered('website', bn
        ? `আমাদের ওয়েবসাইট: ${shopBaseUrl}`
        : `Our website: ${shopBaseUrl}`);
    }
    return unanswered('website');
  }

  // Owner FAQ (exact-ish question match) before giving up.
  const faq = matchFaq(rawText, opts.faqs || []);
  if (faq && faq.answer) return answered('faq', String(faq.answer));

  // A bare product name ("BINBOND watch") -> product card.
  if (best && best.strongHits >= 1
    && contentTokens(rawText).length <= 6) {
    if (closeMatches.length > 1 && best.strongHits < 2
      && contentTokens(rawText).length === 1) {
      const lines = closeMatches.map((m) => '• ' + productLine(m.product, shopBaseUrl, bn));
      return answered('product-search', (bn
        ? 'আমি কয়েকটি পণ্য পেয়েছি:\n'
        : 'I found a few products:\n') + lines.join('\n'),
        { cards: cardsFor(closeMatches, knowledge, shopBaseUrl), offerOrder: true });
    }
    return answered('product', productLine(best.product, shopBaseUrl, bn),
      { cards: cardsFor([best], knowledge, shopBaseUrl), offerOrder: true });
  }

  // Greeting / thanks / bye (short messages only, so a real
  // question containing "thanks" still reaches the fallback).
  if (RE.greeting.test(rawText.trim()) || RE.greeting.test(text)) {
    return answered('greeting', bn
      ? `আসসালামু আলাইকুম! ${shopName}-এ স্বাগতম। পণ্যের দাম, ডেলিভারি, পেমেন্ট বা অর্ডার সম্পর্কে জানতে চাইলে লিখুন।`
      : `Hello! Welcome to ${shopName}. Ask me about product prices, delivery, payment or your order.`);
  }
  if (RE.thanks.test(rawText) && text.split(' ').length <= 6) {
    return answered('thanks', bn
      ? 'আপনাকেও ধন্যবাদ! আর কিছু জানার থাকলে লিখুন।'
      : 'You are welcome! Let me know if you need anything else.');
  }
  if (RE.bye.test(rawText.trim())) {
    return answered('bye', bn ? 'আল্লাহ হাফেজ! ভালো থাকবেন।' : 'Goodbye! Take care.');
  }

  return unanswered('unknown');
}

// "1-3 days" / "2 days" product delivery text -> Bangla; anything
// else (owner-entered product data) stays as entered.
function banglaDaysText(text) {
  return String(text || '')
    .replace(/(\d+)\s*[-–]\s*(\d+)\s*days?\b/gi, '$1–$2 দিন')
    .replace(/(\d+)\s*days?\b/gi, '$1 দিন')
    .replace(/\binside dhaka\b/gi, 'ঢাকার ভিতরে')
    .replace(/\boutside dhaka\b/gi, 'ঢাকার বাইরে');
}
// Bot order-status answer (server.js): Bangla wording around the
// live status/estimate data; known statuses/estimates translated,
// unknown values kept as the shop sent them (never invented).
function orderStatusText(order) {
  const statusBn = {
    pending: 'প্রক্রিয়াধীন', confirmed: 'নিশ্চিত করা হয়েছে',
    shipped: 'পাঠানো হয়েছে', delivered: 'ডেলিভারি সম্পন্ন হয়েছে',
    cancelled: 'বাতিল করা হয়েছে', canceled: 'বাতিল করা হয়েছে',
  };
  const rawStatus = String((order && order.status) || '');
  const status = statusBn[rawStatus.trim().toLowerCase()] || rawStatus;
  let estimate = String((order && order.estimate) || '');
  if (/^Delivered — thank you/i.test(estimate)) estimate = 'আমাদের থেকে কেনাকাটার জন্য ধন্যবাদ!';
  else if (/^This order was cancelled/i.test(estimate)) estimate = '';
  else {
    estimate = banglaDaysText(estimate
      .replace(/^Estimated delivery:\s*/i, 'আনুমানিক ডেলিভারি: ')
      .replace(/\(ঢাকার ভিতরে\)/, '(ঢাকার ভিতরে)')
      .replace(/\(ঢাকার বাইরে\)/, '(ঢাকার বাইরে)'));
  }
  return `অর্ডার #${order.id}-এর অবস্থা: ${status}${estimate ? ' — ' + estimate : ''}`;
}

function paymentSummary(knowledge, bn) {
  const parts = [];
  if (knowledge.payment.cod === true) {
    parts.push(bn ? 'সারা বাংলাদেশে ক্যাশ অন ডেলিভারিতে পেমেন্ট করা যাবে।'
      : 'Cash on Delivery is available all over Bangladesh.');
  } else if (knowledge.payment.cod === false) {
    parts.push(bn ? 'ক্যাশ অন ডেলিভারি এখন পাওয়া যাচ্ছে না।'
      : 'Cash on Delivery is not available right now.');
  }
  const methods = knowledge.payment.methods;
  if (methods.length) {
    const list = methods
      .map((m) => m.name + (m.number ? ` (${m.number})` : ''))
      .join(', ');
    parts.push((bn ? 'অন্যান্য পেমেন্ট: ' : 'Other payment methods: ') + list + '.');
  }
  return parts.join(' ');
}

module.exports = {
  answerQuestion,
  cleanKnowledge,
  matchProducts,
  productCard,
  parseBudget,
  recommendProducts,
  expandSynonyms,
  matchFaq,
  extractOrderLookup,
  hoursSummary,
  orderStatusText,
  banglaDaysText,
  money,
  normalize,
  hasBangla,
};
