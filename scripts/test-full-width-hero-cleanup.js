// Full-width desktop + hero copy + shop cleanup (fix/full-width-hero-cleanup)
// — stubbed-DB smoke test.
//
// No live MySQL needed: config/db is stubbed in the require cache, the real
// server.js + routers + EJS render over real HTTP on a throwaway port.
// Checks:
//   1. Startup content fixes (lib/startup-content-fixes.js) against a fake
//      in-memory DB: 'Hi' / Banglish subtitle -> new Bangla copy, custom
//      titles untouched, second run is a no-op; product-name typo fixed
//      only for the exact old name.
//   2. Empty-category filtering (lib/categories.js buildMenuTree) with
//      live-like rows: Seasonal Products + all its 0-product children gone,
//      Home Decor (0) gone, top-level Winter Collection (1) stays, a parent
//      whose child has products (Home Appliances, total 3) stays, hidden
//      categories still pruned.
//   3. HTTP: homepage + product page render 200; homepage shows the new
//      Bangla hero title/subtitle (defaults, stub returns no stored
//      settings) and no <h1>Hi</h1>; menu/pills show only non-empty
//      categories; hero caption + price-filter placeholders/aria-labels
//      present; served CSS has the desktop full-width container, the hero
//      caption wrap fix, and the WhatsApp scroll-hide at <=1024px; mobile
//      (<=768px) container padding unchanged; CSS braces balanced.
//   4. Direct EJS render of index.ejs (homepage + header + footer) with a
//      hero product: caption, pills and price filter render.
//
// Run:  node scripts/test-full-width-hero-cleanup.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const util = require('util');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');

const PORT = process.env.TEST_PORT || '3458';
process.env.PORT = PORT;
process.env.SESSION_SECRET = 'test-secret-for-full-width-hero-cleanup';

// ---------- checks ----------
const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function has(html, needle) { return html.includes(needle); }

// ---------- 1. Startup content fixes (fake in-memory DB) ----------
const fixes = require('../lib/startup-content-fixes');

function makeFakeDb(settings, products) {
  return {
    calls: [],
    async query(sql, params) {
      this.calls.push([String(sql), params || []]);
      const s = String(sql);
      if (s.startsWith('UPDATE settings SET setting_value')) {
        const [newVal, key, oldVal] = params;
        let affected = 0;
        if (settings.get(key) === oldVal) { settings.set(key, newVal); affected = 1; }
        return [{ affectedRows: affected }];
      }
      if (s.startsWith('UPDATE products SET name')) {
        const [newName, oldName] = params;
        let affected = 0;
        products.forEach((p) => { if (p.name === oldName) { p.name = newName; affected++; } });
        return [{ affectedRows: affected }];
      }
      if (s.startsWith('SELECT id, description, short_description FROM products WHERE id = ?')) {
        const [id] = params;
        const p = products.find((x) => x.id === id);
        return [p ? [{ id: p.id, description: p.description ?? null, short_description: p.short_description ?? null }] : []];
      }
      if (s.startsWith('UPDATE products SET description = ? WHERE id = ?')) {
        const [val, id] = params;
        const p = products.find((x) => x.id === id);
        if (p) { p.description = val; return [{ affectedRows: 1 }]; }
        return [{ affectedRows: 0 }];
      }
      if (s.startsWith('UPDATE products SET short_description = ? WHERE id = ?')) {
        const [val, id] = params;
        const p = products.find((x) => x.id === id);
        if (p) { p.short_description = val; return [{ affectedRows: 1 }]; }
        return [{ affectedRows: 0 }];
      }
      return [[]];
    },
  };
}

async function testContentFixes() {
  console.log('Startup content fixes (fake DB)');
  const settings = new Map([
    ['hero_title', 'Hi'],
    ['hero_subtitle', 'Dhaka-r vitore 1–2 din, Dhaka-r baire 3–5 dine delivery. Order korar age phone-e confirm kora hoy.'],
  ]);
  const products = [
    { id: 7, name: 'A.T.Z New collection Hit wastren dress tow piece Tops For Women' },
    { id: 3, name: 'BINBOND 2521 Men’s Luxury Quartz Watch' },
  ];
  const db = makeFakeDb(settings, products);
  await fixes.fixHeroCopy(db);
  await fixes.fixProductName(db);
  check('hero title Hi -> new English title', settings.get('hero_title') === fixes.HERO_TITLE_NEW, settings.get('hero_title'));
  check('hero subtitle Banglish -> new English subtitle', settings.get('hero_subtitle') === fixes.HERO_SUBTITLE_NEW, settings.get('hero_subtitle'));
  check('product typo name fixed', products[0].name === fixes.PRODUCT_NEW_NAME, products[0].name);
  check('other product name untouched', products[1].name === 'BINBOND 2521 Men’s Luxury Quartz Watch');
  check('fixes use parameterised queries (no text in SQL)', db.calls.every(([sql]) => sql.includes('?')) && db.calls.length === 3, db.calls.length + ' calls');

  // Second run: already-fixed values must not match again (no-op).
  const callsBefore = db.calls.length;
  await fixes.fixHeroCopy(db);
  await fixes.fixProductName(db);
  check('second run is a no-op (values already new)', settings.get('hero_title') === fixes.HERO_TITLE_NEW && products[0].name === fixes.PRODUCT_NEW_NAME && db.calls.length === callsBefore + 3);

  // Custom title/subtitle set by the admin must never be touched.
  const customSettings = new Map([
    ['hero_title', 'Eid Offer — sob kichu 50% off'],
    ['hero_subtitle', 'Amar nijer lekha subtitle'],
  ]);
  const customDb = makeFakeDb(customSettings, [{ id: 9, name: 'Onno Product' }]);
  await fixes.fixHeroCopy(customDb);
  await fixes.fixProductName(customDb);
  check('custom hero title left untouched', customSettings.get('hero_title') === 'Eid Offer — sob kichu 50% off');
  check('custom hero subtitle left untouched', customSettings.get('hero_subtitle') === 'Amar nijer lekha subtitle');
  check('unrelated product name left untouched', customDb.calls.length === 3);
  check('new hero title fits settings VARCHAR(255)', Buffer.byteLength(fixes.HERO_TITLE_NEW, 'utf8') <= 255 && Buffer.byteLength(fixes.HERO_SUBTITLE_NEW, 'utf8') <= 255);
}

// ---------- 1b. Product descriptions to English (fix/product-descriptions-english, PR #120) ----------
// fixProductDescriptions (lib/startup-content-fixes.js) against the same
// fake in-memory DB: a stored Bangla description/short_description is
// replaced by the English translation (matched by product id + "contains
// Bengali script", NOT by exact string — the stored value may hold HTML
// around the rendered text); an already-English description is left
// alone; a second run is a no-op; a lone ৳ never triggers a rewrite.
const BANGLA_RE = /[\u0980-\u09ff]/;
function hasBengaliOtherThanTaka(text) {
  return typeof text === 'string' && [...text].some((c) => c >= '\u0980' && c <= '\u09ff' && c !== '\u09f3');
}

async function testProductDescriptions() {
  console.log('Product descriptions to English (fake DB)');
  const byId = (id) => fixes.PRODUCT_DESCRIPTIONS_ENGLISH.find((p) => p.id === id);
  check('English translations exist for all 5 products (ids 3,4,5,6,7)',
    [3, 4, 5, 6, 7].every((id) => byId(id) && byId(id).description && byId(id).shortDescription));

  const products = [
    // Product 3: Bangla wrapped in HTML, as the stored value may be —
    // exact-string matching would miss this; id + Bengali-script must not.
    { id: 3, name: 'BINBOND 2521 Men’s Luxury Quartz Watch', description: '<p>আপনার প্রতিদিনের পোশাক, অফিস লুক কিংবা বিশেষ কোনো অনুষ্ঠানের জন্য এমন একটি ঘড়ি খুঁজছেন?</p>\n## ✨ কেন BINBOND 2521?', short_description: 'আপনার প্রতিদিনের পোশাক, অফিস লুক কিংবা বিশেষ কোনো অনুষ্ঠানের জন্য এমন একটি ঘড়ি খুঁজছেন?' },
    { id: 4, name: '4-in-1 Rechargeable Handheld Electric Food Chopper', description: 'রোজকার রান্নায় রসুন ছেঁচা, পেঁয়াজ কাটা বা মরিচ কুচি করা অনেক সময় নেয়, হাতও ব্যথা করে।', short_description: 'রসুন, পেঁয়াজ, মরিচ, বাদাম, সবজি আর মাংস কুচি করুন কয়েক সেকেন্ডে, শুধু একটা বাটন চেপে।' },
    { id: 5, name: 'Portable Sewing Machine MLSM-202', description: 'দৈনন্দিন পোশাকের ছোটখাটো সেলাই, অল্টারেশন কিংবা ঘরের প্রয়োজনীয় টুকিটাকি কাপড় সেলাইয়ের ঝামেলা দূর করতে নিয়ে এলাম জনপ্রিয় Portable Sewing Machine MLSM-202।', short_description: 'দৈনন্দিন পোশাকের ছোটখাটো সেলাই, অল্টারেশন আর ঘরের টুকিটাকি কাপড় সেলাইয়ের জন্য Portable Sewing Machine MLSM-202।' },
    { id: 6, name: 'Mini Bag Sealer & Cutter – 2-in-1', description: 'খোলা খাবারের প্যাকেট আর বাতাসে নরম হয়ে যাওয়ার চিন্তা নয়! 🥨', short_description: 'খোলা খাবারের প্যাকেট আর বাতাসে নরম হয়ে যাওয়ার চিন্তা নয়!' },
    { id: 7, name: 'A.T.Z New Collection Hit Western Dress Two Piece Tops For Women', description: 'মহিলাদের জন্য নতুন স্টাইলিশ এবং ফ্যাশনেবল টু পিস ড্রেস\nশার্ট বাটার সিল্ক\nপ্যান্ট বাটার সিল্ক', short_description: 'মহিলাদের জন্য নতুন স্টাইলিশ এবং ফ্যাশনেবল টু পিস ড্রেস' },
    // Already English, with a ৳ price — must NOT be rewritten.
    { id: 8, name: 'Already English Product', description: 'A plain English description. Price ৳500.', short_description: 'Plain English short. ৳500.' },
    // Bangla, but not one of the five products — must NOT be touched.
    { id: 9, name: 'Other Product', description: 'অন্য পণ্যের বিবরণ', short_description: 'অন্য বিবরণ' },
  ];
  const db = makeFakeDb(new Map(), products);
  const countDescUpdates = () => db.calls.filter(([sql]) => sql.startsWith('UPDATE products SET description') || sql.startsWith('UPDATE products SET short_description')).length;

  await fixes.fixProductDescriptions(db);

  for (const id of [3, 4, 5, 6, 7]) {
    const p = products.find((x) => x.id === id);
    check(`product ${id} Bangla description -> English translation`, p.description === byId(id).description);
    check(`product ${id} Bangla short description -> English translation`, p.short_description === byId(id).shortDescription);
    check(`product ${id} English replacement has no Bengali script`, !hasBengaliOtherThanTaka(p.description) && !hasBengaliOtherThanTaka(p.shortDescription));
  }
  // Structure preserved in the replacements.
  const p3 = products.find((x) => x.id === 3);
  check('product 3 keeps headings + spec list', p3.description.includes('## ✨ Why BINBOND 2521?') && p3.description.includes('### 💎 Premium Diamond-Cut Design') && p3.description.includes('- Brand: BINBOND') && p3.description.includes('- Dial Diameter: 43mm') && p3.description.includes('✅ Free Watch Box'));
  const p4 = products.find((x) => x.id === 4);
  check('product 4 keeps sections + specs', p4.description.includes('What You Can Do With It') && p4.description.includes('Key Features') && p4.description.includes('- Color: Green') && p4.description.includes("What's in the Box") && p4.description.includes('20.5 × 9.5 × 8 cm'));
  const p5 = products.find((x) => x.id === 5);
  check('product 5 keeps sections + specs', p5.description.includes('Double Speed Control') && p5.description.includes('Where to Use') && p5.description.includes('- Model: MLSM-202') && p5.description.includes('Caution:') && p5.description.includes('do not sew jeans'));
  const p6 = products.find((x) => x.id === 6);
  check('product 6 keeps headings + feature list', p6.description.includes('### ✨ Why Use It?') && p6.description.includes('✓ 2-in-1 Bag Sealer & Cutter') && p6.description.includes("### 📦 What's in the Package") && p6.description.includes('1 × USB Charging Cable'));
  const p7 = products.find((x) => x.id === 7);
  check('product 7 keeps specs + intended meaning (no typos translated literally)', p7.description.includes('Shirt: Butter silk') && p7.description.includes('Body: Free size (42)') && p7.description.includes('Top length: 36') && p7.description.includes('Pant length: 36+') && p7.description.includes('(100% genuine)') && p7.description.includes('renowned brand') && p7.description.includes('skilled craftsmen') && p7.description.includes('made to match the photos'));
  // Untouched cases.
  const p8 = products.find((x) => x.id === 8);
  check('already-English description with ৳ left untouched', p8.description === 'A plain English description. Price ৳500.' && p8.short_description === 'Plain English short. ৳500.');
  const p9 = products.find((x) => x.id === 9);
  check('Bangla description of a product outside ids 3–7 left untouched', p9.description === 'অন্য পণ্যের বিবরণ' && p9.short_description === 'অন্য বিবরণ');
  check('exactly 10 description updates (5 descriptions + 5 short descriptions)', countDescUpdates() === 10, countDescUpdates() + ' updates');
  check('fixer uses parameterised queries only', db.calls.every(([sql]) => sql.includes('?')));

  // Second run: everything is English now, so no further UPDATEs.
  const updatesBefore = countDescUpdates();
  await fixes.fixProductDescriptions(db);
  check('second run is a no-op (no further description updates)', countDescUpdates() === updatesBefore, countDescUpdates() + ' vs ' + updatesBefore);

  // containsBengali: ৳ alone does not count; Bangla does; English does not.
  check('containsBengali: lone ৳ is not Bengali script', fixes.containsBengali('Price ৳500') === false);
  check('containsBengali: Bangla text counts', fixes.containsBengali('ঘড়ি') === true);
  check('containsBengali: English text does not count', fixes.containsBengali('A watch') === false);
  check('containsBengali: null/empty do not count', fixes.containsBengali(null) === false && fixes.containsBengali('') === false);

  // Wiring: server.js must call the fixer at boot (hero wiring untouched).
  const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  check('server.js wires fixProductDescriptions at boot', serverJs.includes('await fixProductDescriptions(db);'));
}

// ---------- 1c. Product descriptions, leftover fix (fix/product-descriptions-remaining, PR #120) ----------
// PR #119 deployed live but only partly converted: product 3 (both
// fields) + product 4's long description converted; product 4's short
// description and products 5, 6, 7 stayed Bangla. The old fixer had
// no error handling inside its loop, so one failed UPDATE aborted
// the rest — and the PR #119 English short for product 4 (346 chars)
// overflowed short_description VARCHAR(300). This section replays
// the LIVE leftover state against a fake DB that enforces the
// 300-char limit the way strict-mode MySQL does (throws
// ER_DATA_TOO_LONG), and checks the fixed migration converts
// exactly the leftovers — and that one failing field can no longer
// block the others.
//
// The stored values below are the live ones: product 4's short and
// product 6's short are the exact live Bangla strings (product 6's
// live short differs from the short text in
// product-descriptions-bangla.md — the migration must NOT depend on
// matching any stored text exactly, only on id + Bengali script);
// product 5/7 long texts are from that same file. Product 7's short
// is already Latin-script English (with typos) and must be left alone.
const LIVE_P4_SHORT_BANGLA = 'রসুন, পেঁয়াজ, মরিচ, বাদাম, সবজি আর মাংস কুচি করুন কয়েক সেকেন্ডে, শুধু একটা বাটন চেপে। ইউএসবি চার্জে চলে, হাতে ধরে ব্যবহার করা যায়, তাই রান্নাঘরে সময় ও পরিশ্রম দুটোই বাঁচে। স্টেইনলেস স্টিলের ব্লেড, সহজে ধোয়া যায়, আর ছোট ও হালকা হওয়ায় ভ্রমণ, পিকনিক বা ক্যাম্পিংয়েও সঙ্গে নেওয়া যাবে।';
const LIVE_P6_SHORT_BANGLA = 'খোলা চিপস, বিস্কুট, মুড়ি ও অন্যান্য খাবারের প্যাকেট সহজেই এয়ারটাইট করে সংরক্ষণ করুন। 2-in-1 Mini Bag Sealer & Cutter দিয়ে দ্রুত ব্যাগ সিল ও কাটার কাজ করা যায়।';
const LIVE_P5_SHORT_BANGLA = 'দৈনন্দিন পোশাকের ছোটখাটো সেলাই, অল্টারেশন আর ঘরের টুকিটাকি কাপড় সেলাইয়ের জন্য Portable Sewing Machine MLSM-202। ডাবল স্পিড কন্ট্রোল, ডাবল থ্রেড সেলাই, উজ্জ্বল LED লাইট আর বিল্ট-ইন ব্লেড আছে। ছোট ও হালকা হওয়ায় ঘরে জায়গা কম লাগে, আর সহজে যেকোনো জায়গায় নেওয়া যায়।';
const LIVE_P5_LONG_BANGLA = `দৈনন্দিন পোশাকের ছোটখাটো সেলাই, অল্টারেশন কিংবা ঘরের প্রয়োজনীয় টুকিটাকি কাপড় সেলাইয়ের ঝামেলা দূর করতে নিয়ে এলাম জনপ্রিয় Portable Sewing Machine MLSM-202। আধুনিক ফিচার, ডাবল স্পিড কন্ট্রোল এবং কম্প্যাক্ট ডিজাইনের এই মিনি সেলাই মেশিনটি গৃহস্থালির কাজের জন্য দারুণ কার্যকরী।
সেলাইয়ের কাজ এখন হাতের মুঠোয়। ঘরের ছোটখাটো সেলাই আর মেরামত হোক আরও দ্রুত ও নিখুঁত!
Key Features
1. Double Speed Control: কাজের ধরন অনুযায়ী মেশিনের গতি বেশি (High) বা কম (Low) করা যায়।
2. Dual Thread Stitching: মেশিনটি ওপর ও নিচ, দুই দিক থেকেই সুতো ব্যবহার করে। ফলে সেলাই মজবুত হয় এবং সহজে খুলে যায় না।
3. LED Light: সূক্ষ্ম ও নিখুঁত সেলাইয়ের জন্য উজ্জ্বল LED লাইট আছে।
4. Built-in Cutter: সেলাই শেষে সুতো কাটার জন্য বিল্ট-ইন ব্লেড আছে।
5. Foot Pedal: প্যাডেল চেপে মেশিন চালানো যায়, তাই দুই হাত কাপড় ধরার জন্য ফ্রি থাকে।
6. Portable & Lightweight: সাইজে ছোট ও ওজনে হালকা, ঘরে জায়গা কম নেয় আর সহজে বহন করা যায়।
Where to Use
- কাপড়ের ছেঁড়া অংশ বা খুলে যাওয়া সেলাই দ্রুত মেরামত করতে
- বাচ্চাদের ছোটখাটো জামাকাপড় তৈরি বা অল্টার করতে
- ঘরের পর্দা, কুশন কভার বা টেবিল ক্লথের মতো জিনিস সেলাই করতে
Specifications
- Model: MLSM-202
- Speed: Double Speed (Low / High)
- Stitch System: Dual Thread (Upper & Lower)
- Light: LED
- Cutter: Built-in
- Control: Foot Pedal
- Best For: পাতলা থেকে মাঝারি সুতি বা সাধারণ কাপড়
What's in the Box
- ৩টি ববিন (Bobbin)
- ১টি ফুট প্যাডেল (Foot Pedal)
- ১টি সুঁচ (Needle)
- ১টি নিডল থ্রেডার (সুঁচে সুতো ভরার যন্ত্র)
সতর্কতা: এই মেশিন পাতলা থেকে মাঝারি সুতি বা সাধারণ কাপড়ের জন্য সবচেয়ে ভালো কাজ করে। মেশিনের স্থায়িত্ব ঠিক রাখতে এবং সুঁচ ভেঙে যাওয়া এড়াতে জিন্স বা অতিরিক্ত মোটা কাপড় সেলাই করবেন না।
আপনার প্রতিদিনের সেলাইয়ের কাজ আরও সহজ ও ঝামেলাহীন করতে আজই সংগ্রহ করুন এই পোর্টেবল সেলাই মেশিন!`;
const LIVE_P6_LONG_BANGLA = `খোলা খাবারের প্যাকেট আর বাতাসে নরম হয়ে যাওয়ার চিন্তা নয়! 🥨
Handheld Mini Bag Sealer & Cutter হলো একটি স্মার্ট 2-in-1 কিচেন গ্যাজেট, যার সাহায্যে খোলা চিপস, বিস্কুট, মুড়ি, চানাচুর ও বিভিন্ন শুকনো খাবারের প্যাকেট সহজেই সিল করে রাখা যায়।
### ✨ কেন ব্যবহার করবেন?
খাবারের প্যাকেট খোলার পর ভালোভাবে বন্ধ করে না রাখলে বাতাস ঢুকে খাবারের ক্রিস্পিনেস ও স্বাদ নষ্ট হয়ে যেতে পারে। এই Mini Bag Sealer প্যাকেটের মুখ হিট সিলিংয়ের মাধ্যমে বন্ধ করতে সাহায্য করে, ফলে খাবার আরও ভালোভাবে সংরক্ষণ করা সম্ভব হয়।
### 🔥 দ্রুত ও সহজ সিলিং
প্লাস্টিক ব্যাগের মুখ সিলারের নির্দিষ্ট অংশে রেখে সহজভাবে ডিভাইসটি চালালেই হিটের মাধ্যমে ব্যাগের মুখ সিল করা যায়। দৈনন্দিন ব্যবহারের জন্য এটি সহজ ও সুবিধাজনক।
### ✂️ বিল্ট-ইন কাটার
ব্যাগ খোলা বা অতিরিক্ত অংশ কাটার জন্য আলাদা কাঁচি খুঁজতে হবে না। ডিভাইসটির সঙ্গে থাকা বিল্ট-ইন কাটার দিয়ে প্রয়োজন অনুযায়ী ব্যাগ কাটা যায়।
### 🧲 স্মার্ট ম্যাগনেটিক ডিজাইন
পেছনে থাকা Magnetic Surface এর কারণে এটি ফ্রিজের দরজায় লাগিয়ে রাখা যায়। ফলে রান্নাঘরে জায়গা কম লাগে এবং প্রয়োজনের সময় সহজেই হাতের কাছে পাওয়া যায়।
### 🎒 ছোট ও পোর্টেবল
কমপ্যাক্ট হ্যান্ডহেল্ড ডিজাইনের কারণে এটি সহজেই বহন করা যায়। রান্নাঘরের পাশাপাশি অফিস, পিকনিক কিংবা ভ্রমণের সময়ও ব্যবহার করা যায়।
### ⭐ প্রধান বৈশিষ্ট্য
✓ 2-in-1 Bag Sealer & Cutter
✓ দ্রুত Heat Sealing সুবিধা
✓ Built-in Safety Cutter
✓ Compact & Lightweight Design
✓ Portable ও সহজে ব্যবহারযোগ্য
✓ Magnetic Back Surface
✓ বিভিন্ন প্লাস্টিক খাবারের প্যাকেটের জন্য উপযোগী
✓ Kitchen ও Travel—দুই জায়গাতেই ব্যবহারযোগ্য
### 📦 প্যাকেজে যা থাকছে
১ × Handheld Mini Bag Sealer & Cutter ১ × USB Charging Cable ১ × User Manual
### 🛒 আপনার রান্নাঘরের ছোট কিন্তু প্রয়োজনীয় গ্যাজেট
খোলা খাবারের প্যাকেট সহজে বন্ধ করে গুছিয়ে রাখতে Handheld Mini Bag Sealer & Cutter হতে পারে আপনার দৈনন্দিন ব্যবহারের একটি দারুণ সহায়ক গ্যাজেট।`;
const LIVE_P7_LONG_BANGLA = `Product details of
মহিলাদের জন্য নতুন স্টাইলিশ এবং ফ্যাশনেবল টু পিস ড্রেস
শার্ট বাটার সিল্ক
প্যান্ট বাটার সিল্ক
শরীর: ফ্রি সাইজ (৪2
জামা লং 36
প্যান্ট লম্বা ৩৬+
(100% আসল)
আমরা একটি প্রসিদ্ধ Brand থেকে এই পণ্যগুলো sale করছি, আমরা সব সময় আমাদের প্রোডাক্টের গুণগতমান অক্ষুন্ন রাখতে কাজ করছি, দক্ষ কারিগরদের দ্বারা পণ্যগুলো প্রস্তুত করি, তাই আমাদের প্রতিটি পণ্যর ফিনিশিং খুবই ভালো মানের হয়ে থাকে। আমাদের প্রতিটি পন্য ছবির সাথে মিলবে কে প্রস্তুত করা হয়। তাই আপনারা নির্ভরযোগ্য ভাবে অর্ডার করতে পারেন। ছবির অনুরূপ সঠিক প্রোডাক্টটি আপনাদের কাছে পৌঁছানো হবে।
মহিলাদের জন্য নতুন স্টাইলিশ এবং ফ্যাশনেবল টু পিস ড্রেস`;
const LIVE_P7_SHORT_ENGLISH = 'A.T.Z New collection Hit wastren dress tow piece Tops For Women';

// Fake DB that enforces the real column limit: short_description is
// VARCHAR(300) (sql/schema.sql), so a longer write fails exactly the
// way strict-mode MySQL fails it (ER_DATA_TOO_LONG). The PR #119
// fake DB had no limit, which is why its suite stayed green while
// live failed. failOn optionally forces a generic error on one
// chosen update, to prove one failure cannot block the others.
function makeStrictFakeDb(products, failOn) {
  const db = makeFakeDb(new Map(), products);
  const baseQuery = db.query.bind(db);
  db.query = async (sql, params) => {
    const s = String(sql);
    if (s.startsWith('UPDATE products SET short_description = ? WHERE id = ?')) {
      const [val] = params;
      if ([...val].length > 300) {
        const err = new Error("Data too long for column 'short_description' at row 1");
        err.code = 'ER_DATA_TOO_LONG';
        throw err;
      }
    }
    if (failOn && s.startsWith(failOn.sqlStart) && params && params[1] === failOn.id) {
      throw new Error(failOn.message || 'Simulated database failure');
    }
    return baseQuery(sql, params);
  };
  return db;
}

// Run the fixer with console.error captured, so the test can assert
// failures are logged (product id + field) instead of swallowed.
async function runFixerCapturingErrors(db) {
  const logged = [];
  const origError = console.error;
  console.error = (...args) => { logged.push(args.map(String).join(' ')); };
  let threw = null;
  try {
    await fixes.fixProductDescriptions(db);
  } catch (err) {
    threw = err;
  } finally {
    console.error = origError;
  }
  return { logged, threw };
}

async function testProductDescriptionsLeftovers() {
  console.log('Product descriptions leftover fix (fake strict DB)');
  const byId = (id) => fixes.PRODUCT_DESCRIPTIONS_ENGLISH.find((p) => p.id === id);
  const countUpdates = (db) => db.calls.filter(([sql]) => sql.startsWith('UPDATE products SET description') || sql.startsWith('UPDATE products SET short_description')).length;

  // The two new short texts must fit short_description VARCHAR(300)
  // — the PR #119 product-4 short (346 chars) did not, which is
  // what stopped the live run. Product 5 (293) and 7 (55) already
  // fit; product 3's 425-char short is left as PR #119 wrote it —
  // it is already English live, so the Bengali trigger never
  // rewrites it — and is covered by the isolation replay below.
  check('product 4 short fits VARCHAR(300)', byId(4).shortDescription.length <= 300, byId(4).shortDescription.length + ' chars');
  check('product 6 short fits VARCHAR(300)', byId(6).shortDescription.length <= 300, byId(6).shortDescription.length + ' chars');
  check('product 5 short fits VARCHAR(300)', byId(5).shortDescription.length <= 300, byId(5).shortDescription.length + ' chars');
  check('product 7 short fits VARCHAR(300)', byId(7).shortDescription.length <= 300, byId(7).shortDescription.length + ' chars');
  check('product 4 short keeps the live meaning (seconds, one button, USB, hand, kitchen, blade, wash, travel/picnic/camping)',
    ['in seconds', 'just press one button', 'USB charging', 'fits your hand', 'in the kitchen', 'stainless steel blade', 'easy to wash', 'small and light', 'travelling', 'picnics', 'camping'].every((bit) => byId(4).shortDescription.includes(bit)));
  check('product 6 short keeps the live meaning (chips, biscuits, muri, airtight, seal and cut)',
    ['chips', 'biscuits', 'muri', 'airtight', 'seal and cut'].every((bit) => byId(6).shortDescription.includes(bit)));
  check('live product 6 short is detected as Bengali (it differs from the md-file short — no exact matching)',
    fixes.containsBengali(LIVE_P6_SHORT_BANGLA) === true && LIVE_P6_SHORT_BANGLA !== byId(6).description.slice(0, LIVE_P6_SHORT_BANGLA.length));
  check('live product 4 short is detected as Bengali', fixes.containsBengali(LIVE_P4_SHORT_BANGLA) === true);
  check('live product 5/7 long texts are detected as Bengali', fixes.containsBengali(LIVE_P5_LONG_BANGLA) === true && fixes.containsBengali(LIVE_P7_LONG_BANGLA) === true);

  // Scenario 1 — the exact live leftover state: product 3 already
  // English, product 4 long English + short Bangla, products 5/6
  // Bangla in both fields, product 7 long Bangla + short already
  // English. The next restart must convert exactly the leftovers.
  const leftoverProducts = () => [
    { id: 3, description: byId(3).description, short_description: byId(3).shortDescription },
    { id: 4, description: byId(4).description, short_description: LIVE_P4_SHORT_BANGLA },
    { id: 5, description: LIVE_P5_LONG_BANGLA, short_description: LIVE_P5_SHORT_BANGLA },
    { id: 6, description: LIVE_P6_LONG_BANGLA, short_description: LIVE_P6_SHORT_BANGLA },
    { id: 7, description: LIVE_P7_LONG_BANGLA, short_description: LIVE_P7_SHORT_ENGLISH },
  ];
  const products = leftoverProducts();
  const db = makeStrictFakeDb(products);
  const { logged, threw } = await runFixerCapturingErrors(db);
  check('leftover run does not throw', threw === null, threw && threw.message);
  check('leftover run logs no failures', logged.length === 0, logged.join(' | '));
  const p = (id) => products.find((x) => x.id === id);
  check('product 4 leftover short -> English translation', p(4).short_description === byId(4).shortDescription);
  check('product 5 leftover description -> English translation', p(5).description === byId(5).description);
  check('product 5 leftover short -> English translation', p(5).short_description === byId(5).shortDescription);
  check('product 6 leftover description -> English translation', p(6).description === byId(6).description);
  check('product 6 leftover short -> English translation', p(6).short_description === byId(6).shortDescription);
  check('product 7 leftover long description -> English translation', p(7).description === byId(7).description);
  check('product 3 already-English values untouched (no update attempted)',
    p(3).description === byId(3).description && p(3).short_description === byId(3).shortDescription
    && !db.calls.some(([sql, params]) => sql.startsWith('UPDATE products SET') && params && params[1] === 3));
  check('product 4 already-English long description untouched (no update attempted)',
    p(4).description === byId(4).description
    && !db.calls.some(([sql, params]) => sql.startsWith('UPDATE products SET description') && params && params[1] === 4));
  check('product 7 already-English short left alone (typos kept)', p(7).short_description === LIVE_P7_SHORT_ENGLISH);
  check('no Bengali script remains in any converted value',
    [4, 5, 6, 7].every((id) => !hasBengaliOtherThanTaka(p(id).description) && !hasBengaliOtherThanTaka(p(id).short_description)));
  check('leftover run makes exactly 6 updates (the leftover fields only)', countUpdates(db) === 6, countUpdates(db) + ' updates');
  const updatesBefore = countUpdates(db);
  await fixes.fixProductDescriptions(db);
  check('second run over converted leftovers is a no-op', countUpdates(db) === updatesBefore, countUpdates(db) + ' vs ' + updatesBefore);

  // Scenario 2 — one field fails: a generic DB error on product 5's
  // description update must not block product 5's short or any other
  // product, and the failure must be logged with id + field.
  const products2 = leftoverProducts();
  const db2 = makeStrictFakeDb(products2, { sqlStart: 'UPDATE products SET description', id: 5, message: 'Simulated database failure' });
  const res2 = await runFixerCapturingErrors(db2);
  const p2 = (id) => products2.find((x) => x.id === id);
  check('one failing field does not throw out of the fixer', res2.threw === null, res2.threw && res2.threw.message);
  check('failed field stays as stored (nothing half-written)', p2(5).description === LIVE_P5_LONG_BANGLA);
  check('same product other field still converts after a failure', p2(5).short_description === byId(5).shortDescription);
  check('later products still convert after a failure',
    p2(6).description === byId(6).description && p2(6).short_description === byId(6).shortDescription
    && p2(7).description === byId(7).description && p2(4).short_description === byId(4).shortDescription);
  check('failure is logged with product id + field', res2.logged.some((line) => line.includes('product 5') && line.includes('description')), res2.logged.join(' | '));

  // Scenario 3 — replay of the PR #119 live failure: all five stored
  // Bangla, strict VARCHAR(300) DB. The old code threw at product
  // 3's over-long short (425 chars) and never reached products 4–7;
  // the fixed code logs that one write, converts everything else,
  // and finishes the run.
  const allBangla = [
    { id: 3, description: '<p>আপনার প্রতিদিনের পোশাক, অফিস লুক কিংবা বিশেষ কোনো অনুষ্ঠানের জন্য এমন একটি ঘড়ি খুঁজছেন?</p>\n## ✨ কেন BINBOND 2521?', short_description: 'আপনার প্রতিদিনের পোশাক, অফিস লুক কিংবা বিশেষ কোনো অনুষ্ঠানের জন্য এমন একটি ঘড়ি খুঁজছেন?' },
    { id: 4, description: 'রোজকার রান্নায় রসুন ছেঁচা, পেঁয়াজ কাটা বা মরিচ কুচি করা অনেক সময় নেয়, হাতও ব্যথা করে।', short_description: LIVE_P4_SHORT_BANGLA },
    { id: 5, description: LIVE_P5_LONG_BANGLA, short_description: LIVE_P5_SHORT_BANGLA },
    { id: 6, description: LIVE_P6_LONG_BANGLA, short_description: LIVE_P6_SHORT_BANGLA },
    { id: 7, description: LIVE_P7_LONG_BANGLA, short_description: 'মহিলাদের জন্য নতুন স্টাইলিশ এবং ফ্যাশনেবল টু পিস ড্রেস' },
  ];
  const db3 = makeStrictFakeDb(allBangla);
  const res3 = await runFixerCapturingErrors(db3);
  const p3 = (id) => allBangla.find((x) => x.id === id);
  check('PR #119 replay does not throw out of the fixer', res3.threw === null, res3.threw && res3.threw.message);
  check('PR #119 replay: over-long product 3 short stays stored (write rejected, nothing half-written)',
    p3(3).short_description === 'আপনার প্রতিদিনের পোশাক, অফিস লুক কিংবা বিশেষ কোনো অনুষ্ঠানের জন্য এমন একটি ঘড়ি খুঁজছেন?');
  check('PR #119 replay: product 3 long description still converts', p3(3).description === byId(3).description);
  check('PR #119 replay: products 4–7 all convert despite the product 3 failure',
    p3(4).description === byId(4).description && p3(4).short_description === byId(4).shortDescription
    && p3(5).description === byId(5).description && p3(5).short_description === byId(5).shortDescription
    && p3(6).description === byId(6).description && p3(6).short_description === byId(6).shortDescription
    && p3(7).description === byId(7).description && p3(7).short_description === byId(7).shortDescription);
  check('PR #119 replay: the failed write is logged with product id + field',
    res3.logged.some((line) => line.includes('product 3') && line.includes('short_description')), res3.logged.join(' | '));
}

// ---------- 2. Empty-category filtering (lib) ----------
function testMenuTree() {
  console.log('Empty-category filtering (buildMenuTree)');
  const { buildMenuTree } = require('../lib/categories');
  const rows = [
    { id: 8, name: 'Home Appliances', parent_id: null, is_visible: 1, is_featured: 0, sort_order: 1, product_count: 0 },
    { id: 9, name: 'Home Decor', parent_id: 8, is_visible: 1, is_featured: 0, sort_order: 1, product_count: 0 },
    { id: 10, name: 'Kitchen', parent_id: 8, is_visible: 1, is_featured: 0, sort_order: 2, product_count: 1 },
    { id: 11, name: 'Home Utility', parent_id: 8, is_visible: 1, is_featured: 0, sort_order: 3, product_count: 2 },
    { id: 12, name: 'Winter Collection', parent_id: null, is_visible: 1, is_featured: 0, sort_order: 2, product_count: 1 },
    { id: 13, name: 'Seasonal Products', parent_id: null, is_visible: 1, is_featured: 0, sort_order: 3, product_count: 0 },
    { id: 14, name: 'Summer Collection', parent_id: 13, is_visible: 1, is_featured: 0, sort_order: 1, product_count: 0 },
    { id: 15, name: 'Winter Collection', parent_id: 13, is_visible: 1, is_featured: 0, sort_order: 2, product_count: 0 },
    { id: 16, name: 'Rainy Season Collection', parent_id: 13, is_visible: 1, is_featured: 0, sort_order: 3, product_count: 0 },
    { id: 17, name: 'Hidden Sale', parent_id: null, is_visible: 0, is_featured: 0, sort_order: 4, product_count: 5 },
  ];
  const menu = buildMenuTree(rows);
  const names = menu.map((c) => c.name);
  const collect = (list) => list.flatMap((c) => [c, ...collect(c.children || [])]);
  const all = collect(menu);
  check('menu keeps Home Appliances (child has products)', names.includes('Home Appliances'));
  check('menu keeps top-level Winter Collection (1 product)', names.includes('Winter Collection') && menu.find((c) => c.name === 'Winter Collection').totalProductCount === 1);
  check('menu drops Seasonal Products (0 incl. descendants)', !names.includes('Seasonal Products'));
  check('menu drops Home Decor (0 products)', !all.some((c) => c.name === 'Home Decor'));
  check('no duplicate Winter Collection under seasonal', all.filter((c) => c.name === 'Winter Collection').length === 1);
  check('menu drops all empty seasonal children', !all.some((c) => ['Summer Collection', 'Rainy Season Collection'].includes(c.name)));
  check('hidden category still pruned even with products', !all.some((c) => c.name === 'Hidden Sale'));
  check('Home Appliances total counts descendants (3)', menu.find((c) => c.name === 'Home Appliances').totalProductCount === 3);
  check('Home Appliances keeps only non-empty children', menu.find((c) => c.name === 'Home Appliances').children.map((c) => c.name).join(',') === 'Kitchen,Home Utility');
  check('descendantIds exclude pruned nodes', !menu.find((c) => c.name === 'Home Appliances').descendantIds.includes(9));
}

// ---------- 3+4. Stubbed-DB HTTP server + direct EJS render ----------
const ADMIN_EMAIL = 'admin@goince.com';
const ADMIN_PASSWORD = 'admin123';
const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 8);

const productRow = {
  id: 1,
  name: 'Test Watch',
  slug: 'test-watch',
  price: 990,
  compare_at_price: 1200,
  cost_price: 500,
  image: 'no-image.png',
  stock: 10,
  category_id: null,
  status: 'published',
  scheduled_at: null,
  description: 'A test product.',
  short_description: 'Test product.',
  specifications: 'Color: Black\nSize: Medium',
  brand: 'TestBrand',
  tags: 'watch',
  target_audience: 'all',
  allow_backorder: 0,
  free_shipping: 0,
  cod_allowed: 1,
  delivery_time: '',
  meta_title: '',
  meta_description: '',
  review_count: 2,
  avg_rating: 4.5,
  sold: 3,
  created_at: new Date(),
};

// Live-like category rows (same shape as the lib test above).
const catRows = [
  { id: 8, name: 'Home Appliances', parent_id: null, is_visible: 1, is_featured: 0, sort_order: 1, slug: 'home-appliances', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 0 },
  { id: 9, name: 'Home Decor', parent_id: 8, is_visible: 1, is_featured: 0, sort_order: 1, slug: 'home-decor', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 0 },
  { id: 10, name: 'Kitchen', parent_id: 8, is_visible: 1, is_featured: 0, sort_order: 2, slug: 'kitchen', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 1 },
  { id: 11, name: 'Home Utility', parent_id: 8, is_visible: 1, is_featured: 0, sort_order: 3, slug: 'home-utility', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 2 },
  { id: 12, name: 'Winter Collection', parent_id: null, is_visible: 1, is_featured: 0, sort_order: 2, slug: 'winter-collection', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 1 },
  { id: 13, name: 'Seasonal Products', parent_id: null, is_visible: 1, is_featured: 0, sort_order: 3, slug: 'seasonal-products', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 0 },
  { id: 14, name: 'Summer Collection', parent_id: 13, is_visible: 1, is_featured: 0, sort_order: 1, slug: 'summer-collection', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 0 },
  { id: 15, name: 'Winter Collection', parent_id: 13, is_visible: 1, is_featured: 0, sort_order: 2, slug: 'winter-collection-2', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 0 },
  { id: 16, name: 'Rainy Season Collection', parent_id: 13, is_visible: 1, is_featured: 0, sort_order: 3, slug: 'rainy-season-collection', image_url: '', description: '', banner_url: '', meta_title: '', meta_description: '', product_count: 0 },
];

function rowsFor(sql) {
  const s = String(sql).replace(/\s+/g, ' ');
  // --- global middleware (server.js) ---
  if (s.includes("setting_key = 'shop_phone'")) return [{ setting_value: '' }];
  if (s.includes('FROM settings WHERE setting_key IN')) return [];
  // Menu (middleware) + homepage categories: per-category product counts.
  if (s.includes('COUNT(products.id) AS product_count')) return catRows;
  // --- homepage ---
  if (s.includes('FROM products LEFT JOIN order_items')) return [productRow]; // best sellers (+ hero product)
  if (s.includes('LEFT JOIN reviews') && s.includes('FROM products')) return [productRow];
  if (s.includes('SELECT DISTINCT product_id FROM product_variants')) return [];
  if (s.includes('SELECT DISTINCT product_id FROM product_options')) return [];
  if (s.includes("setting_key = 'hero_product_id'")) return [];
  if (s.includes('FROM banners WHERE is_active = 1')) return [];
  // --- product page ---
  if (s.includes('FROM products WHERE id = ? OR slug = ?')) return [productRow];
  if (s.includes('FROM reviews') && s.includes('JOIN users')) return [];
  if (s.includes('AVG(rating) AS avgRating')) return [{ avgRating: null, reviewCount: 0 }];
  if (s.includes('FROM product_images WHERE product_id')) return [];
  if (s.includes('FROM product_options WHERE product_id')) return [];
  if (s.includes('FROM product_variants WHERE product_id')) return [];
  if (s.includes('FROM related_products rp JOIN products')) return [];
  // --- admin login (not used here, kept for server boot) ---
  if (s.includes('FROM admins WHERE email = ?')) {
    return [{ id: 1, email: ADMIN_EMAIL, password: adminHash, role: 'owner' }];
  }
  // --- startup content fixes: stubbed DB has no matching rows ---
  if (s.startsWith('UPDATE settings SET setting_value') || s.startsWith('UPDATE products SET name')) return [{ affectedRows: 0 }];
  // --- anything else: empty result (safe default) ---
  return [];
}

const stubDb = {
  query: async (sql) => [rowsFor(sql)],
  execute: async (sql) => [rowsFor(sql)],
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (typeof request === 'string' && /(^|\/)config\/db$/.test(request.replace(/\\/g, '/'))) {
    return stubDb;
  }
  return originalLoad.apply(this, arguments);
};

// The real server (listens on PORT as a side effect of being required).
require('../server.js');

const jar = {};
function storeCookies(res) {
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of setCookie) {
    const [pair] = c.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
}
function cookieHeader() {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}
async function get(path) {
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    headers: cookieHeader() ? { Cookie: cookieHeader() } : {},
    redirect: 'manual',
  });
  storeCookies(res);
  return { status: res.status, headers: res.headers, text: await res.text() };
}

async function waitForServer(tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`, { redirect: 'manual' });
      await res.text();
      return true;
    } catch (e) { await new Promise((r) => setTimeout(r, 200)); }
  }
  return false;
}

(async () => {
  await testContentFixes();
  await testProductDescriptions();
  await testProductDescriptionsLeftovers();
  testMenuTree();

  console.log('HTTP (stubbed DB, real server)');
  if (!(await waitForServer())) {
    console.log('FAIL  server did not start');
    process.exit(1);
  }

  const home = await get('/');
  check('homepage renders 200', home.status === 200, 'got ' + home.status);
  check('homepage shows new English hero title', has(home.text, 'Best Products, Cash on Delivery'));
  check('homepage shows new English hero subtitle', has(home.text, 'Delivery in 1–2 days inside Dhaka, 3–5 days outside Dhaka'));
  check('homepage has no <h1>Hi</h1> any more', !has(home.text, '<h1>Hi</h1>'));
  check('homepage shows test product', has(home.text, 'Test Watch'));
  check('hero caption shows product name + price', has(home.text, 'Test Watch — ৳990'));
  check('menu/pills keep Home Appliances', has(home.text, 'Home Appliances'));
  check('menu/pills keep Winter Collection', has(home.text, 'Winter Collection'));
  check('menu/pills drop Seasonal Products', !has(home.text, 'Seasonal Products'));
  check('menu/pills drop Home Decor', !has(home.text, 'Home Decor'));
  check('menu/pills drop Summer Products (empty seasonal child)', !has(home.text, 'Summer Products'));
  check('menu/pills drop Rainy Season Products (empty seasonal child)', !has(home.text, 'Rainy Season Products'));
  check('no duplicate Winter Products pill', !has(home.text, 'Winter Products'));
  check('price filter has Min placeholder', has(home.text, 'placeholder="Min ৳"'));
  check('price filter has Max placeholder', has(home.text, 'placeholder="Max ৳"'));
  check('price filter has Min aria-label', has(home.text, 'aria-label="Minimum price"'));
  check('price filter has Max aria-label', has(home.text, 'aria-label="Maximum price"'));

  const product = await get('/product/1');
  check('product page renders 200', product.status === 200, 'got ' + product.status);
  check('product page shows product name', has(product.text, 'Test Watch'));

  // Served CSS
  const cssRes = await get('/css/style.css');
  const css = cssRes.text;
  check('style.css serves 200', cssRes.status === 200, 'got ' + cssRes.status);
  check('desktop full-width container rule present', has(css, '@media (min-width: 769px)') && has(css, '.container { max-width: none; padding: 0 24px; }'));
  check('policy pages keep a readable width on desktop', has(css, '.container.policy-page { max-width: 900px; }'));
  check('base container still capped (mobile-first default)', has(css, '.container { max-width: 1100px; margin: 0 auto; padding: 0 20px; }'));
  check('mobile container padding unchanged (14px)', has(css, '.container { padding: 0 14px; }'));
  // HONEST UPDATE (fix/homepage-beauty, 2026-11-27): the hero product
  // image was enlarged to rebalance the hero (260px -> 360px basis,
  // 200px -> 260px tall) — the empty middle is smaller now. The
  // shrink behaviour (min-width: 0) and the caption wrap are unchanged.
  check('hero image can shrink (flex 0 1 360px + min-width 0)', has(css, '.hero-image { flex: 0 1 360px; min-width: 0;'));
  check('hero text can shrink (min-width 0)', has(css, '.hero-text { flex: 1; min-width: 0; }'));
  check('hero caption wraps (overflow-wrap)', has(css, '.hero-image-caption') && has(css, 'overflow-wrap: break-word;'));
  // (fix/shop-menu-bar: the fade rules moved OUT of the <=1024px block
  // to top level, so the overlap guard also hides the float on desktop
  // — at 1920px it covered the rightmost product card's Add to Cart.)
  check('WhatsApp scroll-hide rules apply at all widths (top level, not only <=1024px)',
    css.indexOf('.whatsapp-float--scroll {') !== -1 &&
    css.indexOf('.whatsapp-float--scroll {') < css.indexOf('@media (max-width: 1024px)'));
  // Find the <=768px block that holds the mobile WhatsApp size/position
  // rules (there are several 768px blocks in the file).
  let block768 = '';
  {
    const marker = '@media (max-width: 768px)';
    let from = 0;
    for (;;) {
      const start = css.indexOf(marker, from);
      if (start === -1) break;
      // Next @media at line start — a comment inside the block can also
      // mention '@media', so a plain indexOf would cut the block short.
      let end = css.indexOf('\n@media', start + marker.length);
      if (end === -1) end = css.length;
      const block = css.slice(start, end);
      // HONEST UPDATE (feat/mobile-pwa, 2026-11-28): the mobile
      // WhatsApp float moved from bottom: 88px to bottom: 140px —
      // the new mobile bottom nav (60px) + the raised sticky buy
      // bar (~64px) now occupy the bottom 124px, so 88px would
      // overlap the bar (and the overlap guard would hide the
      // float on product pages). 140px clears both.
      if (block.includes('bottom: 140px;')) { block768 = block; break; }
      from = start + marker.length;
    }
  }
  check('WhatsApp scroll-hide rules removed from <=768px block', block768 !== '' && !block768.includes('whatsapp-float--scroll {'));
  // HONEST UPDATE (feat/mobile-pwa, 2026-11-28): bottom: 88px ->
  // 140px (see the finder above) — the float must clear the new
  // mobile bottom nav (60px) + the raised sticky buy bar (~64px).
  check('mobile WhatsApp size/position rules kept', block768.includes('.whatsapp-float {') && block768.includes('bottom: 140px;'));
  const opens = (css.match(/{/g) || []).length;
  const closes = (css.match(/}/g) || []).length;
  check('CSS braces balanced', opens === closes && opens > 0, `${opens} { vs ${closes} }`);

  // footer.ejs: WhatsApp scroll-aware JS now covers <=1024px
  const footerEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'footer.ejs'), 'utf8');
  check('footer JS matchMedia is now <=1024px', footerEjs.includes("matchMedia('(max-width: 1024px)')"));
  check('footer JS no longer uses the 768px WhatsApp query', !footerEjs.includes("matchMedia('(max-width: 768px)')"));

  // Direct EJS render of the homepage (header + hero + footer) with a hero product
  console.log('Direct EJS render (index.ejs)');
  const { buildMenuTree: bmt, buildMenuById } = require('../lib/categories');
  const menu = bmt(catRows);
  const renderFile = util.promisify(ejs.renderFile);
  const html = await renderFile(path.join(__dirname, '..', 'views', 'index.ejs'), {
    cartCount: 0,
    userName: null,
    siteSettings: {
      hero_title: fixes.HERO_TITLE_NEW,
      hero_subtitle: fixes.HERO_SUBTITLE_NEW,
      announcement_text: '',
      logo_url: '/icons/icon-192.png',
      facebook_url: '',
    },
    theme: 'dark',
    shopPhone: '01814697896',
    csrfToken: 'test-csrf',
    assetUrl: (p) => p,
    siteName: 'Goince',
    search: '',
    menuCategories: menu,
    menuById: buildMenuById(menu),
    displayCategories: [{ id: 8, name: 'Home Appliances', image_url: '' }, { id: 12, name: 'Winter Collection', image_url: '' }],
    subCategories: [],
    breadcrumb: [],
    selectedCategory: '',
    selectedCategoryObj: null,
    isSeasonalCategory: false,
    selectedAudience: '',
    sort: 'newest',
    minPrice: '',
    maxPrice: '',
    products: [productRow],
    bestSellers: [productRow],
    variantProductIds: [],
    optionProductIds: [],
    heroProduct: { id: 3, name: 'BINBOND 2521 Men’s Luxury Quartz Watch', price: 990, image: 'watch.jpg' },
    banners: [],
  });
  check('EJS homepage renders hero caption', has(html, 'BINBOND 2521 Men’s Luxury Quartz Watch — ৳990'));
  check('EJS homepage renders new hero title', has(html, 'Best Products, Cash on Delivery'));
  check('EJS homepage renders price filter labels', has(html, 'placeholder="Min ৳"') && has(html, 'aria-label="Maximum price"'));
  check('EJS homepage pills show only non-empty categories', has(html, 'Home Appliances') && has(html, 'Winter Collection') && !has(html, 'Seasonal Products'));

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
  process.exit(0);
})().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
