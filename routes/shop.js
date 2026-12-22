// Customer side er shob route: Home, Product Details, Reviews, Cart, Coupon, Checkout
const express = require('express');
const router = express.Router();
const ejs = require('ejs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const upload = require('../config/upload');
const pp = require('../lib/product-page');
const disc = require('../lib/discovery');
const { DISTRICTS, AREAS } = require('../lib/bd-districts');
const { composeAddress, parseStoredAddress, validateCheckoutFields } = require('../lib/checkout');
const { handleVillagesApi } = require('../lib/villages');
const cs = require('../lib/checkout-settings');
const pd = require('../lib/product-delivery-settings');
const richText = require('../lib/rich-text');
const { sendOrderConfirmation, sendMail } = require('../config/email');
const { notifyAdmins } = require('../config/push');
const ret = require('../lib/retention');
const ops = require('../lib/admin-ops');
const ssl = require('../lib/sslcommerz');
const { buildCategoryTree, ancestorChain, visibleSubtreeIds, isEffectivelyVisible } = require('../lib/categories');

// ---------- PRODUCT-PAGE BATCH (feat/product-page, PR #83) ----------
// Session key for G1 live viewers + D3 guest helpful votes: the
// express-session id when there is one, else a random key kept in the
// session itself. Never a name, phone or anything identifying.
function viewerSessionKey(req) {
  if (req.sessionID) return String(req.sessionID);
  if (req.session) {
    if (!req.session.viewKey) {
      req.session.viewKey = crypto.randomUUID
        ? crypto.randomUUID()
        : crypto.randomBytes(16).toString('hex');
    }
    return String(req.session.viewKey);
  }
  return 'anonymous';
}

// Settings table theke delivery charge load kora — admin panel theke change korle
// ei function shathe shathe notun value niye ashbe (server restart lagbe na)
async function getDeliveryCharges() {
  const [rows] = await db.query(
    "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('delivery_charge_inside', 'delivery_charge_outside')"
  );
  const get = (key, fallback) => {
    const found = rows.find(r => r.setting_key === key);
    return found ? parseFloat(found.setting_value) : fallback;
  };
  const charges = {
    inside_dhaka: get('delivery_charge_inside', 60),
    outside_dhaka: get('delivery_charge_outside', 120)
  };
  // ONE source of truth (fix/admin-fix2): the Delivery Zones page is
  // what checkout actually charges, so an active Inside/Outside
  // Dhaka zone row WINS over the Settings charge everywhere this
  // helper feeds (product page, cart, homepage badges, checkout).
  // Before, the product page could show the Settings charge while
  // checkout charged the zone charge — silent divergence. The
  // Settings charges are now only the fallback for when no such
  // zone row exists (and the chat canned-reply amounts follow the
  // same zone-wins rule in lib/chat-shop-api.js).
  try {
    const [zones] = await db.query(
      "SELECT slug, charge FROM delivery_zones WHERE is_active = 1 AND slug IN ('inside_dhaka', 'outside_dhaka')");
    for (const z of zones || []) {
      const n = parseFloat(z.charge);
      if (Number.isFinite(n) && n >= 0) charges[z.slug] = n;
    }
  } catch (e) { /* zones table missing — Settings charges stand */ }
  return charges;
}

// Admin-er "Payment Methods" page theke active (bKash/Nagad/Rocket/etc) gulo load kora
async function getPaymentMethods() {
  const [rows] = await db.query(
    'SELECT method_name, number, payment_type, instructions FROM payment_methods WHERE is_active = 1 ORDER BY sort_order, id'
  );
  return rows;
}

// Delivery zone (Inside Dhaka / Outside Dhaka / nijer jog kora zone) —
// Admin > Delivery Zones theke add/edit kora jay; table khali thakle purono
// inside/outside charge diye fallback. The day window a zone SHOWS
// (fix/delivery-days-follow-setting) comes from Settings > Delivery
// for the two Dhaka zones — the zone's own stored delivery_time is
// only kept for a custom zone, which has no settings window.
async function getDeliveryZones() {
  let pdSettings = null;
  try { pdSettings = await pd.getProductDeliverySettings(db); } catch (e) { pdSettings = null; }
  const zoneTime = (slug) => pd.deliveryZoneWindow(pdSettings, slug);
  try {
    const [rows] = await db.query('SELECT * FROM delivery_zones WHERE is_active = 1 ORDER BY sort_order, id');
    if (rows.length) return rows.map(r => ({ id: r.id, name: r.name, slug: r.slug, charge: parseFloat(r.charge), delivery_time: zoneTime(r.slug) || r.delivery_time || '' }));
  } catch (e) {}
  const c = await getDeliveryCharges();
  return [
    { id: 0, name: 'Inside Dhaka', slug: 'inside_dhaka', charge: c.inside_dhaka, delivery_time: zoneTime('inside_dhaka') || '1–2 days' },
    { id: 0, name: 'Outside Dhaka', slug: 'outside_dhaka', charge: c.outside_dhaka, delivery_time: zoneTime('outside_dhaka') || '3–5 days' }
  ];
}

// Payment gateway config (Admin > Settings): gateway chalale manual method
// off kora jay, na chalale gateway website-e dekhabei na.
// E1 (feat/payments-messaging): `configured` ekhon sudhu tokhoni
// true jokhon provider SSLCommerz + enabled + Store ID + Store
// Password — duitai — save kora ache. ID eka diye payment shuru
// kora jay na, tai password chara checkout-e gateway option
// dekhano hoy na. Onno provider (ShurjoPay / bKash PGW) beche
// nileo configured false thake — tader ashol flow ekhono nei.
async function getGatewayConfig() {
  const [rows] = await db.query(
    "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('payment_mode', 'gateway_provider', 'gateway_enabled', 'gateway_store_id', 'gateway_store_password', 'gateway_mode')"
  );
  const get = (k, fb) => { const r = rows.find(x => x.setting_key === k); return r ? r.setting_value : fb; };
  const provider = get('gateway_provider', 'none');
  const enabled = get('gateway_enabled', '0') === '1' && provider !== 'none';
  const storeId = get('gateway_store_id', '');
  const storePassword = get('gateway_store_password', '');
  return {
    mode: get('payment_mode', 'manual'),
    provider,
    enabled,
    // Gateway sotti cholbe sudhu jodi enable kora + Store ID +
    // Store Password — duitai — deya thake, ar provider
    // SSLCommerz hoy (onno provider-er flow ekhono toiri hoy ni).
    configured: provider === 'sslcommerz' && enabled && storeId.length > 0 && String(storePassword || '').length > 0,
    mode_label: get('gateway_mode', 'sandbox')
  };
}
const GATEWAY_LABELS = { sslcommerz: 'SSLCommerz', shurjopay: 'ShurjoPay', bkash: 'bKash PGW' };

// Card hover-e 2nd chobi (feat/animations-delight, A5): prottek
// product-er product_images table-er PROTHOM chobi (main image-er
// porer chobi) — ekta query-tei map banano hoy (id -> filename).
// Jader gallery chobi nei, tader map-e kichu thake na — card tokhon
// ektai chobi dekhay, kono bodol hoy na. productIds dile shudhu
// oi product gulor chobi ase (product page-er Related), na dile
// shob product-er (homepage).
async function firstGalleryImages(productIds) {
  try {
    let rows;
    if (productIds && productIds.length) {
      [rows] = await db.query(
        `SELECT product_id, image FROM product_images WHERE product_id IN (${productIds.map(() => '?').join(',')}) ORDER BY id ASC`,
        productIds
      );
    } else {
      [rows] = await db.query('SELECT product_id, image FROM product_images ORDER BY id ASC');
    }
    const map = {};
    for (const r of rows) { if (!(r.product_id in map)) map[r.product_id] = r.image; }
    return map;
  } catch (e) { return {}; }
}

// Bangladeshi mobile number: 01XXXXXXXXX ba +8801XXXXXXXXX — 013-019 diye shuru hote hobe
// (shared lib/bd-phone.js — shop checkout ar admin profile ek-i niyom-e jachai kore)
const { normalizeBdPhone, isValidBdPhone } = require('../lib/bd-phone');

// Only Published products that are not scheduled for the future are visible
// to customers (Draft products stay hidden)
const VISIBLE_PRODUCT_SQL = "(products.status IS NULL OR products.status = 'published') AND (products.scheduled_at IS NULL OR products.scheduled_at <= NOW())";

// ---------- HOMEPAGE ----------
router.get('/', async (req, res) => {
  try {
    const categoryId = req.query.category || '';
    const search = req.query.search || '';
    const sort = req.query.sort || 'newest';
    const requestedAudience = String(req.query.audience || '').toLowerCase();
    const allowedAudiences = ['men', 'women', 'kids', 'unisex'];

    // Per-category product count soho neya — khali category (nijer +
    // descendant mile 0 product) pill/sub-bar-e dekhabe na. Count-ta
    // header mega menu-r (server.js middleware) query-r motoi: shob
    // product dhora hoy, status nirbisheshe.
    const [categories] = await db.query(`SELECT categories.*, COUNT(products.id) AS product_count
         FROM categories
         LEFT JOIN products ON products.category_id = categories.id
         GROUP BY categories.id
         ORDER BY categories.is_featured DESC, categories.sort_order ASC, categories.id ASC`);
    // Website-e shudhu visible category dekhabe: ekta category tokhon-i
    // dekhabe jokhon se nije ar tar shob ancestor visible (lib/categories.js
    // dekhun — hide korle puro subtree navigation theke lukay). Featured
    // age, tarpor sort order.
    const { byId } = buildCategoryTree(categories);
    const visibleCategories = categories.filter(c => isEffectivelyVisible(byId, c.id));
    const mainCategories = visibleCategories.filter(c => !c.parent_id);
    const seasonalRoot = mainCategories.find(c => String(c.name).trim().toLowerCase() === 'seasonal products');
    // Seasonal parent menu-te na dekhiye season-gulo direct dekhano.
    // Khali category pill-e dekhabe na: totalProductCount (nijer +
    // descendant) 0 hole bad — buildCategoryTree categories query-r
    // product_count theke ei total hisab kore.
    const hasProducts = (c) => (byId.get(c.id) ? byId.get(c.id).totalProductCount : 0) > 0;
    const displayCategories = mainCategories.flatMap(c => {
      if (seasonalRoot && c.id === seasonalRoot.id) {
        return visibleCategories
          .filter(sub => sub.parent_id == seasonalRoot.id)
          .filter(hasProducts)
          .map(sub => ({ ...sub, display_name: sub.name.replace(/ Collection$/i, ' Products') }));
      }
      return hasProducts(c) ? [c] : [];
    });

    // Selected category ta main category naki sub-category, ebong tar sub-category gulo ki ki eta ber kora
    let subCategories = [];
    let categoryIdsToFilter = [];
    let isSeasonalCategory = false;
    let selected = null;
    let breadcrumb = [];
    if (categoryId) {
      selected = categories.find(c => c.id == categoryId);
      if (selected) {
        breadcrumb = ancestorChain(byId, selected.id);
        if (seasonalRoot) {
          // Seasonal tree-r jekono level-e thakle audience filter cholbe
          isSeasonalCategory = breadcrumb.some(b => b.id == seasonalRoot.id);
        }
        // Jekono level-er category select korle tar shob sub-category
        // (joto govir-e hok) filter-e jog hobe, kintu lukano (hidden)
        // sub-category-r product parent-e dekhabe na — lukano shudhu bar
        // theke noy, listing thekeo bad jay. Khali sub-category-o
        // bar-e dekhabe na (total 0 hole bad).
        subCategories = categories.filter(c => c.parent_id == selected.id && c.is_visible !== 0 && hasProducts(c));
        categoryIdsToFilter = visibleSubtreeIds(byId, selected.id);
      }
    }

    const minPrice = parseFloat(req.query.min_price);
    const maxPrice = parseFloat(req.query.max_price);
    // ---------- DISCOVERY & SEARCH (feat/discovery-search, PR #85) ----------
    // C1 faceted filters — brand / rating / in-stock / discount, on top
    // of the existing category + price + search + sort. Brand comes
    // from the existing products.brand column, rating from the
    // already-joined approved reviews, discount from
    // compare_at_price > price — no new column anywhere.
    const selectedBrand = String(req.query.brand || '').trim();
    const minRating = parseFloat(req.query.rating);
    const minRatingFilter = (!isNaN(minRating) && minRating >= 1 && minRating <= 5) ? minRating : null;
    const inStockOnly = req.query.in_stock === '1';
    const onDiscount = req.query.discount === '1';
    const requestedPage = disc.parsePage(req.query.page);

    const FROM_SQL = `FROM products
               LEFT JOIN reviews ON reviews.product_id = products.id AND reviews.status = 'approved'`;
    let whereSql = ` WHERE 1=1 AND ${VISIBLE_PRODUCT_SQL}`;
    const params = [];
    const selectedAudience = isSeasonalCategory && allowedAudiences.includes(requestedAudience) ? requestedAudience : '';

    if (categoryIdsToFilter.length > 0) {
      whereSql += ` AND products.category_id IN (${categoryIdsToFilter.map(() => '?').join(',')})`;
      params.push(...categoryIdsToFilter);
    }
    if (selectedAudience) {
      const audienceMatches = ['men', 'women'].includes(selectedAudience)
        ? [selectedAudience, 'unisex', 'all']
        : [selectedAudience, 'all'];
      whereSql += ` AND products.target_audience IN (${audienceMatches.map(() => '?').join(', ')})`;
      params.push(...audienceMatches);
    }
    if (!isNaN(minPrice)) { whereSql += ' AND products.price >= ?'; params.push(minPrice); }
    if (!isNaN(maxPrice)) { whereSql += ' AND products.price <= ?'; params.push(maxPrice); }
    if (selectedBrand) { whereSql += ' AND products.brand = ?'; params.push(selectedBrand); }
    if (inStockOnly) { whereSql += ' AND products.stock > 0'; }
    if (onDiscount) { whereSql += ' AND products.compare_at_price IS NOT NULL AND products.compare_at_price > products.price'; }

    // Rating is an aggregate (AVG over the joined reviews), so it
    // filters in HAVING after the GROUP BY, not in WHERE.
    let havingSql = '';
    const havingParams = [];
    if (minRatingFilter !== null) {
      havingSql = ' HAVING COALESCE(AVG(reviews.rating), 0) >= ?';
      havingParams.push(minRatingFilter);
    }

    // Brand select-er option: catalogue-e asol-e jeshob brand ache
    // (visible product theke) — kokhono banano brand noy.
    let brands = [];
    try {
      const [brows] = await db.query(
        `SELECT DISTINCT brand FROM products WHERE brand IS NOT NULL AND TRIM(brand) != '' AND ${VISIBLE_PRODUCT_SQL} ORDER BY brand ASC`);
      brands = brows.map((r) => r.brand);
    } catch (e) { brands = []; }

    // C2 typo-tolerant search: exact LIKE age, ager motoi. Exact
    // 3-er kom result dilei fuzzy fallback (lib/discovery.js —
    // Damerau-Levenshtein, name/tags/brand shobdo-r upore), ar
    // "Did you mean" correction-tao eki catalogue theke. Fuzzy
    // match-gulo exact-er PORE bose, exact-er bodle noy; search
    // thakle final listing-ta id-set diye chole, tai filter /
    // sort / pagination-er satheo thik moto compose kore.
    let didYouMean = null;
    let fuzzyApplied = false;
    if (search) {
      const [exactRows] = await db.query(
        `SELECT id FROM products WHERE ${VISIBLE_PRODUCT_SQL} AND (products.name LIKE ? OR products.tags LIKE ? OR products.brand LIKE ?)`,
        [`%${search}%`, `%${search}%`, `%${search}%`]
      );
      const exactIds = exactRows.map((r) => r.id);
      let searchIds = exactIds;
      // Catalogue (id/name/tags/brand) — fuzzy + did-you-mean, dujonei
      // eki chhoto list theke; 5 product-er scale-e etai jothesto.
      let catalogue = [];
      try {
        const [crows] = await db.query(
          `SELECT id, name, tags, brand FROM products WHERE ${VISIBLE_PRODUCT_SQL}`);
        catalogue = crows;
      } catch (e) { catalogue = []; }
      if (exactIds.length < disc.EXACT_RESULTS_TO_TRUST) {
        const fuzzyIds = disc.fuzzySearchProducts(search, catalogue)
          .map((m) => m.id).filter((id) => !exactIds.includes(id));
        if (fuzzyIds.length > 0) {
          searchIds = exactIds.concat(fuzzyIds);
          fuzzyApplied = exactIds.length === 0;
        }
      }
      // "Did you mean" PROTTEK search-e hisab hoy, shudhu fuzzy
      // khetre noy: "wach" substring hisebe watch-gulo emnitei pay
      // (exact 3-ta), tobu shopper pray nishchoi "watch"-i
      // likhte cheyechhilo — suggestion-ta tokhono kaje lage.
      // Exact shobdo correction-e null ase (kono line dekhay na).
      didYouMean = disc.didYouMean(search, catalogue);
      if (searchIds.length === 0) {
        // Kichui mile ni — na exact, na fuzzy: khali list, kono
        // suggestion-o noy (vul suggestion dekhano hobe na).
        whereSql += ' AND 1=0';
      } else {
        whereSql += ` AND products.id IN (${searchIds.map(() => '?').join(',')})`;
        params.push(...searchIds);
      }
    }

    // Sort option অনুযায়ী ORDER BY বদলানো
    let orderSql = ' ORDER BY products.created_at DESC'; // newest (default)
    if (sort === 'price_low') {
      orderSql = ' ORDER BY products.price ASC';
    } else if (sort === 'price_high') {
      orderSql = ' ORDER BY products.price DESC';
    } else if (sort === 'popular') {
      orderSql = ' ORDER BY review_count DESC, products.created_at DESC';
    }

    // C4 server-side pagination, page size 12: age total gona hoy
    // (GROUP BY + HAVING-er jonno subquery-te count), tarpor page
    // clamp kore LIMIT/OFFSET diye sudhu oi page-er row ase.
    const [[countRow]] = await db.query(
      `SELECT COUNT(*) AS total FROM (SELECT products.id ${FROM_SQL}${whereSql} GROUP BY products.id${havingSql}) AS counted`,
      [...params, ...havingParams]
    );
    const totalProducts = Number((countRow && countRow.total) || 0);
    const totalPages = disc.totalPagesFor(totalProducts, disc.PAGE_SIZE);
    const page = disc.clampPage(requestedPage, totalPages);
    const offset = (page - 1) * disc.PAGE_SIZE;

    const [products] = await db.query(
      `SELECT products.*,
                 COUNT(reviews.id) AS review_count,
                 AVG(reviews.rating) AS avg_rating
               ${FROM_SQL}${whereSql} GROUP BY products.id${havingSql}${orderSql} LIMIT ? OFFSET ?`,
      [...params, ...havingParams, disc.PAGE_SIZE, offset]
    );

    // Load More / linkable page URL: bortoman filter+search+sort
    // query dhore rakha hoy, shudhu page bodlay.
    const nextPageUrl = disc.shopPageUrl(req.query, page + 1);
    const hasMore = page < totalPages;
    const hasActiveFilters = Boolean(selectedBrand || minRatingFilter !== null || inStockOnly || onDiscount || !isNaN(minPrice) || !isNaN(maxPrice));
    const clearFiltersUrl = disc.shopPageUrl(req.query, 1, disc.FACET_KEYS);
    // Kon product-e variant/option ache — oigulote homepage theke direct
    // "Add to Cart" na diye "Choose option" dekhano hobe
    let variantProductIds = new Set(), optionProductIds = new Set();
    try {
      const [vrows] = await db.query('SELECT DISTINCT product_id FROM product_variants');
      const [orows] = await db.query('SELECT DISTINCT product_id FROM product_options');
      variantProductIds = new Set(vrows.map(r => r.product_id));
      optionProductIds = new Set(orows.map(r => r.product_id));
    } catch (e) {}

    // Recently Viewed: purono saved item-e (PR #69-er age save kora)
    // stock + hasOptions flag nei — tai server theke shob visible
    // product-er id -> { stock, hasOptions } map pathano hoy, jate
    // purono item-eo thik button (Add to Cart / Choose Option /
    // kichu na) dekhano jay. `products` filter kora thakte pare
    // (category/search), tai map-er jonno alada query.
    let recentlyViewedMap = {};
    try {
      const [allRows] = await db.query(`SELECT id, stock, free_shipping FROM products WHERE ${VISIBLE_PRODUCT_SQL}`);
      recentlyViewedMap = Object.fromEntries(allRows.map((r) => [r.id, { stock: r.stock, hasOptions: variantProductIds.has(r.id) || optionProductIds.has(r.id), freeDelivery: !!r.free_shipping }]));
    } catch (e) { recentlyViewedMap = {}; }

    // Best sellers: shobcheye beshi bikri hoya product (homepage hero-r niche).
    // Paginated listing-er porer page-e (C4) Best Sellers dekhano
    // hoy na — page 2+ sudhu oi page-er product list (hero
    // section-ta ager motoi thake).
    let bestSellers = [];
    if (!categoryId && !search && page === 1) {
      try {
        const [rows] = await db.query(
          `SELECT products.*, COALESCE(SUM(order_items.quantity), 0) AS sold
           FROM products LEFT JOIN order_items ON order_items.product_id = products.id
           WHERE products.stock > 0 AND ${VISIBLE_PRODUCT_SQL}
           GROUP BY products.id ORDER BY sold DESC, products.created_at DESC LIMIT 4`);
        bestSellers = rows;
      } catch (e) { bestSellers = []; }
    }

    // Hero banner-er product: Admin > Settings theke jeta beche deya, na thakle Best Seller
    let heroProduct = (typeof bestSellers !== 'undefined' && bestSellers.length) ? bestSellers[0] : null;
    try {
      const [[heroRow]] = await db.query("SELECT setting_value FROM settings WHERE setting_key = 'hero_product_id'");
      const heroId = heroRow ? parseInt(heroRow.setting_value, 10) : NaN;
      if (!isNaN(heroId)) {
        const [[hp]] = await db.query('SELECT * FROM products WHERE id = ?', [heroId]);
        if (hp) heroProduct = hp;
      }
    } catch (e) {}
    let banners = [];
    try {
      const [bannerRows] = await db.query("SELECT * FROM banners WHERE is_active = 1 ORDER BY sort_order ASC, id DESC");
      banners = bannerRows;
    } catch (e) { banners = []; }
    // I11 (feat/admin-ops): active flash offers (expired ones are
    // filtered out by getActiveFlashOffers — the normal price returns
    // automatically). I10: log the search term for Analytics.
    const flashOffers = await ops.getActiveFlashOffers(db);
    if (search) {
      try { await ops.logSearchTerm(db, search, viewerSessionKey(req), req.session.userId || null, totalProducts); } catch (e) { /* never break search */ }
    }
    // Card hover-e 2nd chobi (feat/animations-delight, A5): main grid
    // + Best Sellers — ektai map, du jaygatei use hoy.
    const secondImages = await firstGalleryImages();
    // Card-er delivery badge (feat/cart-buying, B4): Free Delivery
    // na Delivery Charge — zone charge-gulo settings theke ase.
    const deliveryCharges = await getDeliveryCharges();
    const indexLocals = {
      banners,
      flashOffers,
      flashOfferByProduct: Object.fromEntries(flashOffers.map((o) => [o.product_id, o])),
      secondImages,
      deliveryCharges,
      heroProduct,
      variantProductIds: [...variantProductIds],
      optionProductIds: [...optionProductIds],
      recentlyViewedMap,
      minPrice: isNaN(minPrice) ? '' : minPrice,
      maxPrice: isNaN(maxPrice) ? '' : maxPrice,
      bestSellers,
      // C1–C4 (feat/discovery-search): filter state + suggestion +
      // pagination — view shobgulo typeof-guard diye pore, jate
      // purono direct render-e (test) egulo na thakleo na vange.
      brands,
      selectedBrand,
      minRating: minRatingFilter,
      inStockOnly,
      onDiscount,
      didYouMean,
      fuzzyApplied,
      hasActiveFilters,
      clearFiltersUrl,
      pagination: { page, totalPages, total: totalProducts, hasMore, nextPageUrl },
      pageTitle: search
        ? `Search: ${search} - Goince`
        : (selected ? (selected.meta_title || `${selected.name} - Goince`) : 'Goince - Online Shop | Cash on Delivery in Bangladesh'),
      // fix/delivery-days-follow-setting: the meta description days
      // come from the Delivery settings (via the per-request locals
      // in server.js) — a category with its own meta description
      // still wins, as before.
      metaDescription: search
        ? `Goince — online shop in Bangladesh. Cash on Delivery, delivery in ${(res.locals.deliveryDaysShort || '1–2 days inside Dhaka, 3–5 days outside Dhaka')}.`
        : (selected ? (selected.meta_description || selected.description || `Goince — online shop in Bangladesh. Cash on Delivery, delivery in ${(res.locals.deliveryDaysShort || '1–2 days inside Dhaka, 3–5 days outside Dhaka')}.`) : `Goince — online shop in Bangladesh. Cash on Delivery, delivery in ${(res.locals.deliveryDaysShort || '1–2 days inside Dhaka, 3–5 days outside Dhaka')}.`),
      products,
      categories,
      mainCategories,
      displayCategories,
      subCategories,
      selectedCategory: categoryId,
      selectedCategoryObj: selected,
      breadcrumb,
      isSeasonalCategory,
      selectedAudience,
      search,
      sort,
      siteName: 'Goince'
    };
    // C4 AJAX "Load more" (PR #80-er cart AJAX-er motoi pattern):
    // XHR hole puro page noy — sudhu oi page-er card-gulor HTML
    // (grid-er marker comment dutor majher ongsho) + next-page
    // info JSON-e jay, jate public/js/load-more.js page reload
    // charai card append korte pare. Marker na mille 500 — vul
    // HTML chupchap pathano hobe na. ejs.renderFile-e res.locals
    // (siteSettings, menu, csrfToken, ...) nije theke ase na, tai
    // res.render-er motoi merge kore deya hoy.
    if (req.xhr) {
      try {
        const fullHtml = await ejs.renderFile(
          path.join(__dirname, '..', 'views', 'index.ejs'),
          { ...res.locals, ...indexLocals }
        );
        const startMarker = '<!-- grid-items-start -->';
        const endMarker = '<!-- grid-items-end -->';
        const start = fullHtml.indexOf(startMarker);
        const end = fullHtml.indexOf(endMarker);
        if (start < 0 || end < 0 || end <= start) throw new Error('product grid markers missing');
        const html = fullHtml.slice(start + startMarker.length, end);
        return res.json({ ok: true, html, hasMore, page, totalPages, total: totalProducts, nextPageUrl });
      } catch (e) {
        console.error('Load-more render failed:', e);
        return res.status(500).json({ ok: false, error: 'Could not load more products.' });
      }
    }
    res.render('index', indexLocals);
  } catch (err) {
    console.error(err);
    res.status(500).send('Something went wrong loading the homepage.');
  }
});

// ---------- PRODUCT DETAILS PAGE (with reviews) ----------
router.get('/product/:id', async (req, res) => {
  try {
    // /product/3 (id) and /product/binbond-watch (slug) both work
    const idOrSlug = req.params.id;
    const [rows] = await db.query(
      'SELECT * FROM products WHERE id = ? OR slug = ?',
      [isNaN(parseInt(idOrSlug, 10)) ? 0 : parseInt(idOrSlug, 10), idOrSlug]
    );
    if (rows.length === 0) return res.status(404).send('Product not found');
    const product = rows[0];
    // Draft or not-yet-scheduled products are hidden from customers
    if ((product.status && product.status !== 'published') ||
        (product.scheduled_at && new Date(product.scheduled_at) > new Date())) {
      return res.status(404).send('Product not found');
    }

    const [reviews] = await db.query(
      `SELECT reviews.*, users.name AS user_name FROM reviews
       JOIN users ON reviews.user_id = users.id
       WHERE product_id = ? AND reviews.status = 'approved' ORDER BY reviews.created_at DESC`,
      [req.params.id]
    );
    const [[avgRow]] = await db.query(
      'SELECT AVG(rating) AS avgRating, COUNT(*) AS reviewCount FROM reviews WHERE product_id = ? AND status = \'approved\'',
      [req.params.id]
    );

    // Gallery images (main image chara extra chobi)
    const [galleryImages] = await db.query('SELECT * FROM product_images WHERE product_id = ?', [req.params.id]);

    // Options (Color/Size/Weight — apni nijei label ঠিক korte parben) — thakle
    // product page e selector dekhabo
    const [options] = await db.query('SELECT * FROM product_options WHERE product_id = ? ORDER BY sort_order, id', [req.params.id]);
    const optionLabel = options.length > 0 ? options[0].option_label : null;

    // Variants (Size/Color combination) — thakle product page e selector dekhabo
    const [variantRows] = await db.query('SELECT * FROM product_variants WHERE product_id = ?', [req.params.id]);
    let variants = [];
    if (variantRows.length > 0) {
      const [variantAttrs] = await db.query(
        `SELECT pva.variant_id, av.id AS value_id, av.value, a.id AS attribute_id, a.name AS attribute_name
         FROM product_variant_attributes pva
         JOIN attribute_values av ON pva.attribute_value_id = av.id
         JOIN attributes a ON av.attribute_id = a.id
         WHERE pva.variant_id IN (${variantRows.map(() => '?').join(',')})`,
        variantRows.map(v => v.id)
      );
      variants = variantRows.map(v => ({
        id: v.id,
        sku: v.sku,
        price: v.price !== null ? Number(v.price) : Number(product.price),
        compare_at_price: v.compare_at_price !== null && v.compare_at_price !== undefined ? Number(v.compare_at_price) : null,
        image: v.image || null,
        stock: v.stock,
        attrs: variantAttrs.filter(va => va.variant_id === v.id),
        label: variantAttrs.filter(va => va.variant_id === v.id).map(va => `${va.attribute_name}: ${va.value}`).join(', ')
      }));
    }
    // Product-e ki ki Attribute (jemon Size, Color) use hoyeche shegulo alada kore ber kora,
    // jate dropdown selector banano jay
    const attributeMap = {};
    variants.forEach(v => {
      v.attrs.forEach(a => {
        if (!attributeMap[a.attribute_id]) attributeMap[a.attribute_id] = { id: a.attribute_id, name: a.attribute_name, values: new Map() };
        attributeMap[a.attribute_id].values.set(a.value_id, a.value);
      });
    });
    const variantAttributes = Object.values(attributeMap).map(a => ({
      id: a.id, name: a.name,
      values: Array.from(a.values.entries()).map(([id, value]) => ({ id, value }))
    }));

    // Specifications text ke line-by-line "Key: Value" theke array e convert kora
    let specs = [];
    if (product.specifications) {
      specs = product.specifications.split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0)
        .map(line => {
          const idx = line.indexOf(':');
          return idx > -1
            ? { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() }
            : { key: line, value: '' };
        });
    }

    // Discount percent calculate kora (compare_at_price thakle)
    let discountPercent = null;
    if (product.compare_at_price && product.compare_at_price > product.price) {
      discountPercent = Math.round((1 - product.price / product.compare_at_price) * 100);
    }

    // Related products: Admin-er beche deya gulo age, tarpor eki category theke
    let related = [];
    let adminRelated = [];
    try {
      const [chosen] = await db.query(
        `SELECT p.* FROM related_products rp JOIN products p ON p.id = rp.related_id
         WHERE rp.product_id = ? AND ${VISIBLE_PRODUCT_SQL.replace(/products\./g, 'p.')}`,
        [product.id]
      );
      related = chosen;
      // D2 bundle box: SUDHU admin-er beche deya related product
      // (related_products table) — category theke auto-bhora gulo
      // bundle-e dhoke na, donal nije jader complement hisebe
      // bechechen tarai ase.
      adminRelated = chosen.slice();
    } catch (e) { related = []; }
    if (related.length < 4 && product.category_id) {
      const [relRows] = await db.query(
        'SELECT * FROM products WHERE category_id = ? AND id != ? LIMIT 4',
        [product.category_id, product.id]
      );
      const seen = new Set(related.map(r => r.id));
      related = related.concat(relRows.filter(r => !seen.has(r.id))).slice(0, 4);
    }

    const deliveryCharges = await getDeliveryCharges();

    // I11 (feat/admin-ops): active flash offer for this product, if
    // any — the shop shows the offer price + a live countdown, and
    // Add to Cart uses the offer price (see /cart/add/:id).
    const flashOffer = await ops.getFlashOfferForProduct(db, product.id);
    const flashPrice = flashOffer ? ops.offerPrice(flashOffer, product.price) : null;

    // ---------- PRODUCT-PAGE BATCH (feat/product-page, PR #83) ----------
    // D1 — product video (Admin > Products > Edit-er video field,
    // product_videos table, PR #7): thakle gallery-te player ase,
    // na thakle kichui bodlay na. Video file ekhane upload kora
    // hoy na — donal-ke ashol phone-e tola video upload korte hobe.
    // (Admin upload multer-er public/uploads-e rakhe, tai /uploads/.)
    let productVideo = null;
    try {
      const [vrows] = await db.query(
        'SELECT filename FROM product_videos WHERE product_id = ? ORDER BY created_at DESC LIMIT 1',
        [product.id]
      );
      if (vrows.length) productVideo = vrows[0].filename;
    } catch (e) { productVideo = null; }

    // D2 — "Frequently bought together": admin-er beche deya
    // related (max 3), shudhu jegulo stock-e ache AR variant/option
    // nei — "Add all to cart"-e variant bechha lage, tai variant
    // product bundle-e dhoke na. Kono admin-related na thakle
    // bundle box-ta ekebarei dekhabe na (khali box noy).
    let bundleProducts = [];
    try {
      const inStock = adminRelated.filter((r) => r.stock > 0).slice(0, 3);
      if (inStock.length > 0) {
        const ids = inStock.map((r) => r.id);
        const inList = `(${ids.map(() => '?').join(',')})`;
        const [vrows] = await db.query(`SELECT DISTINCT product_id FROM product_variants WHERE product_id IN ${inList}`, ids);
        const [orows] = await db.query(`SELECT DISTINCT product_id FROM product_options WHERE product_id IN ${inList}`, ids);
        const withChoices = new Set([...vrows.map((r) => r.product_id), ...orows.map((r) => r.product_id)]);
        bundleProducts = inStock.filter((r) => !withChoices.has(r.id));
      }
    } catch (e) { bundleProducts = []; }

    // G5 — "X sold": ashol order count (order_items). 0 hole view-e
    // kichu dekhabe na — kokhono banano count noy.
    let soldCount = 0;
    try {
      const [[srow]] = await db.query(
        'SELECT COALESCE(SUM(quantity), 0) AS sold FROM order_items WHERE product_id = ?',
        [product.id]
      );
      soldCount = Number(srow.sold) || 0;
    } catch (e) { soldCount = 0; }
    const soldLine = pp.soldDisplay(soldCount);
    // D8 — honest low-stock bar: sold / (sold + remaining), ashol
    // number diye. Stock plentiful hole null (bar dekhabe na).
    const stockBar = pp.lowStockBar(soldCount, product.stock, product.low_stock_threshold);

    // D5 — size guide (FIX PR #84): variant attribute Size thakle
    // to botei, Size OPTION (product_options, option_label "Size")
    // thakleo dekhabe — A.T.Z (/product/7)-er S/M/L/XL option-e
    // ase, variant-e noy, tai age guide-ta lukiye thakto.
    const showSizeGuide = pp.hasSizeChoice(variantAttributes, options, optionLabel);

    // D3 — review photos + helpful votes + verified-buyer badge.
    // Photo: review_photos table; helpful: count + ei visitor
    // age vote diyechhe kina; verified: ei product-ta sotti
    // kinechhe kina (orders + order_items diye jachai — kokhono
    // dhore neoa hoy na).
    let reviewPhotos = {};
    let helpfulCounts = {};
    let votedReviewIds = [];
    let verifiedBuyerIds = [];
    if (reviews.length > 0) {
      const rids = reviews.map((r) => r.id);
      const inRids = `(${rids.map(() => '?').join(',')})`;
      try {
        const [prows] = await db.query(`SELECT review_id, filename FROM review_photos WHERE review_id IN ${inRids}`, rids);
        prows.forEach((p) => { (reviewPhotos[p.review_id] = reviewPhotos[p.review_id] || []).push(p.filename); });
      } catch (e) {}
      try {
        const [hrows] = await db.query(`SELECT review_id, COUNT(*) AS c FROM review_helpful_votes WHERE review_id IN ${inRids} GROUP BY review_id`, rids);
        hrows.forEach((h) => { helpfulCounts[h.review_id] = Number(h.c) || 0; });
      } catch (e) {}
      try {
        const sessionKey = viewerSessionKey(req);
        const [vrows] = await db.query(
          `SELECT review_id FROM review_helpful_votes WHERE review_id IN ${inRids} AND (user_id = ? OR session_key = ?)`,
          [...rids, req.session.userId || null, sessionKey]
        );
        votedReviewIds = vrows.map((v) => v.review_id);
      } catch (e) {}
      try {
        const uids = [...new Set(reviews.map((r) => r.user_id))];
        const [brows] = await db.query(
          `SELECT DISTINCT o.user_id FROM orders o JOIN order_items oi ON oi.order_id = o.id
           WHERE oi.product_id = ? AND o.user_id IN (${uids.map(() => '?').join(',')})`,
          [product.id, ...uids]
        );
        verifiedBuyerIds = brows.map((b) => b.user_id);
      } catch (e) {}
    }

    // D4 — Q&A: shudhu admin-er uttor deoa proshno-guloi public-e
    // dekhabe (status='answered'); uttor na deoa proshno admin-er
    // kachhe pending thake, shop-e othe na.
    let answeredQuestions = [];
    try {
      const [qrows] = await db.query(
        `SELECT asker_name, question, answer, answered_at FROM product_questions
         WHERE product_id = ? AND status = 'answered' AND answer IS NOT NULL
         ORDER BY answered_at DESC`,
        [product.id]
      );
      answeredQuestions = qrows;
    } catch (e) { answeredQuestions = []; }

    // D7 — delivery-date estimate: customer-er bechha zone
    // (?zone=inside_dhaka/outside_dhaka, session-e mone rakha),
    // na bechhle Dhaka (inside) default.
    // (fix/product-delivery-controls): the day windows + cut-off
    // hour + which delivery-box lines show come from Admin >
    // Settings > Delivery ("Product Page Delivery Info"),
    // lib/product-delivery-settings.js — the defaults are today's
    // live values (1–2 / 3–5 days, 5pm cut-off, all lines shown),
    // so nothing changes until donal changes a setting. Picker
    // hidden → the inside-Dhaka zone is forced, so ?zone= or a
    // saved session zone can never pick a zone whose line is hidden.
    const zoneParam = String(req.query.zone || '');
    if (zoneParam === 'inside_dhaka' || zoneParam === 'outside_dhaka') req.session.deliveryZone = zoneParam;
    let deliveryZone = req.session.deliveryZone === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka';
    const productDeliverySettings = await pd.getProductDeliverySettings(db);
    const productDelivery = pd.viewModel(productDeliverySettings);
    if (!productDelivery.showPicker) deliveryZone = 'inside_dhaka';
    const deliveryEstimate = pp.deliveryEstimate(deliveryZone, new Date(), pd.deliveryConfig(productDeliverySettings));

    // G1 — REAL live viewers: ei page load-e session-ta record
    // kora hoy (product_views), tarpor goto 5 minute-e kotogulo
    // alada session ei product dekhchhe gona hoy. 10 minute-er
    // purono row muche fela hoy. Table na thakle / query fail
    // hole page kokhono vangbe na — viewer line shudhu dekhabe na.
    let viewerLine = null;
    try {
      const sessionKey = viewerSessionKey(req);
      await db.query(
        'INSERT INTO product_views (product_id, session_key, viewed_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE viewed_at = NOW()',
        [product.id, sessionKey]
      );
      // C3 (feat/discovery-search): "Customers also viewed"-er jonno
      // view-ta STHAYI vabeo rakha hoy (product_view_history) —
      // product_views-er row 10 minute por muche jay (live-viewer
      // cleanup), tai sudhu ota diye co-viewed kokhono pawa jeto
      // na. Table na thakle (purono deploy) insert-ta shudhu
      // catch-e pore — page kokhono vangbe na.
      try {
        await db.query(
          'INSERT INTO product_view_history (product_id, session_key, viewed_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE viewed_at = NOW()',
          [product.id, sessionKey]
        );
      } catch (e) {}
      await db.query('DELETE FROM product_views WHERE viewed_at < NOW() - INTERVAL 10 MINUTE');
      const [[vrow]] = await db.query(
        'SELECT COUNT(DISTINCT session_key) AS c FROM product_views WHERE product_id = ? AND viewed_at >= NOW() - INTERVAL 5 MINUTE',
        [product.id]
      );
      viewerLine = pp.viewerDisplay(Number(vrow.c) || 0);
    } catch (e) { viewerLine = null; }

    // G2 — recent-purchase popup: SUDHU ashol order theke (goto
    // 7 din, ei product-ta kena). Naam-er prothom ongsho +
    // delivery zone + ashol time-ago — kokhono banano order noy.
    // Kono recent order na thakle kichu dekhabe na.
    let recentPurchase = null;
    try {
      const [orows] = await db.query(
        `SELECT o.customer_name, o.delivery_zone, o.created_at, oi.product_name
         FROM orders o JOIN order_items oi ON oi.order_id = o.id
         WHERE oi.product_id = ? AND o.created_at >= NOW() - INTERVAL 7 DAY
           AND (o.status IS NULL OR o.status NOT IN ('Cancelled', 'cancelled'))
         ORDER BY o.created_at DESC LIMIT 1`,
        [product.id]
      );
      if (orows.length) recentPurchase = pp.recentPurchaseLine(orows[0], new Date());
    } catch (e) { recentPurchase = null; }

    // C3 (feat/discovery-search) — "Customers also viewed": ei
    // product-ta jara dekhechhe, tara ar ki ki dekhechhe — ashol
    // view history (product_view_history) theke, co-view count
    // onujayi sajano, max 4. Nijer product-ta baad (pv2 != ?),
    // shudhu visible product, kono co-view na thakle khali list —
    // view tokhon section-ta ekebarei dekhabe na (kokhono banano
    // product / banano count noy).
    let alsoViewed = [];
    try {
      const [avRows] = await db.query(
        `SELECT p.*, COUNT(*) AS coview_count
         FROM product_view_history pv2
         JOIN product_view_history pv1 ON pv1.session_key = pv2.session_key
         JOIN products p ON p.id = pv2.product_id
         WHERE pv1.product_id = ? AND pv2.product_id != ? AND ${VISIBLE_PRODUCT_SQL.replace(/products\./g, 'p.')}
         GROUP BY p.id ORDER BY coview_count DESC, p.created_at DESC LIMIT 4`,
        [product.id, product.id]
      );
      alsoViewed = avRows;
    } catch (e) { alsoViewed = []; }

    // Related-er 2nd chobi (feat/animations-delight, A5): shudhu
    // Related product gulor prothom gallery chobi.
    const secondImages = await firstGalleryImages(related.map(r => r.id).concat(alsoViewed.map(r => r.id)));

    // Long Description: stored HTML (sanitized, from the rich-text
    // editor) renders as-is; an old Markdown description still goes
    // through marked exactly as before (fix/product-rich-text-editor).
    const descriptionHtml = richText.renderDescriptionHtml(product.description);

    res.render('product', {
      notify: req.query.notify || null,
      pageTitle: product.meta_title || `${product.name} - Goince`,
      metaDescription: richText.stripTags(product.meta_description || product.short_description || product.name).slice(0, 160),
      product,
      // Short Description (fix/product-rich-text-editor): the product
      // page shows the formatted version (inline bold/italic/links);
      // the value was sanitized on save, so it is safe to render
      // unescaped here. Card/list renderings use the plain version.
      shortDescriptionHtml: richText.sanitizeShortDescription(product.short_description || ''),
      productVideo,
      bundleProducts,
      reviewPhotos,
      helpfulCounts,
      votedReviewIds,
      verifiedBuyerIds,
      answeredQuestions,
      questionPending: req.query.question === 'pending',
      recentPurchase,
      viewerLine,
      deliveryZone,
      deliveryEstimate,
      // (fix/product-delivery-controls): the delivery box the view
      // renders from — show/hide flags, the settings-driven
      // estimated-delivery line (the product's own delivery_time
      // still wins when the admin set one on Add / Edit Product)
      // and the picker labels, which always match the day settings.
      productDelivery,
      estimatedDeliveryText: pd.estimatedDeliveryText(productDeliverySettings, product.delivery_time),
      deliveryWindowLabels: pd.deliveryWindowLabels(productDeliverySettings),
      // fix/delivery-days-follow-setting: the FAQ answer ("How long
      // does delivery take?") reads these two — the settings text
      // and the cut-off hour label — so it can never disagree with
      // the delivery box above it.
      deliveryDaysText: pd.deliveryDaysText(productDeliverySettings),
      deliveryCutoffLabel: pd.cutoffLabel(productDeliverySettings),
      stockBar,
      soldLine,
      showSizeGuide,
      galleryImages,
      options,
      optionLabel,
      variants,
      variantAttributes,
      specs,
      discountPercent,
      related,
      alsoViewed,
      secondImages,
      reviews,
      avgRating: avgRow.avgRating ? parseFloat(avgRow.avgRating).toFixed(1) : null,
      reviewCount: avgRow.reviewCount,
      reviewPending: req.query.review === 'pending',
      deliveryCharge: deliveryCharges.inside_dhaka,
      deliveryChargeOutside: deliveryCharges.outside_dhaka,
      descriptionHtml,
      flashOffer: flashOffer || null,
      flashPrice,
      // E6 (feat/payments-messaging): express checkout button-er
      // jonno — gateway configure na thakle view button-ta
      // dekhabe na.
      gateway: await getGatewayConfig(),
      siteName: 'Goince'
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Something went wrong loading the product.');
  }
});

// ---------- SUBMIT A REVIEW (login required) ----------
// D3 (feat/product-page): review-er sathe ekta photo-o deoa jay.
// Multipart form bole action URL-e ?_csrf= thaktei hobe (lib/csrf.js
// — multipart body route-er age pora jay na); photo upload.single +
// convertToWebP diye /uploads-e WebP hisebe jay, review_photos
// table-e filename save hoy. Photo na dile ager motoi shudhu text
// review joma hoy. Review age-r motoi 'pending' — admin approve
// na korle shop-e dekhabe na.
router.post('/product/:id/review', upload.single('review_photo'), upload.convertToWebP, async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  try {
    const { rating, comment } = req.body;
    const [result] = await db.query(
      'INSERT INTO reviews (product_id, user_id, rating, comment, status) VALUES (?, ?, ?, ?, \'pending\')',
      [req.params.id, req.session.userId, rating, comment]
    );
    if (req.file) {
      try {
        await db.query(
          'INSERT INTO review_photos (review_id, filename) VALUES (?, ?)',
          [result.insertId, req.file.filename]
        );
      } catch (e) { /* photo row na bosleo review-ta thakbe */ }
    }
    res.redirect('/product/' + req.params.id + '?review=pending');
  } catch (err) {
    console.error(err);
    res.status(500).send('There was a problem submitting your review. Please try again.');
  }
});

// ---------- REVIEW "HELPFUL" VOTE (D3, feat/product-page) ----------
// Ekjon customer/guest ekta review-ke ekbar-i helpful bolte pare —
// toggle: age vote diye thakle tule neoa hoy. Login kora thakle
// user_id diye, guest hole session key diye chena hoy; DB-r UNIQUE
// key dutoi (review_id, user_id) / (review_id, session_key) ei
// niyom-ta jore diye rakhe. CSRF: JSON fetch x-csrf-token header-e
// token pathay (lib/csrf.js seta mane). Uttor: { ok, helpful, count }.
router.post('/product/review/:reviewId/helpful', async (req, res) => {
  try {
    const reviewId = parseInt(req.params.reviewId, 10);
    if (!reviewId) return res.status(404).json({ ok: false, error: 'Review not found.' });
    const [[rv]] = await db.query('SELECT id FROM reviews WHERE id = ?', [reviewId]);
    if (!rv) return res.status(404).json({ ok: false, error: 'Review not found.' });
    const userId = req.session.userId || null;
    const sessionKey = viewerSessionKey(req);
    const [existing] = await db.query(
      'SELECT id FROM review_helpful_votes WHERE review_id = ? AND (user_id = ? OR session_key = ?)',
      [reviewId, userId, sessionKey]
    );
    let voted;
    if (existing.length > 0) {
      await db.query('DELETE FROM review_helpful_votes WHERE id = ?', [existing[0].id]);
      voted = false;
    } else {
      try {
        await db.query(
          'INSERT INTO review_helpful_votes (review_id, user_id, session_key) VALUES (?, ?, ?)',
          [reviewId, userId, sessionKey]
        );
      } catch (e) {
        // Race-e duibar click hole UNIQUE key badha dey — tokhon
        // vote-ta agei boshe geche bole dhora hoy.
        if (!/Duplicate entry/.test(String(e && e.message))) throw e;
      }
      voted = true;
    }
    const [[{ count }]] = await db.query(
      'SELECT COUNT(*) AS count FROM review_helpful_votes WHERE review_id = ?',
      [reviewId]
    );
    res.json({ ok: true, helpful: voted, count: Number(count) || 0 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Could not save your vote. Please try again.' });
  }
});

// ---------- ASK A PRODUCT QUESTION (D4, feat/product-page) ----------
// Shopper proshno kore — 'pending' hisebe joma hoy, shop-e othe na.
// Shudhu admin uttor dile (Admin > Reviews > Product Q&A) tobei
// public-e dekhabe. Login lage (review-er motoi — spam atkate).
router.post('/product/:id/question', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  try {
    const question = String(req.body.question || '').trim();
    if (!question) return res.redirect('/product/' + req.params.id);
    const [prows] = await db.query(
      'SELECT id FROM products WHERE id = ? OR slug = ?',
      [isNaN(parseInt(req.params.id, 10)) ? 0 : parseInt(req.params.id, 10), req.params.id]
    );
    if (prows.length === 0) return res.status(404).send('Product not found');
    const [[u]] = await db.query('SELECT name FROM users WHERE id = ?', [req.session.userId]);
    await db.query(
      'INSERT INTO product_questions (product_id, user_id, asker_name, question, status) VALUES (?, ?, ?, ?, \'pending\')',
      [prows[0].id, req.session.userId, (u && u.name) || 'Customer', question.slice(0, 1000)]
    );
    res.redirect('/product/' + prows[0].id + '?question=pending');
  } catch (err) {
    console.error(err);
    res.status(500).send('There was a problem submitting your question. Please try again.');
  }
});

// ---------- NOTIFY ME (stock asle janano) ----------
// F2 (feat/retention): email-o deoa jay — stock firle email-e janano
// hoy (phone-only purono row-gulo ager motoi thake; SMS batch 9).
router.post('/product/:id/notify-me', async (req, res) => {
  const phone = normalizeBdPhone(req.body.phone || '');
  if (!isValidBdPhone(req.body.phone || '')) {
    return res.redirect('/product/' + req.params.id + '?notify=invalid');
  }
  const email = String(req.body.email || '').trim().toLowerCase();
  const emailOk = !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  if (!emailOk) return res.redirect('/product/' + req.params.id + '?notify=invalid');
  try {
    const [[p]] = await db.query('SELECT id, stock FROM products WHERE id = ?', [req.params.id]);
    if (!p) return res.status(404).send('Product not found');
    if (p.stock > 0) return res.redirect('/product/' + req.params.id);
    await db.query(
      'INSERT INTO stock_alerts (product_id, phone, email) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM stock_alerts WHERE product_id = ? AND phone = ? AND notified = 0)',
      [req.params.id, phone, email || null, req.params.id, phone]
    );
    res.redirect('/product/' + req.params.id + '?notify=ok');
  } catch (e) {
    res.redirect('/product/' + req.params.id + '?notify=error');
  }
});

// ---------- ADD TO CART ----------
// Mini-cart drawer-er JSON uttor (feat/cart-buying, B5): POST
// /cart/add/:id (PR #80), /cart/update/:cartKey ar
// /cart/remove/:cartKey — tintei AJAX hole eki akarer uttor dey:
// { ok, cartCount, subtotal, drawerHtml }. Drawer HTML-ta eki
// shared partial (views/partials/mini-cart-content.ejs) theke ase,
// tai add/stepper/remove-er pore drawer-e sob somoy TAZA cart
// dekhay — delivery line-soho (partial-ta cart item-er
// freeDelivery flag theke bojhe sob item free kina; charge-gulo
// settings theke ase, hardcode noy).
async function miniCartPayload(req, res) {
  const cart = req.session.cart || [];
  const cartCount = cart.reduce((s, it) => s + it.quantity, 0);
  const subtotal = cart.reduce((s, it) => s + (Number(it.price) || 0) * it.quantity, 0);
  const charges = await getDeliveryCharges();
  const drawerHtml = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'partials', 'mini-cart-content.ejs'),
    { miniCart: cart, miniCartSubtotal: subtotal, cartCount, csrfToken: res.locals.csrfToken,
      miniCartDeliveryInside: charges.inside_dhaka, miniCartDeliveryOutside: charges.outside_dhaka }
  );
  return { cartCount, subtotal, drawerHtml };
}

router.post('/cart/add/:id', async (req, res) => {
  // AJAX add-to-cart (fix/ajax-add-to-cart): donal — Add to Cart
  // chaple cart-er page-e chole jay, erokom jaoa jabe na. JS
  // fetch POST pathay X-Requested-With: XMLHttpRequest header
  // diye (req.xhr) — tokhon redirect noy, JSON uttor ashe
  // (cartCount + drawer HTML), ar page eki jaygay thake. JS na
  // cholle ager motoi redirect hoy /cart-e (no-JS fallback).
  const isAjax = req.xhr || req.get('X-Requested-With') === 'XMLHttpRequest';
  const ajaxError = (status, message) => res.status(status).json({ ok: false, error: message });
  try {
    const productId = req.params.id;
    const quantity = parseInt(req.body.quantity) || 1;
    const variantId = req.body.variant_id ? parseInt(req.body.variant_id) : null;
    const optionId = req.body.option_id ? parseInt(req.body.option_id) : null;

    const [rows] = await db.query('SELECT * FROM products WHERE id = ?', [productId]);
    if (rows.length === 0) {
      if (isAjax) return ajaxError(404, 'Product not found');
      return res.status(404).send('Product not found');
    }
    const product = rows[0];

    // I11 (feat/admin-ops): an active flash offer replaces the base
    // price (variants keep their own price — the offer is on the
    // base product). Expired offers are already filtered out.
    let price = product.price;
    if (!variantId) {
      try {
        const _offer = await ops.getFlashOfferForProduct(db, product.id);
        if (_offer) price = ops.offerPrice(_offer, product.price);
      } catch (e) { /* offer lookup never blocks add-to-cart */ }
    }
    let variantLabel = null;
    if (variantId) {
      const [[variant]] = await db.query('SELECT * FROM product_variants WHERE id = ? AND product_id = ?', [variantId, productId]);
      if (!variant) {
        if (isAjax) return ajaxError(400, 'Selected variant not found.');
        return res.status(400).send('Selected variant not found.');
      }
      price = variant.price !== null ? variant.price : product.price;
      const [attrs] = await db.query(
        `SELECT a.name AS attribute_name, av.value FROM product_variant_attributes pva
         JOIN attribute_values av ON pva.attribute_value_id = av.id
         JOIN attributes a ON av.attribute_id = a.id
         WHERE pva.variant_id = ?`,
        [variantId]
      );
      variantLabel = attrs.map(a => `${a.attribute_name}: ${a.value}`).join(', ');
    }

    // Option select kora thakle (Color/Size/Weight), tar label ke cart-e rakhi
    // ebong tar nijer chobi thakle shei chobi-i cart-e dekhabo (na thakle product-er default chobi)
    let cartImage = product.image;
    let optionLabelText = null;
    if (optionId) {
      const [[option]] = await db.query('SELECT * FROM product_options WHERE id = ? AND product_id = ?', [optionId, productId]);
      if (!option) {
        if (isAjax) return ajaxError(400, 'Selected option not found.');
        return res.status(400).send('Selected option not found.');
      }
      optionLabelText = `${option.option_label}: ${option.value_name}`;
      if (option.image) cartImage = option.image;
    }
    // Variant ar Option duitai thakle (kokhono na hoyar kotha, kintu shurokkha jonno) ekshathe dekhano
    const combinedLabel = [variantLabel, optionLabelText].filter(Boolean).join(', ') || null;

    if (!req.session.cart) req.session.cart = [];

    // cartKey: product+variant+option er unique combination, jate ekই product-er
    // alada alada variant/option cart-e alada line hishebe thake
    const cartKey = `${productId}${variantId ? '_v' + variantId : ''}${optionId ? '_o' + optionId : ''}`;

    const existingItem = req.session.cart.find(item => item.cartKey === cartKey);
    if (existingItem) {
      existingItem.quantity += quantity;
    } else {
      req.session.cart.push({
        cartKey,
        id: product.id,
        variantId: variantId || null,
        variantLabel: combinedLabel,
        name: product.name,
        price: price,
        image: cartImage,
        quantity: quantity,
        // Per-product free delivery (feat/cart-buying, B4): drawer-er
        // delivery line + checkout-er hisab — du jaygatei ei flag
        // lage; purono session-er item-e flag na thakle drawer
        // "delivery charge" dhore ney (nirapod default), ar
        // checkout DB theke abar jachai kore (getCartShippingFlags).
        freeDelivery: !!product.free_shipping
      });
    }

    // AJAX uttor: redirect noy — notun cartCount + subtotal +
    // drawer-er TAZA HTML (eki partial ja footer-eo render hoy:
    // views/partials/mini-cart-content.ejs), jate JS badge update
    // kore, drawer-er vitore notun content bosiye drawer khulte
    // pare — page reload / navigate kicchu hoy na.
    if (isAjax) {
      const { cartCount, subtotal, drawerHtml } = await miniCartPayload(req, res);
      return res.json({ ok: true, cartCount, itemName: product.name, subtotal, drawerHtml });
    }

    // Buy Now (feat/cart-buying, B3): item-ta cart-e jog kore
    // (ager item gulo thake — cart khali kora hoy na), tarpor
    // sorasori /checkout-e jay — cart page skip. JS na cholleo
    // eki POST /checkout-e pouchay (no-JS fallback). AJAX + buy_now
    // kokhono ashar kotha na (footer JS Buy Now-ke intercept kore
    // na), tobu asle uporer AJAX shakha-i uttor dey.
    if (req.body.buy_now === '1') return res.redirect('/checkout');
    // E6 (feat/payments-messaging): express checkout — product
    // page-er "Pay with SSLCommerz" button: item-ta cart-e jog
    // kore sorasori /checkout?pay=gateway-e jay, jekhane gateway
    // method age thekei beche neya thake. Gateway configure na
    // thakle button-ta dekhabei na, tai ekhane ar jachai lage na.
    if (req.body.express_gateway === '1') return res.redirect('/checkout?pay=gateway');

    res.redirect('/cart');
  } catch (err) {
    console.error(err);
    if (isAjax) return ajaxError(500, 'Could not add product to cart.');
    res.status(500).send('Could not add product to cart.');
  }
});

// ---------- VIEW CART ----------
router.get('/cart', async (req, res) => {
  const sessionCart = req.session.cart || [];
  let cart = [];

  if (sessionCart.length > 0) {
    // Prottek item er live stock DB theke niye ashi, jate stock kom thakle
    // customer ke shathe shathe jana jay
    const ids = [...new Set(sessionCart.map(i => i.id))];
    const [products] = await db.query(
      `SELECT id, stock, category_id FROM products WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids
    );
    const stockMap = {};
    const categoryMap = {};
    products.forEach(p => { stockMap[p.id] = p.stock; categoryMap[p.id] = p.category_id; });

    // Variant thaka item gulor stock, variant table theke ashe (product stock na)
    const variantIds = sessionCart.filter(i => i.variantId).map(i => i.variantId);
    const variantStockMap = {};
    if (variantIds.length > 0) {
      const [variantRows] = await db.query(
        `SELECT id, stock FROM product_variants WHERE id IN (${variantIds.map(() => '?').join(',')})`,
        variantIds
      );
      variantRows.forEach(v => { variantStockMap[v.id] = v.stock; });
    }

    cart = sessionCart.map(item => {
      const stock = item.variantId ? (variantStockMap[item.variantId] !== undefined ? variantStockMap[item.variantId] : 0) : (stockMap[item.id] !== undefined ? stockMap[item.id] : 0);
      return {
        ...item,
        availableStock: stock,
        overStock: item.quantity > stock
      };
    });

    // Related products: cart e thaka product gulor category theke,
    // kintu cart e already thaka product bade
    const categoryIds = [...new Set(products.map(p => p.category_id).filter(Boolean))];
    if (categoryIds.length > 0) {
      const [related] = await db.query(
        `SELECT * FROM products WHERE category_id IN (${categoryIds.map(() => '?').join(',')})
         AND id NOT IN (${ids.map(() => '?').join(',')}) LIMIT 4`,
        [...categoryIds, ...ids]
      );
      res.locals.relatedProducts = related;
    } else {
      res.locals.relatedProducts = [];
    }
  } else {
    res.locals.relatedProducts = [];
  }

  const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const coupon = req.session.coupon || null;
  const discount = coupon ? (subtotal * coupon.discount_percent / 100) : 0;
  const total = subtotal - discount;
  // Card-er delivery badge (feat/cart-buying, B4): "You might also
  // like" card-gulo Free Delivery na Delivery Charge dekhay.
  const deliveryCharges = await getDeliveryCharges();

  // Estimated delivery (fix/delivery-days-follow-setting): the date
  // range runs from the Inside-Dhaka fastest day to the
  // Outside-Dhaka slowest day, and the label is the Delivery
  // settings text — so the cart always matches the product page
  // and the shipping policy.
  const cartDeliverySettings = await pd.getProductDeliverySettings(db);
  const cartDeliveryVm = pd.viewModel(cartDeliverySettings);
  const today = new Date();
  const minDate = new Date(today); minDate.setDate(today.getDate() + cartDeliveryVm.insideMin);
  const maxDate = new Date(today); maxDate.setDate(today.getDate() + cartDeliveryVm.outsideMax);
  const dateOpts = { day: 'numeric', month: 'short' };
  const estimatedDelivery = `${minDate.toLocaleDateString('en-GB', dateOpts)} - ${maxDate.toLocaleDateString('en-GB', dateOpts)} (${pd.deliveryDaysShort(cartDeliverySettings)})`;

  let wishlistProductIds = [];
  if (req.session.userId) {
    const [wl] = await db.query('SELECT product_id FROM wishlist WHERE user_id = ?', [req.session.userId]);
    wishlistProductIds = wl.map(w => w.product_id);
  }

  res.render('cart', {
    cart, subtotal, coupon, discount, total,
    deliveryCharges,
    relatedProducts: res.locals.relatedProducts,
    estimatedDelivery,
    wishlistProductIds,
    // E6 (feat/payments-messaging): express checkout button-er
    // jonno — gateway configure na thakle view button-ta
    // dekhabe na.
    gateway: await getGatewayConfig(),
    siteName: 'Goince'
  });
});

// ---------- UPDATE CART QUANTITY (+ / - buttons and manual input, shob eikhane) ----------
router.post('/cart/update/:cartKey', async (req, res) => {
  // B5 (feat/cart-buying): drawer-er stepper AJAX hole JSON uttor
  // (PR #80-er /cart/add-er motoi) — drawer refresh, reload noy,
  // drawer bondho hoy na. Cart page theke asle ager motoi
  // redirect hoy /cart-e (full-page behaviour bodlano hoy ni).
  const isAjax = req.xhr || req.get('X-Requested-With') === 'XMLHttpRequest';
  const cart = req.session.cart || [];
  const item = cart.find(i => (i.cartKey || String(i.id)) === req.params.cartKey);
  if (!item) {
    if (isAjax) return res.status(404).json({ ok: false, error: 'Item not found in cart.' });
    return res.redirect('/cart');
  }
  {
    // quantity ekadhikbar ashle (plain submit-e number input +
    // click kora +/− button — duitar-i name="quantity"): array
    // hoy. Seta na samlale parseInt prothom-ta ney, mane input-er
    // bortoman quantity — stepper kichui bodlay na (ei bug-ta
    // live-e chilo: cart page-er +/− chaple quantity bodlato na,
    // probe-e dekha geche quantity=2&quantity=3 pathaleo 2-i
    // thake). Array hole bortoman quantity theke alada value-ta-i
    // asol target (+1 ba −1); na mille prothom-ta.
    let rawQty = req.body.quantity;
    if (Array.isArray(rawQty)) {
      const cur = item.quantity;
      const picked = rawQty.map((v) => parseInt(v, 10)).find((n) => !isNaN(n) && n !== cur);
      rawQty = picked !== undefined ? picked : rawQty[0];
    }
    let newQty = Math.max(1, parseInt(rawQty, 10) || 1);

    // Stock er beshi order kora theke atkano — kintu Pre-order (backorder) thakle
    // stock-er beshi-o newa jabe
    const [[prodRow]] = await db.query('SELECT allow_backorder FROM products WHERE id = ?', [item.id]);
    if (!(prodRow && prodRow.allow_backorder)) {
      if (item.variantId) {
        const [rows] = await db.query('SELECT stock FROM product_variants WHERE id = ?', [item.variantId]);
        if (rows.length > 0) newQty = Math.min(newQty, rows[0].stock);
      } else {
        const [rows] = await db.query('SELECT stock FROM products WHERE id = ?', [item.id]);
        if (rows.length > 0) newQty = Math.min(newQty, rows[0].stock);
      }
    }
    item.quantity = Math.max(1, newQty);
  }
  if (isAjax) {
    const { cartCount, subtotal, drawerHtml } = await miniCartPayload(req, res);
    return res.json({ ok: true, cartCount, subtotal, drawerHtml });
  }
  res.redirect('/cart');
});

// ---------- REMOVE FROM CART ----------
router.post('/cart/remove/:cartKey', async (req, res) => {
  // B5 (feat/cart-buying): drawer-er remove AJAX hole JSON uttor
  // (PR #80-er /cart/add-er motoi) — drawer refresh, reload noy,
  // drawer bondho hoy na. Cart page theke asle ager motoi
  // redirect hoy /cart-e.
  const isAjax = req.xhr || req.get('X-Requested-With') === 'XMLHttpRequest';
  req.session.cart = (req.session.cart || []).filter(i => (i.cartKey || String(i.id)) !== req.params.cartKey);
  if (isAjax) {
    const { cartCount, subtotal, drawerHtml } = await miniCartPayload(req, res);
    return res.json({ ok: true, cartCount, subtotal, drawerHtml });
  }
  res.redirect('/cart');
});

// ---------- SAVE FOR LATER (Cart theke Wishlist e move kora) ----------
router.post('/cart/save-for-later/:cartKey', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  try {
    const cart = req.session.cart || [];
    const item = cart.find(i => (i.cartKey || String(i.id)) === req.params.cartKey);
    const productId = item ? item.id : req.params.cartKey;
    await db.query(
      'INSERT IGNORE INTO wishlist (user_id, product_id) VALUES (?, ?)',
      [req.session.userId, productId]
    );
    req.session.cart = cart.filter(i => (i.cartKey || String(i.id)) !== req.params.cartKey);
    res.redirect('/cart');
  } catch (err) {
    console.error(err);
    res.redirect('/cart');
  }
});

// ==================== WISHLIST ====================

// ---------- VIEW WISHLIST ----------
router.get('/wishlist', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  const [items] = await db.query(
    'SELECT products.* FROM wishlist JOIN products ON wishlist.product_id = products.id WHERE wishlist.user_id = ? ORDER BY wishlist.created_at DESC',
    [req.session.userId]
  );
  // "You may also like" (fix/floating-cart-wishlist): the wishlist
  // page was a dead end when empty. Show the same Best Sellers the
  // homepage shows (top 4 by sold, in stock, visible) under the
  // empty state, with the same card buttons — variant/option
  // products get "Choose Option →", the rest Add to Cart.
  let suggestions = [];
  let variantProductIds = new Set(), optionProductIds = new Set();
  try {
    const [rows] = await db.query(
      `SELECT products.*, COALESCE(SUM(order_items.quantity), 0) AS sold
       FROM products LEFT JOIN order_items ON order_items.product_id = products.id
       WHERE products.stock > 0 AND ${VISIBLE_PRODUCT_SQL}
       GROUP BY products.id ORDER BY sold DESC, products.created_at DESC LIMIT 4`);
    suggestions = rows;
    const [vrows] = await db.query('SELECT DISTINCT product_id FROM product_variants');
    const [orows] = await db.query('SELECT DISTINCT product_id FROM product_options');
    variantProductIds = new Set(vrows.map(r => r.product_id));
    optionProductIds = new Set(orows.map(r => r.product_id));
  } catch (e) { suggestions = []; }
  // Card-er delivery badge (feat/cart-buying, B4): wishlist-er
  // card-gulo Free Delivery na Delivery Charge dekhay.
  const deliveryCharges = await getDeliveryCharges();
  res.render('wishlist', { items, suggestions, variantProductIds: [...variantProductIds], optionProductIds: [...optionProductIds], deliveryCharges, siteName: 'Goince' });
});

// ---------- ADD TO WISHLIST (product page theke direct) ----------
router.post('/wishlist/add/:id', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  try {
    await db.query('INSERT IGNORE INTO wishlist (user_id, product_id) VALUES (?, ?)', [req.session.userId, req.params.id]);
    res.redirect(req.get('Referrer') || '/');
  } catch (err) {
    console.error(err);
    res.redirect('/');
  }
});

// ---------- REMOVE FROM WISHLIST ----------
router.post('/wishlist/remove/:id', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  await db.query('DELETE FROM wishlist WHERE user_id = ? AND product_id = ?', [req.session.userId, req.params.id]);
  res.redirect(req.get('Referrer') || '/wishlist');
});

// ---------- MOVE FROM WISHLIST TO CART ----------
router.post('/wishlist/move-to-cart/:id', async (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  try {
    const [rows] = await db.query('SELECT * FROM products WHERE id = ?', [req.params.id]);
    if (rows.length > 0) {
      const product = rows[0];
      if (!req.session.cart) req.session.cart = [];
      const existing = req.session.cart.find(i => i.id == product.id && !i.variantId);
      if (existing) {
        existing.quantity += 1;
      } else {
        req.session.cart.push({ cartKey: String(product.id), id: product.id, variantId: null, variantLabel: null, name: product.name, price: product.price, image: product.image, quantity: 1, freeDelivery: !!product.free_shipping });
      }
      await db.query('DELETE FROM wishlist WHERE user_id = ? AND product_id = ?', [req.session.userId, req.params.id]);
    }
    res.redirect('/wishlist');
  } catch (err) {
    console.error(err);
    res.redirect('/wishlist');
  }
});

// ---------- APPLY COUPON ----------
// I5 (feat/admin-ops): limits are enforced here AND again at order
// time — max total uses, max uses per customer, minimum order
// amount (expiry/active as before). The cart subtotal is the
// minimum-order yardstick at this step.
router.post('/cart/apply-coupon', async (req, res) => {
  try {
    const code = (req.body.coupon_code || '').trim();
    const [rows] = await db.query(
      'SELECT * FROM coupons WHERE code = ? AND active = 1 AND (expiry_date IS NULL OR expiry_date >= CURDATE())',
      [code]
    );
    if (rows.length === 0) {
      req.session.couponError = 'Invalid ba expired coupon code.';
      req.session.coupon = null;
    } else {
      const cart = req.session.cart || [];
      const subtotal = cart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0), 0);
      const counts = await ops.getCouponUseCounts(db, rows[0].id, req.session.userId || null);
      const check = ops.validateCouponUse(rows[0], { subtotal, totalUses: counts.totalUses, userUses: counts.userUses, userId: req.session.userId || null });
      if (!check.ok) {
        req.session.couponError = check.reason;
        req.session.coupon = null;
      } else {
        req.session.coupon = { code: rows[0].code, discount_percent: rows[0].discount_percent, id: rows[0].id };
        req.session.couponError = null;
      }
    }
    res.redirect('/cart');
  } catch (err) {
    console.error(err);
    res.redirect('/cart');
  }
});

// ---------- REMOVE COUPON ----------
router.post('/cart/remove-coupon', (req, res) => {
  req.session.coupon = null;
  res.redirect('/cart');
});

// ---------- PRODUCT COMPARE (I4, feat/admin-ops) ----------
// Customers add up to 4 products (Compare buttons on the homepage
// + product page store ids in localStorage; the compare bar links
// here with ?ids=). The page loads the real products side by side:
// price, compare-at price, stock, brand, weight, category.
router.get('/compare', async (req, res) => {
  const ids = ops.normalizeCompareIds(req.query.ids);
  let products = [];
  if (ids.length) {
    try {
      const [rows] = await db.query(
        `SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id IN (${ids.map(() => '?').join(',')})`,
        ids);
      const byId = new Map(rows.map((r) => [Number(r.id), r]));
      products = ids.map((id) => byId.get(id)).filter(Boolean);
      // Compare table (fix/product-rich-text-editor): the Description
      // cell is plain text — inline formatting cannot be shown safely
      // in the table, so tags are stripped here, never in the template.
      for (const p of products) {
        p.short_description_plain = richText.stripTags(p.short_description || p.description || '').slice(0, 120) || '—';
      }
    } catch (e) { products = []; }
  }
  res.render('compare', { products, ids, maxCompare: ops.MAX_COMPARE, siteName: 'Goince' });
});

// ---------- RETENTION (feat/retention, PR #88) ----------
// F1 — abandoned-cart restore link: recovery email-er link ekhane
// ase; ekbar-i kaj kore (restoreAbandonedCart recovered_at bosay),
// tarpor /cart-e jay.
router.get('/cart/restore/:token', async (req, res) => {
  const cart = await ret.restoreAbandonedCart(db, req.params.token);
  if (!cart) return res.redirect('/cart');
  req.session.cart = cart;
  res.redirect('/cart');
});

// F7 — newsletter signup (footer form). Email thik na hole ba DB
// vul holeo shop cholbe — flash message-e janano hoy.
router.post('/newsletter/subscribe', async (req, res) => {
  const back = req.get('Referrer') || '/';
  const r = await ret.subscribeNewsletter(db, req.body.email, req.session.userId || null, 'footer');
  req.session.newsletterMsg = r.ok
    ? 'Thanks for subscribing! You will get Goince offers by email.'
    : 'Please enter a valid email address to subscribe.';
  res.redirect(back);
});

// F8 — customer web push: subscribe / unsubscribe / public key.
// Key na thakle ba push off thakle publicKey null ase — browser
// tokhon subscribe kore na, kono error-o hoy na.
router.get('/push-vapid-key', async (req, res) => {
  try {
    const cfg = await ret.getVapidConfig(db);
    res.json({ publicKey: (cfg.enabled && cfg.publicKey) ? cfg.publicKey : null });
  } catch (e) {
    res.json({ publicKey: null });
  }
});

router.post('/push-subscribe', async (req, res) => {
  try {
    const cfg = await ret.getVapidConfig(db);
    if (!cfg.enabled || !cfg.publicKey || !cfg.privateKey) {
      return res.status(503).json({ ok: false, error: 'Push notifications are not enabled yet.' });
    }
    const sub = req.body.subscription || req.body;
    if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
      return res.status(400).json({ ok: false, error: 'Invalid push subscription.' });
    }
    await db.query(
      'INSERT INTO customer_push_subscriptions (endpoint, p256dh, auth, user_id) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE p256dh = VALUES(p256dh), auth = VALUES(auth), user_id = VALUES(user_id)',
      [sub.endpoint, sub.keys.p256dh, sub.keys.auth, req.session.userId || null]);
    res.json({ ok: true });
  } catch (e) {
    console.error('Customer push subscribe error:', e.message);
    res.status(500).json({ ok: false, error: 'Could not save the push subscription.' });
  }
});

router.post('/push-unsubscribe', async (req, res) => {
  try {
    const endpoint = (req.body && (req.body.endpoint || (req.body.subscription && req.body.subscription.endpoint))) || '';
    if (endpoint) await db.query('DELETE FROM customer_push_subscriptions WHERE endpoint = ?', [endpoint]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'Could not remove the push subscription.' });
  }
});

// Cart-er product gulo free_shipping / cod_allowed kina
async function getCartShippingFlags(cart) {
  const ids = [...new Set(cart.map(i => i.id))];
  if (!ids.length) return { allFreeShipping: false, codAllowed: true };
  try {
    const [rows] = await db.query(`SELECT id, free_shipping, cod_allowed FROM products WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    return {
      allFreeShipping: rows.length > 0 && rows.every(r => r.free_shipping),
      codAllowed: rows.every(r => r.cod_allowed !== 0)
    };
  } catch (e) { return { allFreeShipping: false, codAllowed: true }; }
}

// ---------- CHECKOUT BATCH (feat/checkout, E3/E10) ----------
// E3 — logged-in customer-er profile (/account/profile) theke
// naam / phone / address ene checkout form pre-fill kora. Stored
// address free-text bole parseStoredAddress diye district + area +
// house-line-e vag kore deya hoy (E5 picker-e boshe). Pre-fill
// kokhono checkout atkabe na: user na pele ba query fail korle
// khali form ase — guest checkout ager motoi cholbe.
const EMPTY_CHECKOUT_FORM = { customer_name: '', email: '', phone: '', district: '', area: '', address_line: '', village: '', order_notes: '' };
async function loadCheckoutPrefill(req) {
  if (!req.session.userId) return { prefill: null, form: Object.assign({}, EMPTY_CHECKOUT_FORM) };
  try {
    const [[user]] = await db.query('SELECT name, email, phone, address FROM users WHERE id = ?', [req.session.userId]);
    if (!user) return { prefill: null, form: Object.assign({}, EMPTY_CHECKOUT_FORM) };
    const parsed = parseStoredAddress(user.address || '');
    const form = {
      customer_name: user.name || '', email: user.email || '', phone: user.phone || '',
      district: parsed.district, area: parsed.area, address_line: parsed.addressLine, village: parsed.village,
    };
    return {
      prefill: { name: user.name || '', email: user.email || '', phone: user.phone || '', address: user.address || '', district: parsed.district, area: parsed.area, addressLine: parsed.addressLine, village: parsed.village },
      form,
    };
  } catch (e) { return { prefill: null, form: Object.assign({}, EMPTY_CHECKOUT_FORM) }; }
}

// E10 — post-purchase upsell: sobe kena product gulo BADE,
// eki category-r stock-e thaka visible product (max 4); category
// patla hole onno stock-e thaka product diye vorano hoy.
// hasOptions thakle card-e "Choose Option →" ase (Add to Cart noy),
// thik homepage-er card-er motoi.
async function getUpsellProducts(orderedIds) {
  const exclude = [...new Set(orderedIds || [])].map(Number).filter(Boolean);
  let rows = [];
  try {
    let cats = [];
    if (exclude.length) {
      const [crows] = await db.query(
        `SELECT DISTINCT category_id FROM products WHERE id IN (${exclude.map(() => '?').join(',')}) AND category_id IS NOT NULL`, exclude);
      cats = crows.map((r) => r.category_id).filter((c) => c !== null && c !== undefined);
    }
    if (cats.length) {
      const [r] = await db.query(
        `SELECT p.* FROM products p WHERE p.category_id IN (${cats.map(() => '?').join(',')}) AND p.id NOT IN (${exclude.map(() => '?').join(',')}) AND p.stock > 0 AND ${VISIBLE_PRODUCT_SQL.replace(/products\./g, 'p.')} ORDER BY p.created_at DESC LIMIT 4`,
        [...cats, ...exclude]);
      rows = r;
    }
    if (rows.length < 4) {
      const seen = [...exclude, ...rows.map((r) => r.id)];
      const notIn = seen.length ? `AND id NOT IN (${seen.map(() => '?').join(',')})` : '';
      const [fill] = await db.query(
        `SELECT * FROM products WHERE stock > 0 ${notIn} AND ${VISIBLE_PRODUCT_SQL} ORDER BY created_at DESC LIMIT ?`,
        [...seen, 4 - rows.length]);
      rows = rows.concat(fill);
    }
    if (rows.length) {
      const ids = rows.map((r) => r.id);
      const [vrows] = await db.query(`SELECT DISTINCT product_id FROM product_variants WHERE product_id IN (${ids.map(() => '?').join(',')})`, ids);
      const [orows] = await db.query(`SELECT DISTINCT product_id FROM product_options WHERE product_id IN (${ids.map(() => '?').join(',')})`, ids);
      const withChoices = new Set([...vrows.map((r) => r.product_id), ...orows.map((r) => r.product_id)]);
      rows.forEach((r) => { r.hasOptions = withChoices.has(r.id); });
    }
  } catch (e) { rows = []; }
  return rows.slice(0, 4);
}

// ---------- CHECKOUT PAGE ----------
// E2 — ONE-PAGE checkout: contact + address + delivery + payment +
// review — ektai scrollable page, ektai form (views/checkout.ejs).
// E3 — logged-in customer-er profile theke pre-fill (form local);
// guest-er form khali thake. Delivery charge-er hisab ager motoi
// (PR #82): sob item free_shipping hole ৳0, na hole zone charge.
router.get('/checkout', async (req, res) => {
  const cart = req.session.cart || [];
  if (cart.length === 0) return res.redirect('/cart');
  // feat/checkout-admin-controls: guest checkout can be turned
  // off in Admin > Settings > Checkout — guests are then sent to
  // the login page instead of seeing the form. Default ON.
  let checkoutSettings = cs.CHECKOUT_DEFAULTS;
  try { checkoutSettings = await cs.getCheckoutSettings(db); } catch (e) { /* defaults stand */ }
  if (!cs.isOn(checkoutSettings, 'checkout_guest_allowed') && !req.session.userId) {
    return res.redirect('/login');
  }
  const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const coupon = req.session.coupon || null;
  const discount = coupon ? (subtotal * coupon.discount_percent / 100) : 0;
  const deliveryZones = await getDeliveryZones();
  const deliveryCharges = await getDeliveryCharges();
  const flags = await getCartShippingFlags(cart);
  // I8 (feat/admin-ops): weight bands — a matching band replaces the
  // zone charge; no match = the normal ৳60/৳120 zone charge.
  const cartWeight = await ops.getCartTotalWeight(db, cart);
  const weightBands = await ops.getWeightBands(db);
  const baseCharge = deliveryZones.length ? deliveryZones[0].charge : deliveryCharges.inside_dhaka;
  const deliveryCharge = flags.allFreeShipping ? 0 : ops.weightDeliveryCharge(cartWeight, weightBands, baseCharge, deliveryZones.length ? deliveryZones[0].slug : null);
  const total = subtotal - discount + deliveryCharge;
  const paymentMethods = await getPaymentMethods();
  const gateway = await getGatewayConfig();
  const { prefill, form } = await loadCheckoutPrefill(req);
  // F1 (feat/retention): cart checkout-e pouchalo — abandoned-cart
  // hisabe record kora (order na hole pore recovery email jete pare).
  // F4: logged-in customer-er points balance + redeem value.
  let retentionSettings = ret.RETENTION_DEFAULTS;
  let pointsBalance = 0;
  try {
    retentionSettings = await ret.getRetentionSettings(db);
    if (req.session.userId) pointsBalance = await ret.getPointsBalance(db, req.session.userId);
    await ret.recordAbandonedCart(db, {
      sessionKey: viewerSessionKey(req),
      userId: req.session.userId || null,
      email: (prefill && prefill.email) || form.email || null,
      cart,
    });
  } catch (e) { /* retention never blocks checkout */ }
  const loyaltyEnabled = ret.isOn(retentionSettings, 'loyalty_enabled');
  const pointsValue = loyaltyEnabled ? ret.redeemValueForPoints(pointsBalance, retentionSettings.loyalty_redeem_points, retentionSettings.loyalty_redeem_taka) : 0;
  // feat/checkout-admin-controls: COD shows only when the global
  // switch is ON *and* every product in the cart allows COD.
  // COD precedence (fix/admin-fix2, one rule everywhere):
  //   1. Payment Mode = Gateway only (gateway configured) hides COD
  //      and every manual method — see views/checkout.ejs + the
  //      allowedMethods check on POST below.
  //   2. Settings > Checkout "Allow Cash on Delivery" OFF hides COD
  //      for every product.
  //   3. A product with COD off hides COD when it is in the cart.
  // COD shows only when none of the three blocks it.
  const codAllowed = flags.codAllowed && cs.isOn(checkoutSettings, 'checkout_cod_allowed');
  res.render('checkout', { cart, subtotal, coupon, discount, deliveryCharges, deliveryZones, deliveryCharge, total, paymentMethods, gateway, expressGateway: req.query.pay === 'gateway', allFreeShipping: flags.allFreeShipping, codAllowed, error: null, prefill, form, bdDistricts: { districts: DISTRICTS, areas: AREAS }, isLoggedIn: !!req.session.userId, siteName: 'Goince', pointsBalance, pointsValue, pointsDiscount: 0, loyaltyEnabled, pointsRedeemPoints: retentionSettings.loyalty_redeem_points, pointsRedeemTaka: retentionSettings.loyalty_redeem_taka, pointsMaxRedeem: retentionSettings.loyalty_max_redeem_taka, checkoutSettings: cs.viewModel(checkoutSettings) });
});

// ---------- PLACE ORDER ----------
router.post('/checkout', async (req, res) => {
  const cart = req.session.cart || [];
  if (cart.length === 0) return res.redirect('/cart');

  // feat/checkout-admin-controls: settings load once for the
  // whole POST — guest gate, min order, COD switch, field modes,
  // order notes. Defaults stand when a key was never saved.
  let checkoutSettings = cs.CHECKOUT_DEFAULTS;
  try { checkoutSettings = await cs.getCheckoutSettings(db); } catch (e) { /* defaults stand */ }
  if (!cs.isOn(checkoutSettings, 'checkout_guest_allowed') && !req.session.userId) {
    return res.redirect('/login');
  }

  const { customer_name, email, phone, address, payment_method, transaction_id, delivery_area, district, area, address_line, village } = req.body;
  const deliveryZones = await getDeliveryZones();
  const deliveryCharges = await getDeliveryCharges();
  const paymentMethods = await getPaymentMethods();
  const gateway = await getGatewayConfig();
  // E5 — district + area + house-line theke ektai address line
  // banano hoy (lib/checkout.js); district na dile purono
  // free-text address-i use hoy (no-JS / purono form).
  const fullAddress = composeAddress(req.body);
  const { prefill } = await loadCheckoutPrefill(req);
  const zone = deliveryZones.find(z => z.slug === delivery_area) || deliveryZones[0];
  const defaultCharge = zone ? zone.charge : deliveryCharges.inside_dhaka;
  // Free-delivery flag error render-er AGE-i ber kora (feat/cart-buying,
  // B4): age renderCheckoutError zone charge-i dekhato, cart-er sob
  // item Free Delivery holeo — ekhon vul form-eo ৳0 delivery + thik
  // total dekhay, checkout page-er motoi.
  const flags = await getCartShippingFlags(cart);
  // I8 (feat/admin-ops): weight bands, same rule as GET /checkout.
  const cartWeight = await ops.getCartTotalWeight(db, cart);
  const weightBands = await ops.getWeightBands(db);
  const errorDeliveryCharge = flags.allFreeShipping ? 0 : ops.weightDeliveryCharge(cartWeight, weightBands, defaultCharge, zone ? zone.slug : null);
  // F4 (feat/retention): loyalty settings + balance — error re-render-eo
  // points box dekhabe, ar redeem hisab-e lagbe.
  let retentionSettings = ret.RETENTION_DEFAULTS;
  let pointsBalance = 0;
  try {
    retentionSettings = await ret.getRetentionSettings(db);
    if (req.session.userId) pointsBalance = await ret.getPointsBalance(db, req.session.userId);
  } catch (e) { /* retention never blocks checkout */ }
  const loyaltyEnabled = ret.isOn(retentionSettings, 'loyalty_enabled');
  const pointsValue = loyaltyEnabled ? ret.redeemValueForPoints(pointsBalance, retentionSettings.loyalty_redeem_points, retentionSettings.loyalty_redeem_taka) : 0;
  const renderCheckoutError = (msg) => {
    const _coupon = req.session.coupon || null;
    const _sub0 = cart.reduce((s, it) => s + it.price * it.quantity, 0);
    const _disc0 = _coupon ? (_sub0 * _coupon.discount_percent / 100) : 0;
    // Vul form-eo customer-er lekha shob field + pre-fill fire ase,
    // jate abar shuru theke likhte na hoy.
    const _form = {
      customer_name: customer_name || '', email: email || '', phone: phone || '',
      district: district || '', area: area || '', address_line: address_line || '', village: village || '',
      order_notes: req.body.order_notes || '',
    };
    // feat/checkout-admin-controls: COD shows only when the global
    // switch is ON *and* every product in the cart allows COD.
    const _codAllowed = flags.codAllowed && cs.isOn(checkoutSettings, 'checkout_cod_allowed');
    return res.render('checkout', { cart, subtotal: _sub0, coupon: _coupon, discount: _disc0, deliveryCharges, deliveryZones, deliveryCharge: errorDeliveryCharge, total: _sub0 - _disc0 + errorDeliveryCharge, paymentMethods, gateway, expressGateway: req.query.pay === 'gateway', allFreeShipping: flags.allFreeShipping, codAllowed: _codAllowed, error: msg, prefill, form: _form, bdDistricts: { districts: DISTRICTS, areas: AREAS }, isLoggedIn: !!req.session.userId, siteName: 'Goince', pointsBalance, pointsValue, pointsDiscount: 0, loyaltyEnabled, redeemPointsInput: Math.max(0, parseInt(req.body.redeem_points, 10) || 0), pointsRedeemPoints: retentionSettings.loyalty_redeem_points, pointsRedeemTaka: retentionSettings.loyalty_redeem_taka, pointsMaxRedeem: retentionSettings.loyalty_max_redeem_taka, checkoutSettings: cs.viewModel(checkoutSettings) });
  };
  // Gateway option: sudhu jodi gateway enable + configure kora thake
  const gatewayMethodName = 'Online Payment (Gateway)';
  // COD/manual precedence step 1 (fix/admin-fix2): Gateway-only mode
  // (gateway configured) means ONLY the gateway method is accepted —
  // the checkout view hides COD + manual methods in this mode, and
  // the POST now refuses them too instead of silently accepting a
  // method the customer was never shown.
  const gatewayOnly = gateway.configured && gateway.mode === 'gateway';
  const allowedMethods = gatewayOnly
    ? [gatewayMethodName]
    : ['Cash on Delivery', ...paymentMethods.map(m => m.method_name)];
  if (!gatewayOnly && gateway.configured && gateway.mode === 'both') allowedMethods.push(gatewayMethodName);
  const selectedMethod = payment_method || 'Cash on Delivery';
  if (!allowedMethods.includes(selectedMethod)) {
    return renderCheckoutError('Invalid payment method.');
  }
  if (selectedMethod === gatewayMethodName && !gateway.configured) {
    return renderCheckoutError('Online payment is not set up yet — please order with Cash on Delivery or bKash/Nagad.');
  }
  // E4/E5 server mirror: naam + thikana (district thakle house-line
  // soho) + BD phone — client-er inline validation-er motoi niyom.
  // Ochena district (list-er baire) grohon kora hoy na.
  // feat/checkout-admin-controls: the field modes come from the
  // admin settings — a hidden field is never required, an
  // optional one is never required, a required one is.
  const fieldErrors = validateCheckoutFields({ customer_name, email, phone, district, area, address_line, village, address: fullAddress }, checkoutSettings);
  if (!customer_name || !fullAddress || !isValidBdPhone(phone) || !fieldErrors.ok) {
    return renderCheckoutError('Enter your correct name, address and a valid Bangladeshi mobile number (01XXXXXXXXX).');
  }
  const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  // feat/checkout-admin-controls: minimum order amount — checked
  // at ORDER TIME too (the GET only shows the notice + disables
  // the button, which a crafted POST could skip). Compared against
  // the subtotal (goods total, before discount and delivery).
  const minCheck = cs.meetsMinOrder(subtotal, checkoutSettings);
  if (!minCheck.ok) {
    return renderCheckoutError(`Minimum order amount is ৳${minCheck.min} — add ৳${minCheck.shortBy} more to place this order.`);
  }
  let coupon = req.session.coupon || null;
  let discount = coupon ? (subtotal * coupon.discount_percent / 100) : 0;
  // I5 (feat/admin-ops): re-validate the coupon at order time — a
  // limit can have been hit between apply and place-order. A coupon
  // that no longer qualifies blocks the order with a clear message
  // (it is never silently dropped).
  let couponRow = null;
  if (coupon) {
    try {
      const [crows] = await db.query('SELECT * FROM coupons WHERE code = ?', [coupon.code]);
      couponRow = crows[0] || null;
      const counts = couponRow ? await ops.getCouponUseCounts(db, couponRow.id, req.session.userId || null) : { totalUses: 0, userUses: 0 };
      const check = ops.validateCouponUse(couponRow, { subtotal, totalUses: counts.totalUses, userUses: counts.userUses, userId: req.session.userId || null });
      if (!check.ok) {
        req.session.coupon = null;
        return renderCheckoutError(check.reason);
      }
    } catch (e) { /* coupon lookup failed — the order proceeds without re-validation */ }
  }
  const deliveryCharge = flags.allFreeShipping ? 0 : ops.weightDeliveryCharge(cartWeight, weightBands, (zone ? zone.charge : (deliveryCharges[delivery_area] || deliveryCharges.inside_dhaka)), zone ? zone.slug : null);
  // F4 (feat/retention): points redeem — balance / cap / payable
  // onujayi clamp kora (lib/retention.js pointsDiscountFor). Na
  // thakle ba loyalty off thakle ৳0.
  const redeemRequested = parseInt(req.body.redeem_points, 10);
  const pointsRedeem = (loyaltyEnabled && req.session.userId && Number.isFinite(redeemRequested) && redeemRequested > 0)
    ? ret.pointsDiscountFor({
        pointsBalance, redeemRequested, subtotal, couponDiscount: discount,
        maxRedeemTaka: retentionSettings.loyalty_max_redeem_taka,
        redeemPoints: retentionSettings.loyalty_redeem_points,
        redeemTaka: retentionSettings.loyalty_redeem_taka,
      })
    : { points: 0, value: 0 };
  const pointsDiscount = pointsRedeem.value;
  if (selectedMethod === 'Cash on Delivery' && !flags.codAllowed) {
    return renderCheckoutError('Cash on Delivery is not available for one or more products in your cart — please pay online or by bKash/Nagad.');
  }
  // feat/checkout-admin-controls: the global COD switch
  // (Admin > Settings > Checkout) hides COD even when every
  // product in the cart allows it.
  if (selectedMethod === 'Cash on Delivery' && !cs.isOn(checkoutSettings, 'checkout_cod_allowed')) {
    return renderCheckoutError('Cash on Delivery is currently turned off — please pay by bKash/Nagad or online.');
  }
  const normalizedPhone = normalizeBdPhone(phone);
  const total = subtotal - discount - pointsDiscount + deliveryCharge;
  const userId = req.session.userId || null;

  // bKash/Nagad/Rocket (ba admin-er jog kora onno mobile banking method) e
  // Transaction ID chara order confirm kora jabe na — Cash on Delivery-e lagbe na
  const needsTransactionId = selectedMethod !== 'Cash on Delivery' && selectedMethod !== gatewayMethodName;
  if (needsTransactionId && !(transaction_id || '').trim()) {
    return renderCheckoutError(`Please enter the Transaction ID after sending money via ${selectedMethod} — the order can't be confirmed without it.`);
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    // feat/checkout-admin-controls: the Order Notes field is
    // stored with the order ONLY when enabled in Admin > Settings
    // > Checkout — a posted note while it is off is dropped, and
    // the column is auto-created on boot (server.js), never a
    // manual ALTER. Shown on the admin order page.
    const orderNotes = cs.cleanOrderNotes(req.body.order_notes, checkoutSettings);
    const [orderResult] = await connection.query(
      `INSERT INTO orders (user_id, customer_name, email, phone, address, payment_method, transaction_id, delivery_zone, delivery_charge, coupon_code, discount_amount, total_amount, points_redeemed, points_discount, customer_notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, customer_name, email || null, normalizedPhone, fullAddress, payment_method || 'Cash on Delivery', transaction_id || null, zone ? zone.name : null, deliveryCharge, coupon ? coupon.code : null, discount, total, pointsRedeem.points, pointsDiscount, orderNotes || null]
    );
    const orderId = orderResult.insertId;

    // I5 (feat/admin-ops): record the coupon use in the same
    // transaction, so the usage counts can never drift from orders.
    if (couponRow) {
      await ops.recordCouponUse(connection, couponRow, userId, orderId);
    }

    for (const item of cart) {
      await connection.query(
        'INSERT INTO order_items (order_id, product_id, product_name, price, quantity, variant_id, variant_label, cost_price) VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT cost_price FROM products WHERE id = ?))',
        [orderId, item.id, item.name, item.price, item.quantity, item.variantId || null, item.variantLabel || null, item.id]
      );
      if (item.variantId) {
        await connection.query(
          'UPDATE product_variants SET stock = GREATEST(0, stock - ?) WHERE id = ?',
          [item.quantity, item.variantId]
        );
        const [[vs]] = await connection.query('SELECT stock FROM product_variants WHERE id = ?', [item.variantId]);
        await connection.query(
          'INSERT INTO stock_history (product_id, variant_id, change_qty, stock_after, reason) VALUES (?, ?, ?, ?, ?)',
          [item.id, item.variantId, -item.quantity, vs ? vs.stock : 0, 'order']
        );
      } else {
        await connection.query(
          'UPDATE products SET stock = GREATEST(0, stock - ?) WHERE id = ?',
          [item.quantity, item.id]
        );
        const [[ps]] = await connection.query('SELECT stock FROM products WHERE id = ?', [item.id]);
        await connection.query(
          'INSERT INTO stock_history (product_id, variant_id, change_qty, stock_after, reason) VALUES (?, ?, ?, ?, ?)',
          [item.id, null, -item.quantity, ps ? ps.stock : 0, 'order']
        );
      }
    }

    await connection.commit();
    req.session.cart = [];
    req.session.coupon = null;

    // F4 (feat/retention): points redeem hole ledger-e negative row.
    // F1: order hoye geche — ei session-er abandoned cart ar
    // abandoned noy, recovery email jabe na.
    try {
      if (userId && pointsRedeem.points > 0) {
        await ret.redeemPointsForOrder(db, userId, orderId, pointsRedeem.points, pointsDiscount);
      }
      await db.query('UPDATE abandoned_carts SET recovered_at = NOW() WHERE session_key = ? AND recovered_at IS NULL',
        [viewerSessionKey(req)]);
    } catch (e) { /* retention never breaks the order */ }

    // Order confirmation email pathano (background e, order response e delay hobe na)
    const siteUrl = `${req.protocol}://${req.get('host')}`;
    sendOrderConfirmation(email, {
      id: orderId,
      customer_name,
      phone,
      address: fullAddress,
      items: cart,
      subtotal: subtotal.toFixed(2),
      discount: discount.toFixed(2),
      couponCode: coupon ? coupon.code : null,
      deliveryCharge: deliveryCharge.toFixed(2),
      total: total.toFixed(2),
      paymentMethod: selectedMethod,
      transactionId: transaction_id || null,
      siteUrl,
      shopPhone: res.locals.shopPhone
    });

    // Admin-er phone/browser-e Push Notification (background e, response delay korbe na)
    notifyAdmins(db, {
      title: '🛒 New order received!',
      body: `${customer_name} — ৳${total.toFixed(2)} (${selectedMethod})`,
      url: `/admin/orders/${orderId}`
    });

    // E9/E10 — order-success page: guest hole account-create box,
    // ar sobar jonno upsell. lastOrderId session-e rakha hoy, jate
    // E9 sudhu ei matro deya order diye account banate pare.
    req.session.lastOrderId = orderId;
    // E1 (feat/payments-messaging): gateway order — the order is
    // saved as Unpaid (payment_status defaults to 'Unpaid') and
    // the customer is sent to SSLCommerz to pay. NOTHING here
    // marks the order paid: only the success / IPN callback, after
    // server-side validation, may do that
    // (lib/sslcommerz.js markOrderPaidIfValidated). If the payment
    // cannot even be started, the customer lands on the pending
    // page with a retry button instead of a false success page.
    if (selectedMethod === gatewayMethodName) {
      const gwConfig = await ssl.getGatewaySettings(db);
      const init = await ssl.initiatePayment(gwConfig, {
        id: orderId, total_amount: total,
        customer_name, email, phone: normalizedPhone, address: fullAddress,
      }, {
        success: siteUrl + '/payment/success',
        fail: siteUrl + '/payment/fail',
        cancel: siteUrl + '/payment/cancel',
        ipn: siteUrl + '/payment/ipn',
      });
      if (init.ok) {
        try {
          await db.query(
            `INSERT INTO gateway_payment_attempts (order_id, tran_id, val_id, status, amount, currency, validated) VALUES (?, ?, NULL, 'INITIATED', ?, 'BDT', 0)`,
            [orderId, init.tran_id, total]
          );
        } catch (e) { /* the attempt log never blocks the redirect */ }
        return res.redirect(init.gatewayUrl);
      }
      return res.redirect('/payment/pending/' + orderId + '?err=init');
    }
    const upsell = await getUpsellProducts(cart.map((i) => i.id));
    res.render('order-success', {
      orderId, siteName: 'Goince', cart, total, upsell,
      guestCheckout: !userId, accountError: null,
      deliveryInside: deliveryCharges.inside_dhaka, deliveryOutside: deliveryCharges.outside_dhaka,
    });
  } catch (err) {
    await connection.rollback();
    console.error(err);
    res.status(500).send('Order placing failed. Please try again.');
  } finally {
    connection.release();
  }
});

// ---------- SSLCOMMERZ GATEWAY CALLBACKS (feat/payments-messaging, E1) ----------
//   initiate (POST /checkout) -> SSLCommerz -> success / fail /
//   cancel (browser redirect, POST from SSLCommerz — CSRF-exempt
//   in server.js) + IPN (server-to-server POST).
//   EVERY one of these validates the val_id against SSLCommerz's
//   server before anything is marked paid. A callback alone —
//   however it arrives — never pays an order.
//   The order a callback refers to comes from its tran_id
//   (GOINCE-<orderId>-<ms>), never from a bare id in the URL.
async function orderFromTranId(tranId) {
  const orderId = ssl.parseTranId(tranId);
  if (!orderId) return null;
  const [[order]] = await db.query('SELECT * FROM orders WHERE id = ?', [orderId]);
  return order || null;
}

async function renderPaymentPending(req, res, order, message) {
  const charges = await getDeliveryCharges();
  res.render('payment-pending', {
    order, message: message || null,
    error: req.query.err || null,
    siteName: 'Goince',
    deliveryInside: charges.inside_dhaka,
    deliveryOutside: charges.outside_dhaka,
  });
}

// Success: validate first, then — and only then — show the
// thank-you page. A failed validation lands on the pending page
// with the reason, the order still Unpaid.
async function handleGatewaySuccess(req, res) {
  const valId = (req.body && req.body.val_id) || req.query.val_id;
  const tranId = (req.body && req.body.tran_id) || req.query.tran_id;
  const order = await orderFromTranId(tranId);
  if (!order) return res.redirect('/track-order');
  const config = await ssl.getGatewaySettings(db);
  const validation = await ssl.validatePayment(config, valId);
  const result = await ssl.markOrderPaidIfValidated(db, order, validation);
  if (!result.paid) {
    return renderPaymentPending(req, res, order, result.reason || 'Payment could not be verified — your order is still unpaid.');
  }
  const [items] = await db.query('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
  const cart = items.map((it) => ({ id: it.product_id, name: it.product_name, price: Number(it.price), quantity: it.quantity }));
  const upsell = await getUpsellProducts(cart.map((i) => i.id));
  const charges = await getDeliveryCharges();
  req.session.lastOrderId = order.id;
  res.render('order-success', {
    orderId: order.id, siteName: 'Goince', cart, total: Number(order.total_amount), upsell,
    guestCheckout: !order.user_id, accountError: null,
    deliveryInside: charges.inside_dhaka, deliveryOutside: charges.outside_dhaka,
  });
}
router.get('/payment/success', handleGatewaySuccess);
router.post('/payment/success', handleGatewaySuccess);

// Fail / cancel: never a payment — the order stays Unpaid and
// the pending page offers a retry.
async function handleGatewayUnpaid(req, res, message) {
  const tranId = (req.body && req.body.tran_id) || req.query.tran_id;
  const order = await orderFromTranId(tranId);
  if (!order) return res.redirect('/track-order');
  return renderPaymentPending(req, res, order, message);
}
router.get('/payment/fail', (req, res) => handleGatewayUnpaid(req, res, 'The online payment failed — no money was taken for this order. You can try again below.'));
router.post('/payment/fail', (req, res) => handleGatewayUnpaid(req, res, 'The online payment failed — no money was taken for this order. You can try again below.'));
router.get('/payment/cancel', (req, res) => handleGatewayUnpaid(req, res, 'You cancelled the online payment — your order is saved as unpaid. You can try again below, or pay by Cash on Delivery / bKash on a new order.'));
router.post('/payment/cancel', (req, res) => handleGatewayUnpaid(req, res, 'You cancelled the online payment — your order is saved as unpaid. You can try again below, or pay by Cash on Delivery / bKash on a new order.'));

// IPN: SSLCommerz's server-to-server notification. Same
// validation, same guard. Always answers 200 so SSLCommerz does
// not keep retrying a finished decision.
router.post('/payment/ipn', async (req, res) => {
  const valId = req.body && req.body.val_id;
  const tranId = req.body && req.body.tran_id;
  const order = await orderFromTranId(tranId);
  if (!order || !valId) return res.status(200).send('OK');
  try {
    const config = await ssl.getGatewaySettings(db);
    const validation = await ssl.validatePayment(config, valId);
    await ssl.markOrderPaidIfValidated(db, order, validation);
  } catch (e) { console.error('Gateway IPN failed:', e.message); }
  return res.status(200).send('OK');
});

// Pending page: an unpaid gateway order, with its status and a
// retry button. A paid order shows "already paid" instead.
router.get('/payment/pending/:id', async (req, res) => {
  const [[order]] = await db.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
  if (!order) return res.redirect('/track-order');
  return renderPaymentPending(req, res, order,
    req.query.err === 'init' ? 'The online payment could not be started — your order is saved as unpaid. Please try again below.' : null);
});

// Retry: start a FRESH SSLCommerz session (new tran_id) for the
// same unpaid gateway order. Only the customer who placed it may
// do this — logged-in owner, or this session's last order.
router.post('/payment/gateway/retry/:id', async (req, res) => {
  const [[order]] = await db.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
  if (!order) return res.redirect('/track-order');
  const ownsOrder = (req.session.userId && order.user_id === req.session.userId) || req.session.lastOrderId === Number(order.id);
  if (!ownsOrder || order.payment_status === 'Paid' || order.payment_method !== 'Online Payment (Gateway)') {
    return res.redirect('/payment/pending/' + order.id);
  }
  const config = await ssl.getGatewaySettings(db);
  const siteUrl = `${req.protocol}://${req.get('host')}`;
  const init = await ssl.initiatePayment(config, order, {
    success: siteUrl + '/payment/success',
    fail: siteUrl + '/payment/fail',
    cancel: siteUrl + '/payment/cancel',
    ipn: siteUrl + '/payment/ipn',
  });
  if (!init.ok) return res.redirect('/payment/pending/' + order.id + '?err=init');
  try {
    await db.query(
      `INSERT INTO gateway_payment_attempts (order_id, tran_id, val_id, status, amount, currency, validated) VALUES (?, ?, NULL, 'INITIATED', ?, 'BDT', 0)`,
      [order.id, init.tran_id, order.total_amount]
    );
  } catch (e) { /* the attempt log never blocks the redirect */ }
  return res.redirect(init.gatewayUrl);
});

// ---------- CREATE ACCOUNT AFTER PURCHASE (feat/checkout, E9) ----------
// Thank-you page-er "Save your details for next time" form.
// Guest order-er naam / phone / email diye account banay — kokhono
// payment-er AGE sign-up chap deya hoy na. Sudhu ei session-e
// deya order (req.session.lastOrderId) diyei cholbe, ar order-er
// user_id khali thakte hobe; email age theke thakle ba password
// choto hole order-success page-ei vul dekhay.
router.post('/checkout/create-account', async (req, res) => {
  const orderId = parseInt(req.body.order_id, 10);
  const password = String(req.body.password || '');
  const renderWithError = async (msg) => {
    try {
      const [[order]] = await db.query('SELECT * FROM orders WHERE id = ?', [orderId]);
      if (!order) return res.redirect('/track-order');
      const [items] = await db.query('SELECT * FROM order_items WHERE order_id = ?', [orderId]);
      const cart = items.map((it) => ({ id: it.product_id, name: it.product_name, price: Number(it.price), quantity: it.quantity }));
      const upsell = await getUpsellProducts(cart.map((i) => i.id));
      const charges = await getDeliveryCharges();
      return res.render('order-success', {
        orderId: order.id, siteName: 'Goince', cart, total: Number(order.total_amount), upsell,
        guestCheckout: !order.user_id, accountError: msg,
        deliveryInside: charges.inside_dhaka, deliveryOutside: charges.outside_dhaka,
      });
    } catch (e) { return res.redirect('/track-order'); }
  };
  if (!orderId || req.session.lastOrderId !== orderId) return res.redirect('/track-order');
  if (password.length < 6) return renderWithError('Password must be at least 6 characters.');
  try {
    const [[order]] = await db.query('SELECT * FROM orders WHERE id = ?', [orderId]);
    if (!order) return res.redirect('/track-order');
    if (order.user_id) return renderWithError('This order already belongs to an account.');
    if (!order.email) return renderWithError('This order has no email — please sign up from the Sign Up page.');
    const [existing] = await db.query('SELECT id FROM users WHERE email = ?', [order.email]);
    if (existing.length > 0) return renderWithError('An account with this email already exists. Please log in.');
    const hashed = await bcrypt.hash(password, 10);
    const [result] = await db.query(
      'INSERT INTO users (name, email, password, phone, address) VALUES (?, ?, ?, ?, ?)',
      [order.customer_name, order.email, hashed, order.phone, order.address]
    );
    await db.query('UPDATE orders SET user_id = ? WHERE id = ?', [result.insertId, orderId]);
    req.session.userId = result.insertId;
    req.session.userName = order.customer_name;
    req.session.userEmail = order.email;
    req.session.lastOrderId = null;
    return res.redirect('/account/profile?saved=account');
  } catch (err) {
    console.error(err);
    return renderWithError('Something went wrong — please try again or sign up from the Sign Up page.');
  }
});

// ---------- VILLAGE LOOKUP (feat/checkout-village-dropdown) ----------
// GET /api/villages?district=Chuadanga&area=Chuadanga%20Sadar&q=Beg
// Public geo data, JSON, served from OUR OWN seed files
// (lib/villages.js — data/villages/, lazy per-division load, no DB,
// no external call at order time). Always 200: an unknown
// district/area answers { villages: [], matchedArea: false } and
// the checkout falls back to free-text typing. A picked village
// is just a string — the server never validates it against the
// list (lib/checkout.js accepts any village text).
router.get('/api/villages', (req, res) => {
  const { status, body } = handleVillagesApi(req.query || {});
  res.status(status).json(body);
});

// ---------- SEARCH SUGGESTIONS (header autocomplete) ----------
router.get('/api/search-suggestions', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  try {
    const [rows] = await db.query(
      'SELECT id, name, price FROM products WHERE name LIKE ? ORDER BY created_at DESC LIMIT 8',
      [`%${q}%`]);
    res.json(rows);
  } catch (err) { res.json([]); }
});

// ---------- ABOUT / CONTACT ----------
router.get('/about', (req, res) => {
  res.render('about', { siteName: 'Goince', pageTitle: 'About Us - Goince', metaDescription: 'About Goince — online shop in Bangladesh, Cash on Delivery, fast delivery.' });
});
router.get('/contact', (req, res) => {
  res.render('contact', { siteName: 'Goince', pageTitle: 'Contact Us - Goince', metaDescription: 'Contact Goince — phone, WhatsApp and order support.', success: null, error: null });
});
router.post('/contact', async (req, res) => {
  const render = (success, error) => res.render('contact', { siteName: 'Goince', pageTitle: 'Contact Us - Goince', metaDescription: 'Contact Goince — phone, WhatsApp and order support.', success, error });
  const name = (req.body.name || '').trim();
  const phone = (req.body.phone || '').trim();
  const email = (req.body.email || '').trim();
  const subject = (req.body.subject || '').trim();
  const message = (req.body.message || '').trim();
  if (name.length < 2 || message.length < 5) return render(null, 'Please enter your name and write your message properly.');
  if (phone && !isValidBdPhone(phone)) return render(null, 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX), or leave it blank.');
  try {
    await db.query(
      'INSERT INTO contact_messages (name, phone, email, subject, message) VALUES (?, ?, ?, ?, ?)',
      [name, phone || null, email || null, subject || null, message]);
    return render('Thank you! We received your message — we will get back to you soon.', null);
  } catch (err) { console.error(err); return render(null, 'There was a problem sending your message — please try again later, or message us on WhatsApp.'); }
});

// ---------- TRACK ORDER (guest — Order ID + phone) ----------
router.get('/track-order', (req, res) => {
  res.render('track-order', { siteName: 'Goince', pageTitle: 'Track Order - Goince', metaDescription: 'Check your order status with your Order ID and phone number.', order: null, items: [], error: null });
});
router.post('/track-order', async (req, res) => {
  const orderId = parseInt(req.body.order_id) || 0;
  const phone = normalizeBdPhone(req.body.phone || '');
  const render = (order, items, error) => res.render('track-order', { siteName: 'Goince', pageTitle: 'Track Order - Goince', metaDescription: 'Check your order status with your Order ID and phone number.', order, items, error });
  if (!orderId || !isValidBdPhone(phone)) return render(null, [], 'Enter your Order ID and a valid mobile number (01XXXXXXXXX).');
  try {
    const [[order]] = await db.query('SELECT * FROM orders WHERE id = ?', [orderId]);
    if (!order || normalizeBdPhone(order.phone) !== phone) return render(null, [], 'No order was found for this Order ID / phone number.');
    const [items] = await db.query('SELECT * FROM order_items WHERE order_id = ?', [orderId]);
    return render(order, items, null);
  } catch (err) { console.error(err); return render(null, [], 'There was a problem looking up your order — please try again later.'); }
});

// ---------- STATIC POLICY PAGES (Google Merchant Center-er jonno dorkar) ----------
router.get('/terms', (req, res) => {
  res.render('terms', { siteName: 'Goince' });
});

router.get('/privacy-policy', (req, res) => {
  res.render('privacy-policy', { siteName: 'Goince' });
});

router.get('/shipping-policy', (req, res) => {
  res.render('shipping-policy', { siteName: 'Goince' });
});

router.get('/return-policy', (req, res) => {
  res.render('return-policy', { siteName: 'Goince' });
});

// ---------- PRODUCT FEED (Google Merchant Center-er jonno) ----------
// Notun product add korle ba stock/price bodlale ei feed nijei update hobe,
// Google প্রতিদিন eta re-fetch kore.
router.get('/product-feed.xml', async (req, res) => {
  try {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const [products] = await db.query('SELECT * FROM products');

    const esc = (str) => String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

    let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
    xml += '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n';
    xml += '<channel>\n';
    xml += `  <title>${esc('Goince Product Feed')}</title>\n`;
    xml += `  <link>${baseUrl}</link>\n`;
    xml += `  <description>${esc('Goince product feed for Google Merchant Center')}</description>\n`;

    products.forEach(p => {
      // Real chobi na thakle (no-image placeholder) feed theke bad rakhbo — Google
      // generic/stock chobi pochondo kore na, real product image chara approve hoy na.
      if (!p.image || p.image === 'no-image.png') return;

      const rawDesc = richText.stripTags(p.short_description || p.description || '').slice(0, 500);
      xml += '  <item>\n';
      xml += `    <g:id>${p.id}</g:id>\n`;
      xml += `    <g:title>${esc(p.name)}</g:title>\n`;
      xml += `    <g:description>${esc(rawDesc)}</g:description>\n`;
      xml += `    <g:link>${baseUrl}/product/${p.id}</g:link>\n`;
      xml += `    <g:image_link>${baseUrl}/uploads/${esc(p.image)}</g:image_link>\n`;
      xml += `    <g:availability>${p.stock > 0 ? 'in stock' : 'out of stock'}</g:availability>\n`;
      xml += `    <g:price>${Number(p.price).toFixed(2)} BDT</g:price>\n`;
      xml += '    <g:condition>new</g:condition>\n';
      xml += '    <g:brand>Goince</g:brand>\n';
      xml += '    <g:identifier_exists>no</g:identifier_exists>\n';
      xml += '  </item>\n';
    });

    xml += '</channel>\n</rss>';
    res.header('Content-Type', 'application/xml');
    res.send(xml);
  } catch (err) {
    console.error(err);
    res.status(500).send('There was a problem generating the product feed.');
  }
});

// ---------- SITEMAP.XML (Google Search Console-er jonno) ----------
router.get('/sitemap.xml', async (req, res) => {
  try {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const [products] = await db.query('SELECT id, created_at FROM products');
    const [categories] = await db.query('SELECT id FROM categories');

    let xml = '<?xml version="1.0" encoding="UTF-8"?>\n';
    xml += '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n';
    xml += `  <url><loc>${baseUrl}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>\n`;
    xml += `  <url><loc>${baseUrl}/shipping-policy</loc><changefreq>monthly</changefreq><priority>0.3</priority></url>\n`;
    xml += `  <url><loc>${baseUrl}/terms</loc><changefreq>monthly</changefreq><priority>0.3</priority></url>\n`;
    xml += `  <url><loc>${baseUrl}/privacy-policy</loc><changefreq>monthly</changefreq><priority>0.3</priority></url>\n`;
    xml += `  <url><loc>${baseUrl}/return-policy</loc><changefreq>monthly</changefreq><priority>0.3</priority></url>\n`;
    xml += `  <url><loc>${baseUrl}/about</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>\n`;
    xml += `  <url><loc>${baseUrl}/contact</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>\n`;
    xml += `  <url><loc>${baseUrl}/track-order</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>\n`;

    categories.forEach(c => {
      xml += `  <url><loc>${baseUrl}/?category=${c.id}</loc><changefreq>weekly</changefreq><priority>0.7</priority></url>\n`;
    });

    products.forEach(p => {
      const lastmod = p.created_at ? new Date(p.created_at).toISOString().split('T')[0] : '';
      xml += `  <url><loc>${baseUrl}/product/${p.id}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}<changefreq>weekly</changefreq><priority>0.8</priority></url>\n`;
    });

    xml += '</urlset>';
    res.header('Content-Type', 'application/xml');
    res.send(xml);
  } catch (err) {
    console.error(err);
    res.status(500).send('There was a problem generating the sitemap.');
  }
});

module.exports = router;
