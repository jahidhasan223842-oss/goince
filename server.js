// Goince E-commerce - Main Server File
// fix/process-cause + fix/process-fix3: cap the libuv thread
// pool at 1 (default 4; PR #232 set 2, cPanel still showed
// 87/100, so one more thread per worker goes). CloudLinux
// counts threads toward the cPanel "Number of Processes"
// limit, and the host runs several workers of this app — every
// pool thread is multiplied by the worker count. Measured
// (Node 24, after one fs read): pool 4 = 11 threads, 2 = 9,
// 1 = 8. 1 is enough here: bcrypt is bcryptjs (pure JS, no
// pool), image work has its own libvips thread, and fs/dns
// queue briefly at this shop's traffic. Must be set before
// anything uses the pool, so it is the first statement; a
// value set by the host (cPanel Node app environment) always
// wins. Note: a value in .env cannot apply — dotenv loads
// after this line.
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '1';
require('dotenv').config();
const express = require('express');
require('express-async-errors'); // Eta thakle kono route e async error hole
                                   // pura server crash na hoye, shundor error page dekhabe
const session = require('express-session');
const cookieParser = require('cookie-parser');
const crypto = require('crypto');
const path = require('path');

const { csrfProtection } = require('./lib/csrf');
const { buildMenuTree, buildMenuById } = require('./lib/categories');
const { fixHeroCopy, fixProductName, fixFooterAbout, fixDeliveryTimeText, fixProductDescriptions } = require('./lib/startup-content-fixes');
const { SYSTEM_ROLE_PERMISSIONS } = require('./lib/permissions');
const { refreshAdminSession } = require('./lib/roles');
const pd = require('./lib/product-delivery-settings');
const va = require('./lib/visitor-analytics');

const shopRoutes = require('./routes/shop');
const adminRoutes = require('./routes/admin');
const authRoutes = require('./routes/auth');
const chatRoutes = require('./routes/chat');

const helmet = require('helmet');

const app = express();

// Asset cache-busting (lib/assets.js): local CSS/JS-er version file-er mtime
// theke neoa hoy, jate deploy-e file bodle gele browser notun file-ta-i ane.
const { createAssetUrl } = require('./lib/assets');
app.locals.assetUrl = createAssetUrl(path.join(__dirname, 'public'));

// Static files (lib/static.js): /sw.js must NEVER be HTTP-cached — the
// browser's service-worker update check fetches it, and a cached copy
// delays (or blocks) a new SW from activating (the Village picker live
// failures, PR #104/#105: origin new, picker code right, deploy browser
// still executing stale checkout.js). Everything else serves as before.
const { createStaticMiddleware } = require('./lib/static');

// Site settings (Admin > Settings theke bodlano jay): hero, announcement,
// address, Facebook link — kono code change chara-i homepage/footer bodle jabe.
const SITE_SETTING_KEYS = ['hero_title', 'hero_subtitle', 'announcement_text', 'shop_address', 'facebook_url', 'hero_product_id', 'footer_about', 'shop_email', 'footer_hours', 'youtube_url', 'instagram_url', 'payment_mode', 'gateway_provider', 'gateway_enabled', 'gateway_store_id', 'gateway_mode', 'logo_url', 'favicon_url', 'og_image_url', 'delivery_charge_inside', 'delivery_charge_outside', 'product_delivery_inside_min', 'product_delivery_inside_max', 'product_delivery_outside_min', 'product_delivery_outside_max', 'product_delivery_cutoff_hour', 'product_delivery_show_box', 'product_delivery_show_charge', 'product_delivery_show_estimate', 'product_delivery_show_countdown', 'product_delivery_show_picker', 'loyalty_enabled', 'loyalty_earn_per', 'loyalty_redeem_points', 'loyalty_redeem_taka', 'loyalty_max_redeem_taka', 'referral_enabled', 'referral_reward_points', 'winback_enabled', 'winback_days', 'winback_discount_percent', 'order_status_email_enabled', 'back_in_stock_enabled', 'price_drop_enabled', 'abandoned_cart_email_enabled', 'abandoned_cart_cooldown_hours', 'campaigns_enabled', 'campaign_max_recipients', 'push_enabled', 'vapid_public_key', 'live_chat_enabled', 'chat_service_url', 'whatsapp_float_enabled', 'whatsapp_number'];
const SITE_SETTING_DEFAULTS = {
  hero_title: 'Best Products, Cash on Delivery',
  hero_subtitle: 'Delivery in 1–2 days inside Dhaka, 3–5 days outside Dhaka. Every order is confirmed by phone before dispatch.',
  announcement_text: '',
  shop_address: '',
  facebook_url: '',
  hero_product_id: '',
  footer_about: 'Online shop in Bangladesh — Cash on Delivery, delivery in 1–2 days inside Dhaka, 3–5 days outside Dhaka.',
  shop_email: '',
  footer_hours: '',
  youtube_url: '',
  instagram_url: '',
  payment_mode: 'manual',
  gateway_provider: 'none',
  gateway_enabled: '0',
  gateway_store_id: '',
  gateway_mode: 'sandbox',
  live_chat_enabled: '1',
  chat_service_url: '',
  whatsapp_float_enabled: '1',
  whatsapp_number: '',
  logo_url: '/icons/icon-192.png',
  favicon_url: '/icons/icon-192.png',
  og_image_url: '/icons/icon-512.png'
};

// ---------- Auto-create tables needed by newer features ----------
// Runs on every start and does nothing if the table already exists, so a new
// feature's table never has to be created by hand on the live database.
// fix/process-cause: the host runs several workers of this app and
// EVERY worker used to run all 14 boot blocks (~112 queries) at
// once, queueing first requests behind migrations and making the
// host spawn still more workers. lib/boot-gate.js lets one worker
// per server.js version run them; the rest skip to serving. A
// deploy re-runs them once; after 24h the next worker re-runs
// them once; GOINCE_BOOT_MIGRATIONS=always forces a run.
const RUN_BOOT_MIGRATIONS = (() => {
  try {
    const version = crypto.createHash('sha256')
      .update(require('fs').readFileSync(__filename)).digest('hex').slice(0, 16);
    return require('./lib/boot-gate').claimBootMigrations({ appRoot: __dirname, version });
  } catch (e) { return true; }
})();
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    // Live Chat Connection keys (Admin > Settings > Messages):
    // probe settings table, seed empty keys once (INSERT IGNORE —
    // never overwrites a saved URL/secret).
    const [[settingsTable]] = await db.query(
      "SELECT COUNT(*) AS c FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'settings'");
    if (settingsTable && settingsTable.c) {
      for (const k of ['chat_service_url', 'chat_service_secret', 'chat_connection_status', 'chat_connection_status_at']) {
        await db.query('INSERT IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)', [k, '']);
      }
    }
    await db.query(`CREATE TABLE IF NOT EXISTS delivery_zones (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      slug VARCHAR(100) NOT NULL UNIQUE,
      charge DECIMAL(10,2) NOT NULL DEFAULT 0,
      delivery_time VARCHAR(100) DEFAULT NULL,
      is_active TINYINT(1) DEFAULT 1,
      sort_order INT DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
    // Purono inside/outside delivery charge theke prothombar zone seed kora
    const [[{ zoneCount }]] = await db.query('SELECT COUNT(*) AS zoneCount FROM delivery_zones');
    if (zoneCount === 0) {
      const [srows] = await db.query("SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('delivery_charge_inside', 'delivery_charge_outside')");
      const get = (k, fb) => { const r = srows.find(x => x.setting_key === k); return r ? parseFloat(r.setting_value) || fb : fb; };
      await db.query('INSERT INTO delivery_zones (name, slug, charge, delivery_time, sort_order) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)',
        ['Inside Dhaka', 'inside_dhaka', get('delivery_charge_inside', 60), '1–2 days', 1, 'Outside Dhaka', 'outside_dhaka', get('delivery_charge_outside', 120), '3–5 days', 2]);
    }
    // Product advanced fields (purono table-e na thakle jog kora) — Add Product form-er
    // notun section gulo (SKU, cost, brand, status, SEO, shipping) ekhane save hoy
    const [pCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products'");
    const pNames = new Set(pCols.map(c => c.COLUMN_NAME));
    const productCols = [
      ['sku', 'VARCHAR(100) DEFAULT NULL'],
      ['cost_price', 'DECIMAL(10,2) DEFAULT NULL'],
      ['brand', 'VARCHAR(100) DEFAULT NULL'],
      ['tags', 'VARCHAR(500) DEFAULT NULL'],
      ['weight_kg', 'DECIMAL(8,2) DEFAULT NULL'],
      ['status', "VARCHAR(20) NOT NULL DEFAULT 'published'"],
      ['scheduled_at', 'DATETIME DEFAULT NULL'],
      ['is_featured', 'TINYINT(1) NOT NULL DEFAULT 0'],
      ['is_new', 'TINYINT(1) NOT NULL DEFAULT 0'],
      ['free_shipping', 'TINYINT(1) NOT NULL DEFAULT 0'],
      ['cod_allowed', 'TINYINT(1) NOT NULL DEFAULT 1'],
      ['low_stock_threshold', 'INT NOT NULL DEFAULT 5'],
      ['slug', 'VARCHAR(255) DEFAULT NULL'],
      ['meta_title', 'VARCHAR(255) DEFAULT NULL'],
      ['meta_description', 'VARCHAR(500) DEFAULT NULL'],
      ['image_alt', 'VARCHAR(255) DEFAULT NULL']
    ];
    for (const [col, def] of productCols) {
      if (!pNames.has(col)) await db.query(`ALTER TABLE products ADD COLUMN ${col} ${def}`);
    }
    // Rich-text editor (fix/product-rich-text-editor): the Short
    // Description now stores inline HTML, so VARCHAR(300) can no
    // longer hold it — widen to TEXT. Safe: TEXT holds every old
    // 300-character value, no data is lost. The 300-character limit
    // still applies to visible text only (lib/rich-text.js).
    // description is already TEXT, so formatted HTML fits as-is.
    const [sdCols] = await db.query("SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'short_description'");
    if (sdCols.length && String(sdCols[0].COLUMN_TYPE || '').toLowerCase().startsWith('varchar')) {
      await db.query('ALTER TABLE products MODIFY short_description TEXT DEFAULT NULL');
    }
    const [[{ slugIdx }]] = await db.query("SELECT COUNT(*) AS slugIdx FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND INDEX_NAME = 'idx_products_slug'");
    if (!slugIdx) { try { await db.query('CREATE UNIQUE INDEX idx_products_slug ON products (slug)'); } catch (e) { /* slug-e duplicate thakle index lagbe na */ } }
    await db.query(`CREATE TABLE IF NOT EXISTS related_products (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      related_id INT NOT NULL,
      sort_order INT DEFAULT 0,
      UNIQUE KEY uq_related (product_id, related_id),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (related_id) REFERENCES products(id) ON DELETE CASCADE
    )`);
    const [oiCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'order_items'");
    if (!oiCols.map(c => c.COLUMN_NAME).includes('cost_price')) {
      await db.query('ALTER TABLE order_items ADD COLUMN cost_price DECIMAL(10,2) DEFAULT NULL');
    }
    // Inventory & Variants advanced fields (PR #8)
    const [pCols2] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products'");
    const pNames2 = new Set(pCols2.map(c => c.COLUMN_NAME));
    for (const [col, def] of [
      ['allow_backorder', 'TINYINT(1) NOT NULL DEFAULT 0'],
      ['delivery_time', 'VARCHAR(100) DEFAULT NULL'],
      ['barcode', 'VARCHAR(100) DEFAULT NULL']
    ]) if (!pNames2.has(col)) await db.query(`ALTER TABLE products ADD COLUMN ${col} ${def}`);
    const [vCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_variants'");
    const vNames = new Set(vCols.map(c => c.COLUMN_NAME));
    for (const [col, def] of [
      ['image', 'VARCHAR(255) DEFAULT NULL'],
      ['compare_at_price', 'DECIMAL(10,2) DEFAULT NULL'],
      ['barcode', 'VARCHAR(100) DEFAULT NULL']
    ]) if (!vNames.has(col)) await db.query(`ALTER TABLE product_variants ADD COLUMN ${col} ${def}`);
    await db.query(`CREATE TABLE IF NOT EXISTS stock_alerts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      phone VARCHAR(20) NOT NULL,
      notified TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS stock_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      variant_id INT DEFAULT NULL,
      change_qty INT NOT NULL,
      stock_after INT NOT NULL,
      reason VARCHAR(50) NOT NULL DEFAULT 'manual',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )`);
    // Orders Pro: status history + admin notes tables, and new orders columns
    // (delivery zone, phone confirmation, cancel reason).
    await db.query(`CREATE TABLE IF NOT EXISTS order_status_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      old_status VARCHAR(50) DEFAULT NULL,
      new_status VARCHAR(50) NOT NULL,
      note VARCHAR(255) DEFAULT NULL,
      changed_by VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS order_notes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      note TEXT NOT NULL,
      created_by VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    )`);
    // Call log (fix/call-features): one row per call attempt from the
    // phone queue / order page. CREATE TABLE IF NOT EXISTS on every
    // start, same pattern as order_notes above — no manual SQL for
    // donal, and a second boot is a no-op when the table exists.
    // outcome is one of: confirmed, no_answer, busy, wrong_number,
    // callback, cancelled_by_customer, other (see lib/call-log.js).
    // callback_at is the time the customer asked to be called back.
    await db.query(`CREATE TABLE IF NOT EXISTS call_attempts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      admin_email VARCHAR(100) DEFAULT NULL,
      outcome VARCHAR(30) NOT NULL,
      note VARCHAR(255) DEFAULT NULL,
      callback_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    )`);
    const [ordCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'");
    const ordNames = new Set(ordCols.map(c => c.COLUMN_NAME));
    for (const [col, def] of [
      ['delivery_zone', 'VARCHAR(100) DEFAULT NULL'],
      ['phone_confirmed', 'TINYINT(1) NOT NULL DEFAULT 0'],
      ['phone_confirmed_at', 'DATETIME DEFAULT NULL'],
      ['cancel_reason', 'VARCHAR(255) DEFAULT NULL'],
      // Call queue cards (fix/call-queue-cards): who claimed this order
      // for calling, and when. Any admin may claim or release; the
      // queue shows "Claimed by <name>" ("you" for the signed-in admin).
      ['claimed_by', 'VARCHAR(100) DEFAULT NULL'],
      ['claimed_at', 'DATETIME DEFAULT NULL'],
      // Orders Pro 2: COD collection tracking.
      ['cod_collected', 'TINYINT(1) NOT NULL DEFAULT 0'],
      ['cod_collected_at', 'DATETIME DEFAULT NULL'],
      // Order-from-chat attribution (feat/chat-advanced): where the
      // order came from, which chat made it, and the idempotency
      // key that makes a double-tap return the same order.
      ['order_source', "VARCHAR(30) NOT NULL DEFAULT 'website'"],
      ['chat_conversation_id', 'INT DEFAULT NULL'],
      ['chat_order_key', 'VARCHAR(64) DEFAULT NULL']
    ]) if (!ordNames.has(col)) await db.query(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
    // Orders Pro 2: returns table.
    await db.query(`CREATE TABLE IF NOT EXISTS order_returns (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      reason TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'Pending',
      created_by VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    )`);
    // Invoices + send: advance payments + invoice send log.
    await db.query(`CREATE TABLE IF NOT EXISTS order_payments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      amount DECIMAL(10,2) NOT NULL,
      note VARCHAR(255) DEFAULT NULL,
      created_by VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS order_invoice_sends (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      channel VARCHAR(20) NOT NULL,
      recipient VARCHAR(255) DEFAULT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'sent',
      error VARCHAR(500) DEFAULT NULL,
      created_by VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
    )`);
    // payment_methods-e payment type + instructions column (purono table-e na thakle jog kora)
    const [pmCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_methods'");
    const pmNames = pmCols.map(c => c.COLUMN_NAME);
    if (!pmNames.includes('payment_type')) await db.query("ALTER TABLE payment_methods ADD COLUMN payment_type VARCHAR(30) NOT NULL DEFAULT 'send_money'");
    if (!pmNames.includes('instructions')) await db.query('ALTER TABLE payment_methods ADD COLUMN instructions TEXT DEFAULT NULL');
    // Courier API: consignment id + last-known delivery status on orders
    const [oCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'");
    const oNames = new Set(oCols.map(c => c.COLUMN_NAME));
    if (!oNames.has('courier_consignment_id')) await db.query("ALTER TABLE orders ADD COLUMN courier_consignment_id VARCHAR(100) DEFAULT NULL");
    if (!oNames.has('courier_status')) await db.query("ALTER TABLE orders ADD COLUMN courier_status VARCHAR(50) DEFAULT NULL");
    // Homepage banners (Admin > Banners theke chalano jay)
    await db.query(`CREATE TABLE IF NOT EXISTS banners (
      id INT AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      subtitle VARCHAR(500) DEFAULT NULL,
      image VARCHAR(255) DEFAULT NULL,
      link_url VARCHAR(500) DEFAULT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
    // Reviews moderation: status pending / approved / hidden (purono review gulo approved thakbe)
    const [rvCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reviews'");
    if (!rvCols.map(c => c.COLUMN_NAME).includes('status')) {
      await db.query("ALTER TABLE reviews ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'approved'");
    }
    // Categories advanced fields (Admin > Categories theke chalano jay):
    // photo, description, sort order, show/hide, featured, slug, SEO
    const [cCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'categories'");
    const cNames = new Set(cCols.map(c => c.COLUMN_NAME));
    for (const [col, def] of [
      ['image_url', 'VARCHAR(500) DEFAULT NULL'],
      ['description', 'TEXT DEFAULT NULL'],
      ['sort_order', 'INT NOT NULL DEFAULT 0'],
      ['is_visible', 'TINYINT(1) NOT NULL DEFAULT 1'],
      ['is_featured', 'TINYINT(1) NOT NULL DEFAULT 0'],
      ['slug', 'VARCHAR(150) DEFAULT NULL'],
      ['meta_title', 'VARCHAR(255) DEFAULT NULL'],
      ['meta_description', 'TEXT DEFAULT NULL'],
      ['banner_url', 'VARCHAR(500) DEFAULT NULL']
    ]) if (!cNames.has(col)) await db.query(`ALTER TABLE categories ADD COLUMN ${col} ${def}`);
    // Purono category gulo backfill: slug = name theke, sort_order = id order.
    // Slug 140-e kata hoy, jate duplicate hole '-2' suffix jog korleo
    // 150 character-er column-e dhore (na hole update fail korte pare).
    const slugifyCat = (t) => String(t || '').toLowerCase().trim().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 140);
    const [oldCats] = await db.query('SELECT id, name FROM categories WHERE slug IS NULL OR slug = ""');
    for (const c of oldCats) {
      let s = slugifyCat(c.name) || 'category';
      let cand = s, n = 2;
      while (true) {
        const [dups] = await db.query('SELECT id FROM categories WHERE slug = ? AND id != ?', [cand, c.id]);
        if (!dups.length) break;
        cand = s + '-' + (n++);
      }
      await db.query('UPDATE categories SET slug = ? WHERE id = ?', [cand, c.id]);
    }
    await db.query('UPDATE categories SET sort_order = id WHERE sort_order = 0');
    try { await db.query('CREATE UNIQUE INDEX idx_categories_slug ON categories (slug)'); } catch (e) { /* slug-e duplicate thakle index lagbe na */ }
    await db.query(`CREATE TABLE IF NOT EXISTS contact_messages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      phone VARCHAR(20) DEFAULT NULL,
      email VARCHAR(255) DEFAULT NULL,
      subject VARCHAR(255) DEFAULT NULL,
      message TEXT NOT NULL,
      is_read TINYINT(1) DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS product_videos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      filename VARCHAR(255) NOT NULL,
      duration_seconds DECIMAL(6,2) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      INDEX idx_product_id (product_id)
    )`);
  } catch (err) {
    console.error('Auto-create product_videos skipped (create it by hand with sql/add_product_videos.sql):', err.message);
  }
})();

// ---------- Product-page batch tables (feat/product-page, PR #83) ----------
// D3 review photos + helpful votes, D4 product Q&A, G1 live viewers.
// Same pattern as product_videos above: CREATE TABLE IF NOT EXISTS on
// every start, so the live deploy needs no manual step. The documented
// source of the schema is sql/product_page_batch.sql.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    await db.query(`CREATE TABLE IF NOT EXISTS product_questions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      user_id INT DEFAULT NULL,
      asker_name VARCHAR(255) NOT NULL,
      question TEXT NOT NULL,
      answer TEXT DEFAULT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      answered_at DATETIME DEFAULT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_pq_product (product_id, status)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS review_photos (
      id INT AUTO_INCREMENT PRIMARY KEY,
      review_id INT NOT NULL,
      filename VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      INDEX idx_rp_review (review_id)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS review_helpful_votes (
      id INT AUTO_INCREMENT PRIMARY KEY,
      review_id INT NOT NULL,
      user_id INT DEFAULT NULL,
      session_key VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE KEY uq_helpful_user (review_id, user_id),
      UNIQUE KEY uq_helpful_session (review_id, session_key),
      INDEX idx_rhv_review (review_id)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS product_views (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      session_key VARCHAR(100) NOT NULL,
      viewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      UNIQUE KEY uq_product_view (product_id, session_key),
      INDEX idx_pv_recent (product_id, viewed_at)
    )`);
    // Discovery & search (feat/discovery-search, PR #85) — C3
    // "Customers also viewed"-er sthayi view history: product_views
    // theke alada, karon product_views-er row 10 minute por muche
    // jay (live-viewer cleanup) — co-viewed hisab-er jonno view
    // ekhane theke jay. Ek session ek product-e ekbar-i (UNIQUE),
    // notun view shudhu viewed_at update kore. Source of the
    // schema is sql/discovery_search.sql.
    await db.query(`CREATE TABLE IF NOT EXISTS product_view_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      session_key VARCHAR(100) NOT NULL,
      viewed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      UNIQUE KEY uq_pvh_product_session (product_id, session_key),
      INDEX idx_pvh_session (session_key, viewed_at),
      INDEX idx_pvh_product (product_id, viewed_at)
    )`);
  } catch (err) {
    console.error('Auto-create product-page tables skipped (create them by hand with sql/product_page_batch.sql):', err.message);
  }
})();

// ---------- Admins table-e role column (purono table-e na thakle jog kora) ----------
// Staff roles: owner / manager / staff. Default 'owner' — ekhonkar ekmatro
// admin (admin@goince.com) Owner-i thakbe.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    const [cols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admins'");
    if (!cols.map(c => c.COLUMN_NAME).includes('role')) {
      await db.query("ALTER TABLE admins ADD COLUMN role VARCHAR(20) NOT NULL DEFAULT 'owner'");
    }
  } catch (err) {
    console.error('Admin role column skip holo:', err.message);
  }
})();

// ---------- Custom roles table (fix/custom-roles-permissions) ----------
// `roles` (name, description, permissions JSON, is_system) + `admins.role_id`.
// System roles (Owner / Manager / Staff) are seeded once with the exact
// permission sets the 3 old fixed roles had; Owner always resolves to every
// permission live (lib/roles.js), so a future registry entry reaches Owner
// automatically. Existing admins get role_id backfilled from their legacy
// `role` string, so nothing changes for them. Everything is defensive —
// a missing table/column only logs, the server never crashes on it.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    const { SYSTEM_ROLE_PERMISSIONS } = require('./lib/permissions');
    await db.query(`CREATE TABLE IF NOT EXISTS roles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL UNIQUE,
      description VARCHAR(500) DEFAULT NULL,
      permissions TEXT NOT NULL,
      is_system TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    const [aCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admins'");
    if (!aCols.map(c => c.COLUMN_NAME).includes('role_id')) {
      await db.query('ALTER TABLE admins ADD COLUMN role_id INT DEFAULT NULL');
    }
    const [roleRows] = await db.query('SELECT id, name FROM roles WHERE is_system = 1');
    const have = new Set((roleRows || []).map(r => r.name));
    for (const name of ['Owner', 'Manager', 'Staff']) {
      if (!have.has(name)) {
        await db.query('INSERT INTO roles (name, description, permissions, is_system) VALUES (?, ?, ?, 1)',
          [name,
           name === 'Owner' ? 'Everything — the shop owner.' : (name === 'Manager' ? 'Products, orders, customers and inventory.' : 'Orders + products, view only.'),
           JSON.stringify(SYSTEM_ROLE_PERMISSIONS[name.toLowerCase()])]);
      }
    }
    // Backfill: admins without role_id point at the matching system role.
    const [sysRoles] = await db.query('SELECT id, name FROM roles WHERE is_system = 1');
    const sysByName = {};
    (sysRoles || []).forEach(r => { sysByName[r.name.toLowerCase()] = r.id; });
    const [admins] = await db.query("SELECT id, role FROM admins WHERE role_id IS NULL");
    for (const a of (admins || [])) {
      const rid = sysByName[String(a.role || 'owner').toLowerCase()];
      if (rid) await db.query('UPDATE admins SET role_id = ? WHERE id = ?', [rid, a.id]);
    }
  } catch (err) {
    console.error('Custom roles table skip holo:', err.message);
  }
})();

// ---------- Admin profile fields (fix/admin-profile-photo) ----------
// Additive columns only, safe defaults — a missing table/column only logs,
// the server never crashes on it.
//   admins.photo_url — profile photo path (/uploads/admin-photo-….webp).
//   admins.display_name — shown name (falls back to the email local part).
//   admins.phone — optional Bangladeshi mobile number.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    const [cols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admins'");
    const have = new Set((cols || []).map(c => c.COLUMN_NAME));
    if (!have.has('photo_url')) await db.query('ALTER TABLE admins ADD COLUMN photo_url VARCHAR(255) DEFAULT NULL');
    if (!have.has('display_name')) await db.query('ALTER TABLE admins ADD COLUMN display_name VARCHAR(60) DEFAULT NULL');
    if (!have.has('phone')) await db.query('ALTER TABLE admins ADD COLUMN phone VARCHAR(20) DEFAULT NULL');
  } catch (err) {
    console.error('Admin profile columns skip holo:', err.message);
  }
})();

// ---------- Admin two-factor authentication (feat/admin-two-factor-auth) ----------
// Additive columns only, safe defaults — a missing table/column only logs,
// the server never crashes on it. 2FA belongs to the ADMIN ACCOUNT, so
// every column lives on `admins` (one row per admin — enabling it for one
// admin never affects another).
//   admins.two_factor_secret — base32 TOTP secret. The repo has NO
//     encryption-at-rest pattern for stored secrets, so the secret is
//     stored in this column (see the note in lib/admin-two-factor.js):
//     the DB itself is access-controlled, the secret is never logged,
//     never returned by any API, and is shown ONLY once, at setup.
//   admins.two_factor_enabled — 1 when 2FA is ON for this account.
//   admins.two_factor_backup_codes — JSON array of BCRYPT HASHES of the
//     10 one-time backup codes (never plain text).
//   admins.two_factor_failed_attempts / two_factor_locked_until —
//     brute-force lockout on the code step (5 wrong codes = 10 min).
// RECOVERY (owner, phpMyAdmin — also printed in My Profile):
//   UPDATE admins SET two_factor_enabled = 0, two_factor_secret = NULL,
//     two_factor_backup_codes = NULL, two_factor_failed_attempts = 0,
//     two_factor_locked_until = NULL WHERE email = 'admin@goince.com';
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    const [cols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admins'");
    const have = new Set((cols || []).map(c => c.COLUMN_NAME));
    if (!have.has('two_factor_secret')) await db.query('ALTER TABLE admins ADD COLUMN two_factor_secret VARCHAR(64) DEFAULT NULL');
    if (!have.has('two_factor_enabled')) await db.query('ALTER TABLE admins ADD COLUMN two_factor_enabled TINYINT(1) NOT NULL DEFAULT 0');
    if (!have.has('two_factor_backup_codes')) await db.query('ALTER TABLE admins ADD COLUMN two_factor_backup_codes TEXT DEFAULT NULL');
    if (!have.has('two_factor_failed_attempts')) await db.query('ALTER TABLE admins ADD COLUMN two_factor_failed_attempts INT NOT NULL DEFAULT 0');
    if (!have.has('two_factor_locked_until')) await db.query('ALTER TABLE admins ADD COLUMN two_factor_locked_until DATETIME DEFAULT NULL');
  } catch (err) {
    console.error('Admin two-factor columns skip holo:', err.message);
  }
})();

// ---------- Customer profile photo (fix/customer-profile-section) ----------
// Additive column only, safe default — a missing table/column only logs,
// the server never crashes on it.
//   users.photo_url — customer profile photo path
//   (/uploads/customer-photo-….webp).
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    const [cols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'");
    const have = new Set((cols || []).map(c => c.COLUMN_NAME));
    if (!have.has('photo_url')) await db.query('ALTER TABLE users ADD COLUMN photo_url VARCHAR(255) DEFAULT NULL');
  } catch (err) {
    console.error('Customer profile columns skip holo:', err.message);
  }
})();

// ---------- Retention batch tables (feat/retention, PR #88) ----------
// F4 loyalty ledger, F5 referrals, F1 abandoned carts, F7 newsletter
// + campaigns, F6 price-drop alerts, F9 win-back offers, F8 customer
// push subscriptions — plus the users.referral_code, stock_alerts.email
// and orders points columns. Same pattern as product_view_history in
// PR #85: CREATE TABLE IF NOT EXISTS on every start, so the live
// deploy needs no manual step. The documented source of the schema
// is sql/retention.sql.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    await db.query(`CREATE TABLE IF NOT EXISTS loyalty_points (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      order_id INT DEFAULT NULL,
      points INT NOT NULL,
      type VARCHAR(20) NOT NULL DEFAULT 'earn',
      note VARCHAR(255) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL,
      INDEX idx_lp_user (user_id),
      INDEX idx_lp_order_type (order_id, type)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS referrals (
      id INT AUTO_INCREMENT PRIMARY KEY,
      referrer_user_id INT NOT NULL,
      referred_user_id INT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      reward_points INT NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      rewarded_at DATETIME DEFAULT NULL,
      FOREIGN KEY (referrer_user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (referred_user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE KEY uq_referral_friend (referred_user_id),
      INDEX idx_ref_referrer (referrer_user_id)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS abandoned_carts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_key VARCHAR(100) NOT NULL,
      user_id INT DEFAULT NULL,
      email VARCHAR(255) DEFAULT NULL,
      cart_json TEXT NOT NULL,
      restore_token VARCHAR(64) NOT NULL UNIQUE,
      emailed_at DATETIME DEFAULT NULL,
      recovered_at DATETIME DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      INDEX idx_ac_session (session_key),
      INDEX idx_ac_email (email)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS newsletter_subscribers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(255) NOT NULL UNIQUE,
      user_id INT DEFAULT NULL,
      source VARCHAR(50) DEFAULT 'footer',
      subscribed TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS email_campaigns (
      id INT AUTO_INCREMENT PRIMARY KEY,
      subject VARCHAR(255) NOT NULL,
      body_text TEXT NOT NULL,
      audience VARCHAR(20) NOT NULL DEFAULT 'subscribers',
      recipient_count INT NOT NULL DEFAULT 0,
      status VARCHAR(20) NOT NULL DEFAULT 'sending',
      sent_at DATETIME DEFAULT NULL,
      created_by VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS price_drop_alerts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      product_id INT NOT NULL,
      price_from DECIMAL(10,2) NOT NULL,
      price_to DECIMAL(10,2) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      UNIQUE KEY uq_price_drop (user_id, product_id, price_from, price_to)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS winback_offers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      coupon_code VARCHAR(50) NOT NULL,
      issued_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE KEY uq_winback_user (user_id)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS customer_push_subscriptions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      endpoint VARCHAR(500) NOT NULL UNIQUE,
      p256dh VARCHAR(255) NOT NULL,
      auth VARCHAR(255) NOT NULL,
      user_id INT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )`);
    const [uCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'");
    const uNames = new Set((uCols || []).map(c => c.COLUMN_NAME));
    if (!uNames.has('referral_code')) await db.query('ALTER TABLE users ADD COLUMN referral_code VARCHAR(20) DEFAULT NULL');
    const [saCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_alerts'");
    const saNames = new Set((saCols || []).map(c => c.COLUMN_NAME));
    if (!saNames.has('email')) await db.query('ALTER TABLE stock_alerts ADD COLUMN email VARCHAR(255) DEFAULT NULL');
    const [oCols2] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'");
    const oNames2 = new Set((oCols2 || []).map(c => c.COLUMN_NAME));
    for (const [col, def] of [
      ['points_earned', 'INT NOT NULL DEFAULT 0'],
      ['points_redeemed', 'INT NOT NULL DEFAULT 0'],
      ['points_discount', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
      // Checkout admin controls (feat/checkout-admin-controls):
      // the customer's Order Notes, stored with the order.
      ['customer_notes', 'TEXT DEFAULT NULL'],
    ]) if (!oNames2.has(col)) await db.query(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
  } catch (err) {
    console.error('Retention tables skip holo:', err.message);
  }
})();

// ---------- Custom Size Types batch table (feat/size-type-manager) ----------
// Donal's own Size Types (e.g. "Jeans Waist" — 28, 30, 32, 34) live in
// size_type_presets; the four built-ins (Clothing, Shoes, Kids
// Clothing, General) are constants in routes/admin.js and are never
// rows here, so they can never be deleted. Same pattern as the
// retention tables above: CREATE TABLE IF NOT EXISTS on every start,
// so the live deploy needs no manual step. The documented source is
// sql/size_type_presets.sql. Deleting a preset row never touches
// product_options — products keep their stored sizes.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    await db.query(`CREATE TABLE IF NOT EXISTS size_type_presets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      sizes TEXT NOT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_size_type_name (name),
      INDEX idx_size_type_sort (sort_order, id)
    )`);
  } catch (err) {
    console.error('Size type presets table skip holo:', err.message);
  }
})();

// ---------- Admin Ops batch tables (feat/admin-ops, batch 8) ----------
// I1 sessions (persistent login/cart), I5 coupon_uses + coupon limit
// columns, I7 admin_audit_log, I8 weight_delivery_bands, I9
// chat_conversations.unread_admin, I10 search_logs + site_visits,
// I11 flash_offers, I3 order_returns.request_type/admin_note, I15
// users.failed_login_attempts/locked_until/lockout_level (progressive
// login lockout ladder, lib/customer-lockout.js). Same pattern as the
// retention tables above: CREATE TABLE IF NOT EXISTS on every start,
// guarded column adds — the documented source is sql/admin_ops.sql.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    await db.query(`CREATE TABLE IF NOT EXISTS sessions (
      session_id VARCHAR(128) NOT NULL PRIMARY KEY,
      expires INT UNSIGNED NOT NULL,
      data TEXT,
      INDEX idx_sessions_expires (expires)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS admin_audit_log (
      id INT AUTO_INCREMENT PRIMARY KEY,
      admin_id INT DEFAULT NULL,
      admin_email VARCHAR(255) DEFAULT NULL,
      action VARCHAR(100) NOT NULL,
      entity_type VARCHAR(50) DEFAULT NULL,
      entity_id VARCHAR(100) DEFAULT NULL,
      details TEXT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_audit_admin (admin_email, created_at),
      INDEX idx_audit_action (action, created_at)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS coupon_uses (
      id INT AUTO_INCREMENT PRIMARY KEY,
      coupon_id INT NOT NULL,
      coupon_code VARCHAR(100) NOT NULL,
      user_id INT DEFAULT NULL,
      order_id INT DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_cu_coupon (coupon_id),
      INDEX idx_cu_coupon_user (coupon_id, user_id)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS weight_delivery_bands (
      id INT AUTO_INCREMENT PRIMARY KEY,
      zone_slug VARCHAR(100) DEFAULT NULL,
      max_weight_kg DECIMAL(8,2) NOT NULL,
      charge DECIMAL(10,2) NOT NULL,
      sort_order INT NOT NULL DEFAULT 0,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS flash_offers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      title VARCHAR(255) DEFAULT NULL,
      discount_percent DECIMAL(5,2) DEFAULT NULL,
      sale_price DECIMAL(10,2) DEFAULT NULL,
      starts_at DATETIME DEFAULT NULL,
      ends_at DATETIME DEFAULT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      INDEX idx_flash_product (product_id, is_active, ends_at)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS search_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      term VARCHAR(100) NOT NULL,
      session_key VARCHAR(100) DEFAULT NULL,
      user_id INT DEFAULT NULL,
      results_count INT NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_search_term (term, created_at)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS site_visits (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_key VARCHAR(100) NOT NULL,
      visit_date DATE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_visit_session_day (session_key, visit_date),
      INDEX idx_visit_date (visit_date)
    )`);
    // Visitor analytics (fix/visitor-analytics-live, PR #141): last_seen_at
    // drives "Online now" (active in the last 5 minutes); the details
    // table stores ONE row per session per day — the first page of that
    // day, device, browser and referrer HOST only (never full URLs or
    // query strings). Both are created here so a fresh deploy works;
    // the guarded column add below covers a DB from before this PR.
    // Visitor GeoIP (fix/visitor-geoip-country-city, PR #142): the
    // details row also carries country_code, country_name and city,
    // looked up once per session per day from the local MaxMind
    // GeoLite2-City database. Only the derived country/city is stored
    // on that row — the raw IP address is never stored there.
    // Live visitors detail (fix/live-visitors-detail, PR #143): the
    // site_visits row also carries ip_address + last_page, written by
    // the throttled touch — visible only to admins on /admin/analytics,
    // never on customer-facing pages, never in the CSV export, and
    // never written to any log file.
    await db.query(`CREATE TABLE IF NOT EXISTS site_visit_details (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_key VARCHAR(100) NOT NULL,
      visit_date DATE NOT NULL,
      first_path VARCHAR(255) NOT NULL DEFAULT '/',
      device VARCHAR(20) NOT NULL DEFAULT 'Desktop',
      browser VARCHAR(20) NOT NULL DEFAULT 'Other',
      referrer_host VARCHAR(255) DEFAULT NULL,
      country_code VARCHAR(2) DEFAULT NULL,
      country_name VARCHAR(100) DEFAULT NULL,
      city VARCHAR(100) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_visit_details_session_day (session_key, visit_date),
      INDEX idx_visit_details_date (visit_date)
    )`);
    const colsOf = async (table) => {
      const [cols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [table]);
      return new Set((cols || []).map(c => c.COLUMN_NAME));
    };
    const addCols = async (table, cols) => {
      const have = await colsOf(table);
      for (const [col, def] of cols) {
        if (!have.has(col)) await db.query(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
      }
    };
    await addCols('coupons', [
      ['max_total_uses', 'INT DEFAULT NULL'],
      ['max_uses_per_customer', 'INT DEFAULT NULL'],
      ['min_order_amount', 'DECIMAL(10,2) DEFAULT NULL'],
    ]);
    await addCols('order_returns', [
      ['request_type', "VARCHAR(20) NOT NULL DEFAULT 'return'"],
      ['admin_note', 'VARCHAR(500) DEFAULT NULL'],
    ]);
    await addCols('chat_conversations', [
      ['unread_admin', 'INT NOT NULL DEFAULT 0'],
    ]);
    await addCols('users', [
      ['failed_login_attempts', 'INT NOT NULL DEFAULT 0'],
      ['locked_until', 'DATETIME DEFAULT NULL'],
      ['lockout_level', 'INT NOT NULL DEFAULT 0'],
    ]);
    // Visitor analytics (fix/visitor-analytics-live, PR #141): last_seen_at
    // on the pre-existing table — add-if-missing, same guarded pattern.
    // Live visitors detail (fix/live-visitors-detail, PR #143): the IP
    // address + last page seen, written on the throttled touch (at most
    // once per session per 10 seconds) for the admin live-visitors list.
    await addCols('site_visits', [
      ['last_seen_at', 'DATETIME DEFAULT NULL'],
      ['ip_address', 'VARCHAR(45) DEFAULT NULL'],
      ['last_page', 'VARCHAR(255) DEFAULT NULL'],
    ]);
    // Visitor GeoIP (fix/visitor-geoip-country-city, PR #142): country
    // + city on the details table — add-if-missing, same pattern, so a
    // DB from before this PR gets the columns on the next boot.
    await addCols('site_visit_details', [
      ['country_code', 'VARCHAR(2) DEFAULT NULL'],
      ['country_name', 'VARCHAR(100) DEFAULT NULL'],
      ['city', 'VARCHAR(100) DEFAULT NULL'],
    ]);
  } catch (err) {
    console.error('Admin Ops tables skip holo:', err.message);
  }
})();

// ---------- Payments & messaging batch tables (feat/payments-messaging, batch 9) ----------
// E1 gateway_payment_attempts (every init + callback, so a gateway
// order's payment story is visible) + orders.gateway_* columns
// (the validated tran/val ids of a PAID gateway order — NULL
// until validation succeeds); I12 backups (run history). Same
// pattern as the batches above: CREATE TABLE IF NOT EXISTS on
// every start, guarded column adds — the documented source is
// sql/payments_messaging.sql. The daily backup timer starts here
// too (lib/backups.js scheduleDailyBackups): one backup shortly
// after boot when today has none yet, then every 24h.
(async () => {
  // Migrations gated (see RUN_BOOT_MIGRATIONS above); the backup
  // schedule below still runs in every worker — its own lock
  // picks the single runner.
  if (RUN_BOOT_MIGRATIONS) try {
    const db = require('./config/db');
    await db.query(`CREATE TABLE IF NOT EXISTS gateway_payment_attempts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      tran_id VARCHAR(100) DEFAULT NULL,
      val_id VARCHAR(100) DEFAULT NULL,
      status VARCHAR(50) DEFAULT NULL,
      amount DECIMAL(10,2) DEFAULT NULL,
      currency VARCHAR(10) DEFAULT NULL,
      validated TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_gpa_order (order_id),
      INDEX idx_gpa_tran (tran_id)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS backups (
      id INT AUTO_INCREMENT PRIMARY KEY,
      filename VARCHAR(255) DEFAULT NULL,
      size_bytes BIGINT NOT NULL DEFAULT 0,
      triggered_by VARCHAR(20) DEFAULT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'ok',
      error VARCHAR(500) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_backups_created (created_at)
    )`);
    const [oCols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'");
    const oNames = new Set((oCols || []).map(c => c.COLUMN_NAME));
    for (const [col, def] of [
      ['gateway_tran_id', 'VARCHAR(100) DEFAULT NULL'],
      ['gateway_val_id', 'VARCHAR(100) DEFAULT NULL'],
      ['gateway_status', 'VARCHAR(50) DEFAULT NULL'],
    ]) if (!oNames.has(col)) await db.query(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
  } catch (err) {
    console.error('Payments & messaging tables skip holo:', err.message);
  }
  try {
    const db = require('./config/db');
    const backups = require('./lib/backups');
    let retentionDays = 14;
    try {
      const [[row]] = await db.query("SELECT setting_value FROM settings WHERE setting_key = 'backup_retention_days'");
      retentionDays = parseInt(row && row.setting_value, 10) || 14;
    } catch (e) { /* default 14 days */ }
    backups.scheduleDailyBackups({ appRoot: __dirname, db, retentionDays });
  } catch (err) {
    console.error('Daily backup schedule skip holo:', err.message);
  }
})();

// ---------- WHMCS-style admin (fix/whmcs-style-admin): customer notes + ticket status ----------
// Additive columns only, safe defaults — a missing table/column only logs,
// the server never crashes on it.
//   users.notes — admin note on a customer, shown on the customer-detail Notes tab.
//   contact_messages.status / reply / replied_at — messages work ticket-style
//   (Open / Answered / Closed); is_read stays in sync (Open = unread).
//   Old messages are backfilled: is_read=1 -> 'answered', else 'open'.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    const colsOf = async (table) => {
      const [cols] = await db.query("SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ", [table]);
      return new Set((cols || []).map(c => c.COLUMN_NAME));
    };
    const userCols = await colsOf('users');
    if (!userCols.has('notes')) await db.query('ALTER TABLE users ADD COLUMN notes TEXT DEFAULT NULL');
    const msgCols = await colsOf('contact_messages');
    if (!msgCols.has('status')) await db.query("ALTER TABLE contact_messages ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT 'open'");
    if (!msgCols.has('reply')) await db.query('ALTER TABLE contact_messages ADD COLUMN reply TEXT DEFAULT NULL');
    if (!msgCols.has('replied_at')) await db.query('ALTER TABLE contact_messages ADD COLUMN replied_at DATETIME DEFAULT NULL');
    await db.query("UPDATE contact_messages SET status = 'answered' WHERE is_read = 1 AND status = 'open'");
  } catch (err) {
    console.error('WHMCS-style columns skip holo:', err.message);
  }
})();

// ---------- Admin account DB-te seed kora (.env theke) ----------
// Age Admin login shudhu .env-er ADMIN_EMAIL/ADMIN_PASSWORD diye hoto.
// Forgot Password feature-er jonno DB-te thakte hobe (kokhono update
// korte hobe), tai server start howar shomoy "admins" table khali thakle
// .env-er value diye ekbar seed kore neya hoy. Table-e already row thakle
// kichu change hoy na (email/password change korte hobe Forgot Password
// diye, .env change kore na).
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    const bcrypt = require('bcryptjs');
    const [rows] = await db.query('SELECT COUNT(*) AS cnt FROM admins');
    if (rows[0].cnt === 0 && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      const hashed = await bcrypt.hash(process.env.ADMIN_PASSWORD, 10);
      await db.query('INSERT INTO admins (email, password) VALUES (?, ?)', [process.env.ADMIN_EMAIL, hashed]);
      console.log('Admin account DB-te seed kora holo (.env theke):', process.env.ADMIN_EMAIL);
    }
  } catch (err) {
    // "admins" table na thakle (update.sql run kora hoyni) shudhu log kore
    // rakhbo — purono .env-based login ekhono kaj korbe, server crash korbe na
    console.error('Admin seed skip holo (sql/update.sql run kora hoyeche kina check koro):', err.message);
  }
})();

// ---------- Startup content fixes (fix/full-width-hero-cleanup) ----------
// Hero copy + product-er naam-er banan + product descriptions — DB-te save
// thaka purono value HUBOHU mille tobei bodlay (lib/startup-content-fixes.js
// dekhun); product descriptions bodlay shudhu id mille ar stored value-te
// Bangla script thakle.
// Settings/product table na thakle ba query fail korle shudhu log hobe,
// server crash korbe na — live site-er kono khoti hobe na.
(async () => {
  if (!RUN_BOOT_MIGRATIONS) return;
  try {
    const db = require('./config/db');
    await fixHeroCopy(db);
    await fixProductName(db);
    await fixFooterAbout(db);
    await fixDeliveryTimeText(db);
    await fixProductDescriptions(db);
  } catch (err) {
    console.error('Startup content fixes skip holo:', err.message);
  }
})();

// Reverse proxy (Nginx/Cloudflare)-r pichone chalale, eta na thakle req.ip
// shobsomoy proxy-r nijer IP dekhabe, real visitor-er IP na. Eta thakle
// Nginx-er "X-Forwarded-For" header theke real IP niye nibe (Admin login
// lockout thik IP dhore kaj korar jonno eta joruri).
app.set('trust proxy', 1);

// ---------- View Engine ----------
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
// Resource fix: Express only caches compiled EJS templates when
// NODE_ENV=production; if the host app is not flagged production,
// every render recompiles the header/footer/widget partials.
// Templates only change on deploy (which restarts the app), so
// cache them in every mode except explicit development.
if (process.env.NODE_ENV !== 'development') app.set('view cache', true);

// ---------- Security Headers (Helmet) ----------
// CSP (feat/admin-ops, I14): the policy lives in lib/admin-ops.js.
// Inline scripts/styles are still allowed ('unsafe-inline') because
// the EJS views use them everywhere — the policy still blocks object
// embeds, framing and off-site form posts. HSTS stays off (same as
// before — the live server terminates TLS in front of the app).
const { cspPolicy } = require('./lib/admin-ops');
app.use(helmet({ contentSecurityPolicy: { directives: Object.fromEntries(cspPolicy().split('; ').map((d) => { const [k, ...v] = d.split(' '); return [k, v]; })) }, hsts: false }));
// Camera/mic/screen-share for the live-chat call bar, this origin
// only (fix/chat-call-audit) — explicit so a restrictive host-level
// Permissions-Policy cannot silently kill getUserMedia.
app.use((req, res, next) => {
  res.setHeader('Permissions-Policy',
    'camera=(self), microphone=(self), display-capture=(self)');
  next();
});

// ---------- HTTPS Force Redirect (SSL thik moto kaj korle-i .env e
// FORCE_HTTPS=true kore চালু korben, nahole site বন্ধ হয়ে jete pare) ----------
if (process.env.FORCE_HTTPS === 'true') {
  app.use((req, res, next) => {
    if (!req.secure) {
      return res.redirect(301, `https://${req.headers.host}${req.url}`);
    }
    next();
  });
}

// ---------- Middleware ----------
// Halka in-memory rate limiter (kono notun dependency chara): login / signup /
// checkout-e ek IP theke brute-force ba spam order atkanor jonno. Admin login-er
// nijer lockout (routes/admin.js) etar sathe alada vabe kaj kore.
function createRateLimiter({ windowMs, max, message }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [ip, h] of hits) if (h.resetAt <= now) hits.delete(ip);
  }, windowMs).unref();
  return (req, res, next) => {
    if (req.method !== 'POST') return next();
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const h = hits.get(ip) || { count: 0, resetAt: now + windowMs };
    if (h.resetAt <= now) { h.count = 0; h.resetAt = now + windowMs; }
    h.count += 1;
    hits.set(ip, h);
    if (h.count > max) return res.status(429).send(message);
    next();
  };
}
app.use(createRateLimiter({
  windowMs: 15 * 60 * 1000, max: 60,
  message: 'Too many requests — please try again in 15 minutes.'
}));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(createStaticMiddleware(path.join(__dirname, 'public')));
app.use(cookieParser());

// SESSION_SECRET na thakle production-e server chalano jabe na — hardcoded
// secret diye chalale jekono session forge kora jeto (age 'change_this_secret'
// chilo, seta sorano holo). Development-e ekbar-er jonno random secret banano hoy.
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Set SESSION_SECRET in .env — the server cannot run in production without it.');
  }
  console.warn('WARNING: SESSION_SECRET set kora nei — development-er jonno temporary random secret use hocche. Live-e obosshoi .env-e lomba random secret dite hobe.');
}
const sessionMiddleware = session({
  secret: sessionSecret || crypto.randomBytes(32).toString('hex'),
  resave: false,
  // Resource fix: was true — every cookieless request (crawler,
  // health check, server-to-server call) wrote a fresh MySQL
  // session row. Unmodified new sessions are no longer saved;
  // anything that stores data (cart, login, CSRF token on a real
  // browser page) still persists exactly as before.
  saveUninitialized: false,
  // I1 (feat/admin-ops): sessions live in MySQL (lib/mysql-session-store.js),
  // so a deploy restart no longer logs out admins or empties carts.
  // If the sessions table/DB is unavailable, the store falls back to
  // in-memory sessions for that call and retries MySQL later — the
  // site never fails to start because of sessions.
  store: (() => { try { return new (require('./lib/mysql-session-store'))(); } catch (e) { console.error('MySQL session store init failed — using in-memory sessions:', e.message); return undefined; } })(),
  cookie: {
    maxAge: 1000 * 60 * 60 * 24, // 1 din
    secure: process.env.FORCE_HTTPS === 'true' // HTTPS chalu thakle-i cookie-o শুধু HTTPS-e jabe
  }
});
// Resource fix: /api/chat/* is server-to-server (chat service ->
// shop, shared-secret guarded, JSON only) — it never reads or
// writes a shop session, so skip the session store round-trip
// (and the global settings/menu queries below) for it entirely.
app.use((req, res, next) => {
  if (req.path.startsWith('/api/chat/')) return next();
  return sessionMiddleware(req, res, next);
});

// ---------- Persistent Chat ID (long-lived cookie, session theke alada —
// jate server restart hoile o customer er chat history harai na jay) ----------
// fix/chat-subdomain-service: the chat identifier must work across
// goince.com subdomains, so on a goince.com host the cookie is set
// with Domain=.goince.com (the widget on goince.com and the service
// on chat.goince.com then see the same identifier and history
// persists). Any other host (localhost, dev) keeps a host-only
// cookie, so local testing still works.
app.use((req, res, next) => {
  if (!req.cookies.goince_chat_id) {
    const chatId = crypto.randomBytes(16).toString('hex');
    const cookieOptions = { maxAge: 365 * 24 * 60 * 60 * 1000 }; // 1 bochor
    const host = String(req.hostname || '');
    if (host === 'goince.com' || host.endsWith('.goince.com')) cookieOptions.domain = '.goince.com';
    res.cookie('goince_chat_id', chatId, cookieOptions);
    req.chatId = chatId;
  } else {
    req.chatId = req.cookies.goince_chat_id;
  }
  next();
});


// Resource fix: shop phone + site settings + category menu used to
// cost three DB queries on EVERY dynamic request. They change only
// when the admin saves settings/categories, so load them through a
// 3-second single-flight cache (lib/cached-loader.js); the settings
// save routes invalidate it, so an admin change still shows on the
// very next page. A failed load is not cached (defaults + retry).
const { createCachedLoader } = require('./lib/cached-loader');
const loadSiteChrome = createCachedLoader(async () => {
  const db = require('./config/db');
  const [[row]] = await db.query("SELECT setting_value FROM settings WHERE setting_key = 'shop_phone'");
  const shopPhone = row ? row.setting_value : (process.env.SHOP_PHONE || '+8801XXXXXXXXX');
  const [srows] = await db.query(
    `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${SITE_SETTING_KEYS.map(() => '?').join(',')})`,
    SITE_SETTING_KEYS);
  const siteSettings = { ...SITE_SETTING_DEFAULTS };
  srows.forEach(r => { siteSettings[r.setting_key] = r.setting_value || ''; });
  if (!siteSettings.logo_url) siteSettings.logo_url = SITE_SETTING_DEFAULTS.logo_url;
  if (!siteSettings.favicon_url) siteSettings.favicon_url = SITE_SETTING_DEFAULTS.favicon_url;
  if (!siteSettings.og_image_url) siteSettings.og_image_url = SITE_SETTING_DEFAULTS.og_image_url;
  if (!siteSettings.hero_title) siteSettings.hero_title = SITE_SETTING_DEFAULTS.hero_title;
  if (!siteSettings.hero_subtitle) siteSettings.hero_subtitle = SITE_SETTING_DEFAULTS.hero_subtitle;
  let menuCategories = [];
  let menuById = {};
  try {
    const [catRows] = await db.query(
      `SELECT categories.*, COUNT(products.id) AS product_count
       FROM categories
       LEFT JOIN products ON products.category_id = categories.id
       GROUP BY categories.id
       ORDER BY categories.is_featured DESC, categories.sort_order ASC, categories.id ASC`);
    menuCategories = buildMenuTree(catRows);
    menuById = buildMenuById(menuCategories);
  } catch (menuErr) {
    menuCategories = [];
    menuById = {};
  }
  // Live Chat Connection (DB first, .env fallback): secret read
  // separately, kept server-side only, never in siteSettings/views.
  let chatServiceUrl = '';
  try {
    const [crows] = await db.query(
      "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('chat_service_url','chat_service_secret','live_chat_enabled','email_user','email_pass','email_smtp_host','email_smtp_port','vapid_public_key','vapid_private_key')");
    const cmap = {}; crows.forEach(r => { cmap[r.setting_key] = r.setting_value || ''; });
    const cs = require('./lib/chat-service');
    cs.setChatDbSettings(cmap);
    // Messaging keys saved in Admin > Settings > Messages win over
    // .env for the mailer + admin push. Server-side only — these
    // values never enter siteSettings/views.
    require('./config/email').setEmailDbSettings(cmap);
    require('./config/push').setPushDbSettings(cmap);
    chatServiceUrl = cs.chatServiceBaseUrl() || '';
  } catch (e) { chatServiceUrl = require('./lib/chat-service').chatServiceBaseUrl() || ''; }
  return { shopPhone, siteSettings, menuCategories, menuById, chatServiceUrl };
}, 3000);
app.locals.invalidateSiteChrome = () => loadSiteChrome.invalidate();

// ---------- Global view variables (shob view e automatic available thakbe) ----------
app.use(async (req, res, next) => {
  if (req.path.startsWith('/api/chat/')) {
    // Server-to-server JSON (see session skip above): no view is
    // rendered, so none of the locals below are needed.
    res.locals.siteSettings = { ...SITE_SETTING_DEFAULTS };
    res.locals.menuCategories = [];
    res.locals.menuById = {};
    res.locals.shopPhone = process.env.SHOP_PHONE || '+8801XXXXXXXXX';
    res.locals.chatServiceUrl = '';
    return next();
  }
  // fix/staff-permission-refresh: permissions used to be resolved once at
  // login and cached in the session, so a grant donal made while a staff
  // member was logged in never reached them until re-login. Re-read the
  // admin's role + permissions from the DB on every admin request, so
  // grants, role changes and deletions take effect on the very next
  // click. Shop pages are untouched (1–2 small indexed queries, admin
  // requests only). A deleted admin is logged out here, before any
  // guard runs. refreshAdminSession never throws.
  if (req.path.startsWith('/admin') && req.session && req.session.isAdmin) {
    await refreshAdminSession(require('./config/db'), req);
  }
  res.locals.userName = req.session.userName || null;
  // Customer email (fix/header-account-menu): the profile dropdown's
  // account header shows it — set at login/signup, refreshed on email
  // change; the header never queries the DB for it.
  res.locals.userEmail = req.session.userEmail || null;
  res.locals.adminRole = req.session.adminRole || 'owner';
  // Permissions of the signed-in admin (custom roles, fix/custom-roles-permissions).
  // Set at login; an old session without it falls back to the legacy role string.
  res.locals.adminPermissions = Array.isArray(req.session.adminPermissions)
    ? req.session.adminPermissions
    : ((SYSTEM_ROLE_PERMISSIONS[(req.session.adminRole || 'owner').toLowerCase()] || SYSTEM_ROLE_PERMISSIONS.staff).slice());
  res.locals.adminEmail = req.session.adminEmail || null;
  // Profile display name + photo (fix/admin-profile-photo): set at login,
  // refreshed when the profile is saved — the header never queries the DB.
  res.locals.adminDisplayName = req.session.adminDisplayName || null;
  res.locals.adminPhotoUrl = req.session.adminPhotoUrl || null;
  // Customer profile photo (fix/customer-profile-section): set at login,
  // refreshed when the customer saves a photo — the shop header avatar
  // never queries the DB.
  res.locals.userPhotoUrl = req.session.userPhotoUrl || null;
  res.locals.cartCount = (req.session.cart || []).reduce((sum, item) => sum + item.quantity, 0);
  // Newsletter signup flash (feat/retention, F7): the footer form
  // POSTs from any page, so the "thanks" note rides one redirect in
  // the session and the footer shows it once, then it is cleared.
  res.locals.newsletterMsg = (req.session && req.session.newsletterMsg) || null;
  if (req.session) delete req.session.newsletterMsg;
  // I10 (feat/admin-ops): one real visit row per session per day
  // (Asia/Dhaka date), for the Analytics funnel. Once per session
  // per day only — the flag rides in the (now persistent) session,
  // so this costs one INSERT a day per visitor, never per page.
  // Admin pages and API calls are not counted as shop visits.
  // Visitor analytics (fix/visitor-analytics-live, PR #141): the
  // daily INSERT also stamps last_seen_at (so a brand-new visitor is
  // "online now" from their very first page view), the first page of
  // the day is recorded once (page/device/browser/referrer host only,
  // bots skipped), and last_seen_at is refreshed throttled — at most
  // once every 10 seconds per session — on every shop GET. All of it
  // is fire-and-forget inside try/catch: visit logging can never
  // break or slow a shop page.
  try {
    // Resource fix: known crawlers send no cookie back, so the
    // session flag never stuck and EVERY crawled page wrote a new
    // session + visit row. Crawlers are already excluded from
    // live/details analytics; skip their visit row too (the funnel
    // then counts people, not bots).
    // fix/admin-fix2: skip the BROADER bot list (isBot), not just
    // crawlers — WhatsApp/Telegram link previews, headless browsers
    // and uptime checkers were still creating visit rows and
    // inflating the visitor counts. Admin pages are excluded above
    // anyway, so a headless admin tool loses nothing. Historical
    // rows store no user-agent and cannot be re-filtered.
    if (req.session && req.sessionID && req.method === 'GET' && !req.path.startsWith('/admin') && !req.path.startsWith('/api/')
      && !va.isBot(req.get ? req.get('User-Agent') : '')) {
      const dhakaDay = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
      if (req.session.visitLoggedDay !== dhakaDay) {
        req.session.visitLoggedDay = dhakaDay;
        const dbVisit = require('./config/db');
        dbVisit.query('INSERT INTO site_visits (session_key, visit_date, last_seen_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE last_seen_at = NOW()', [String(req.sessionID), dhakaDay]).catch(() => {});
        va.logFirstPageOfDay(dbVisit, req, dhakaDay);
      }
      va.touchLastSeen(require('./config/db'), req);
    }
  } catch (e) { /* visit logging never breaks a page */ }
  // Mini-cart drawer (fix/mini-cart-drawer-hover): the shop footer
  // partial is on every shop page, so the drawer needs the cart LINES
  // + subtotal without a new query or route — the session cart already
  // carries name/price/image/quantity/variantLabel/cartKey (set at
  // add-to-cart), and checkout computes its subtotal from the same
  // session data. Admin pages never render the shop footer, so skip
  // them. (No DB hit here: cartCount above is session-only too.)
  if (!req.path.startsWith('/admin')) {
    res.locals.miniCart = req.session.cart || [];
    res.locals.miniCartSubtotal = res.locals.miniCart.reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 0), 0);
  }

  // Shop phone + site settings + category menu: 3-second cached
  // load (loadSiteChrome above), invalidated on settings save, so
  // Admin Panel changes still take effect without a restart.
  // siteSettings is cloned per request — the delivery-days rewrite
  // below mutates it and must never poison the cached copy.
  try {
    const chrome = await loadSiteChrome();
    res.locals.shopPhone = chrome.shopPhone;
    res.locals.siteSettings = { ...chrome.siteSettings };
    res.locals.menuCategories = chrome.menuCategories;
    res.locals.menuById = chrome.menuById;
    // fix/chat-subdomain-service: base URL of the separate chat
    // service ('' before the cPanel deploy) — the widget partial and
    // the admin Live Chat link read this; the secret never reaches a
    // view (lib/chat-service.js keeps it server-side only).
    res.locals.chatServiceUrl = chrome.chatServiceUrl || '';
  } catch (err) {
    res.locals.shopPhone = process.env.SHOP_PHONE || '+8801XXXXXXXXX';
    res.locals.siteSettings = { ...SITE_SETTING_DEFAULTS };
    res.locals.menuCategories = [];
    res.locals.menuById = {};
    res.locals.chatServiceUrl = require('./lib/chat-service').chatServiceBaseUrl() || '';
  }

  // Delivery-day text (fix/delivery-days-follow-setting): Admin >
  // Settings > Delivery ("Product Page Delivery Info") is the SINGLE
  // source of truth for every delivery-day mention on the site.
  // Derived once per request from the settings just loaded, so a
  // change there updates the homepage, product FAQ, checkout, cart,
  // policies and meta text on the very next page load — no restart,
  // no other edit. The two shipped free-text defaults that mention
  // the days (hero subtitle, footer "About") follow the setting
  // ONLY while they still hold the shipped default wording — text
  // the admin wrote himself is never rewritten.
  const _pdNorm = pd.normalizeProductDeliverySettings(res.locals.siteSettings);
  res.locals.deliveryDaysText = pd.deliveryDaysText(_pdNorm);
  res.locals.deliveryDaysShort = pd.deliveryDaysShort(_pdNorm);
  res.locals.deliveryInsideWindow = pd.deliveryZoneWindow(_pdNorm, 'inside_dhaka');
  res.locals.deliveryOutsideWindow = pd.deliveryZoneWindow(_pdNorm, 'outside_dhaka');
  res.locals.deliveryWindowLabels = pd.deliveryWindowLabels(_pdNorm);
  res.locals.deliveryCutoffLabel = pd.cutoffLabel(_pdNorm);
  res.locals.defaultMetaDescription = `Goince - Online shop in Bangladesh. Cash on Delivery, delivery in ${res.locals.deliveryDaysShort}.`;
  if (res.locals.siteSettings.hero_subtitle === SITE_SETTING_DEFAULTS.hero_subtitle) {
    res.locals.siteSettings.hero_subtitle = `Delivery in ${res.locals.deliveryDaysShort}. Every order is confirmed by phone before dispatch.`;
  }
  if (res.locals.siteSettings.footer_about === SITE_SETTING_DEFAULTS.footer_about) {
    res.locals.siteSettings.footer_about = `Online shop in Bangladesh — Cash on Delivery, delivery in ${res.locals.deliveryDaysShort}.`;
  }

  // Mini-cart drawer-er delivery line (feat/cart-buying, B4): sob
  // item Free Delivery hole "Free delivery ✓", na hole zone charge
  // (settings theke — ৳60/৳120 default; partial-ta nijei hisab
  // kore item-er freeDelivery flag theke, ekhane shudhu charge
  // dutoi deya hoy; kono notun query na — settings query-ta
  // uporei hoyeche).
  if (!req.path.startsWith('/admin')) {
    const _dc = (k, fb) => { const v = parseFloat(res.locals.siteSettings[k]); return Number.isFinite(v) ? v : fb; };
    res.locals.miniCartDeliveryInside = _dc('delivery_charge_inside', 60);
    res.locals.miniCartDeliveryOutside = _dc('delivery_charge_outside', 120);
  }

  // Search engines (Google) logo/favicon dekhate absolute URL chay, tai
  // logo/favicon/og-image-er absolute version ekhane banano hoy. trust proxy
  // on ache, tai req.protocol live-e https hobe (https://goince.com).
  res.locals.siteUrl = req.protocol + '://' + req.get('host');
  const toAbsUrl = (u) => {
    if (!u) return '';
    if (/^https?:\/\//i.test(u)) return u;
    return res.locals.siteUrl + (u.startsWith('/') ? u : '/' + u);
  };
  res.locals.siteLogoAbs = toAbsUrl(res.locals.siteSettings.logo_url);
  res.locals.siteFaviconAbs = toAbsUrl(res.locals.siteSettings.favicon_url);
  res.locals.siteOgImageAbs = toAbsUrl(res.locals.siteSettings.og_image_url);
  res.locals.pageUrl = res.locals.siteUrl + req.originalUrl;
  res.locals.isHomePage = req.path === '/' && !req.query.category && !req.query.search;

  next();
});

// ---------- Favicon at /favicon.ico ----------
// Google search-e favicon dekhate /favicon.ico-teo logo thakte hoy —
// Google default-e ei URL-tai khoje, tai ekhane file na thakle globe icon
// dekhay. Admin > Settings-e je favicon set kora, setai ekhane serve kora
// hoy (local file hole direct, baire-r URL hole redirect), jate Settings
// theke favicon bodlale /favicon.ico-o shathe shathe bodle jay.
app.get('/favicon.ico', (req, res) => {
  const fav = (res.locals.siteSettings && res.locals.siteSettings.favicon_url) || '/icons/icon-192.png';
  if (/^https?:\/\//i.test(fav)) return res.redirect(fav);
  const publicDir = path.join(__dirname, 'public');
  const file = path.join(publicDir, fav.replace(/^\/+/, ''));
  if (!file.startsWith(publicDir)) return res.redirect('/icons/icon-192.png');
  res.sendFile(file, (err) => {
    if (err) res.redirect('/icons/icon-192.png');
  });
});

// ---------- CSRF protection (session token; shob POST form-e hidden _csrf field lage) ----------
// E1 (feat/payments-messaging): SSLCommerz posts back to the four
// /payment/* callback URLs from ITS OWN servers — no session, no
// CSRF token. They are exempt here and safe without it: the only
// thing a callback does is validate a val_id against SSLCommerz's
// own server and mark an order paid on a VALID amount/tran_id
// match — a forged callback can never pay an order, because the
// server-side validation would fail.
// '/api/chat/order-status' + '/api/chat/email-webhook' (Phase 3
// away alerts / transcripts) + '/api/chat/knowledge' (auto-reply
// live shop facts) are the same shape: the chat service
// posts them server-to-server with the shared CHAT_SERVICE_SECRET
// header (lib/chat-shop-api.js) — no session, no CSRF token, and
// the secret check inside the handler is the guard.
const GATEWAY_CALLBACK_PATHS = new Set(['/payment/success', '/payment/fail', '/payment/cancel', '/payment/ipn', '/api/chat/order-status', '/api/chat/email-webhook', '/api/chat/knowledge', '/api/chat/create-order', '/api/chat/settings-webhook']);
app.use((req, res, next) => {
  if (GATEWAY_CALLBACK_PATHS.has(req.path)) return next();
  return csrfProtection(req, res, next);
});

// ---------- Routes ----------
app.use('/', shopRoutes);
app.use('/', authRoutes);
app.use('/', chatRoutes);
app.use('/admin', adminRoutes);

// ---------- 404 Handler ----------
app.use((req, res) => {
  res.status(404).render('404', { siteName: 'Goince', pageTitle: 'Page Not Found - Goince' });
});

// ---------- GLOBAL ERROR HANDLER ----------
// Kono route e error hole (jemon Database e kono column na thakle) ei jaygay
// dhora porbe, server crash korbe na — shudhu ei error page ta dekhabe.
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  const detail = err.sqlMessage ? `<p><strong>Database error:</strong> ${err.sqlMessage}</p>
    <p>It looks like the <code>sql/update.sql</code> file was not run correctly the last time. Try this command:<br><code>mysql -u root -p -f goince_db < sql/update.sql</code></p>` : '';
  res.status(500).send(`
    <div style="font-family:sans-serif; max-width:600px; margin:60px auto; padding:20px;">
      <h1>😕 Something went wrong</h1>
      <p>The server did not crash — only this request failed.</p>
      ${detail}
      <a href="/" style="color:#f0a500; font-weight:bold;">&larr; Back to homepage</a>
    </div>
  `);
});

// ---------- Start Server ----------
const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Goince server running at http://localhost:${PORT}`);
});
// fix/process-cause: a request that never finishes arriving
// (stuck client, slow-loris) held its worker for Node's default
// 300s, and the host spawned replacement workers. 120s to
// receive a whole request (uploads here are <=5MB) and 60s for
// headers is generous.
server.requestTimeout = 120000;
server.headersTimeout = 60000;
// fix/process-fix3: free the entry process sooner after a
// response (Node default keep-alive 5s). LiteSpeed proxies
// each visitor connection; a shorter idle hold means fewer
// workers look busy and fewer replacements get spawned.
server.keepAliveTimeout = 2000;
// fix/process-fix3: idle/old/high-request workers exit
// gracefully so the host respawns a fresh lean worker instead
// of piling up thread-heavy old ones (LiteSpeed gives the
// account no worker-count knob; see lib/worker-recycle.js).
// Never while a request or a tracked helper job is running.
try {
  const { createWorkerRecycler } = require('./lib/worker-recycle');
  const processControl = require('./lib/process-control');
  createWorkerRecycler({
    canRecycle: () => processControl.listChildren().length === 0,
  }).attach(server);
} catch (e) {
  console.error('Worker recycle init failed (continuing without it):', e.message);
}
