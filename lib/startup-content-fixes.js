// Startup content fixes (fix/full-width-hero-cleanup) — ekbar-er data
// bodol, code-e noy: server start howar shomoy chole, ar protibar chola
// nirapad (idempotent). Kono row na mille UPDATE 0 row bodlay, tai
// dwitiyo bar cholleo kichu hoy na.
//
// 1. Hero copy: live DB-te hero_title 'Hi' ar hero_subtitle Banglish-e
//    save ache (admin theke kono ek somoy bosano). Code default bodlale
//    live site bodlabe na — setting DB-te thake — tai ekhane sudhu
//    HUBOHU oi duto value mille notun Bangla copy diye bodle deya hoy.
//    Admin pore nijer moto title/subtitle likhle seta ar chhoya hobe na.
// 2. Product-er naam-er banan: 'wastren'/'tow' thaka A.T.Z dress-er
//    naam-ta HUBOHU mille thik kora hoy — slug, daam, stock kichu
//    bodlano hoy na.
'use strict';

const HERO_TITLE_OLD = 'Hi';
const HERO_TITLE_NEW = 'Best Products, Cash on Delivery';
const HERO_SUBTITLE_OLD = 'Dhaka-r vitore 1–2 din, Dhaka-r baire 3–5 dine delivery. Order korar age phone-e confirm kora hoy.';
const HERO_SUBTITLE_NEW = 'Delivery in 1–2 days inside Dhaka, 3–5 days outside Dhaka. Every order is confirmed by phone before dispatch.';

const PRODUCT_OLD_NAME = 'A.T.Z New collection Hit wastren dress tow piece Tops For Women';
const PRODUCT_NEW_NAME = 'A.T.Z New Collection Hit Western Dress Two Piece Tops For Women';

// Product descriptions (fix/product-descriptions-english, PR #120,
// then fix/product-descriptions-remaining, PR #121): all five live
// product descriptions (ids 3–7) were still stored in Bengali script.
// They become professional English here.
//
// Why match by id + "contains Bengali script" instead of the exact
// old value (the way fixHeroCopy works): the stored values may hold
// HTML/markdown around the rendered text, so an exact match can miss
// — that is exactly why the hero migration did not convert the live
// hero title. Matching on the product id and on Bengali script in the
// stored value converts whatever is stored, and an already-English
// description (or a custom English description an admin writes later)
// is never touched. A lone ৳ (U+09F3) does not count as Bengali
// script — same definition as scripts/test-no-bangla.js — so a price
// in an English description never triggers a rewrite. Running the
// fixer twice changes nothing the second time.
//
// PR #121 — why PR #119 only converted part of the live shop:
// after a full STOP→START restart only product 3 (both fields) and
// product 4's long description had converted; product 4's short
// description and products 5, 6 and 7 were still Bangla. The old
// fixer had no error handling inside its loop: one failed UPDATE
// threw out of the whole function, server.js caught it once and
// only logged the message, and every product after the failure
// never ran. The stop point — right after product 4's description
// update, at its short_description update — points at that write:
// short_description is VARCHAR(300) (sql/schema.sql,
// sql/add_short_description.sql), but the PR #119 English short
// for product 4 was 346 characters, 46 over the limit, so on a
// strict-mode MySQL/MariaDB that UPDATE fails with "Data too long
// for column 'short_description'". (Product 3's short is 425
// characters and did land live, so the live column evidently holds
// more than the repo schema says — the exact live error could not
// be read from here, and the old code logged nothing per field;
// the fix below logs every failure with product id + field +
// error, so the next boot names the exact cause instead of
// silently skipping the rest.) The PR #119 tests could never
// catch this: their fake in-memory DB applied every UPDATE
// unconditionally and enforced no column length. Two things
// change here: (1) every product and every field is wrapped in
// its own try/catch with a log line, so one failure can never
// block the others again; (2) the two short texts that were
// still missing are written to fit VARCHAR(300) — product 4's
// new short is 293 characters and product 6's is 156 — so the
// next restart converts the leftovers instead of failing on
// them again. Product 3's 425-character short is left exactly
// as PR #119 wrote it: it is already English live, so the
// Bengali trigger never rewrites it.
const BENGALI_SCRIPT_RE = /[\u0980-\u09f2\u09f4-\u09ff]/;

function containsBengali(value) {
  return typeof value === 'string' && BENGALI_SCRIPT_RE.test(value);
}

// Faithful English translations of the live Bangla descriptions,
// fetched from the live product pages on 2026-11-30. Structure,
// headings, lists, spec values, numbers and brand/model names are
// preserved; only the Bangla sentences become English. Product 7
// renders the intended meaning (the stored text has typos and
// run-together words) instead of translating the typos literally.
// The long descriptions are markdown (the product page renders them
// with marked), so the ## / ### headings and lists are kept. The
// short descriptions are plain text (rendered escaped), so they
// carry no markdown.
const PRODUCT_DESCRIPTIONS_ENGLISH = [
  {
    id: 3,
    shortDescription: `Looking for a watch that is stylish, premium and practical at the same time — for your everyday outfit, your office look, or a special occasion? Then the BINBOND 2521 could be a great addition to your collection.

Its attractive diamond-cut design, stainless steel strap and classic round dial give the watch a premium, elegant look. It will easily match your style for the office, business meetings, parties or everyday use.`,
    description: `## ✨ Why BINBOND 2521?
### 💎 Premium Diamond-Cut Design
The diamond-cut finish on the dial and strap makes the watch even more attractive and premium. Thanks to the stainless steel strap, it is also suitable for everyday use.
### 📅 Dual Calendar Function
Along with showing the time, the watch also shows the date and the day of the week, making it even more useful for everyday use.
### 🌙 Luminous Function
It has a Luminous feature so you can read the time even in low light or in the dark.
### ⚙️ Reliable Quartz Movement
The watch uses a Quartz Movement (PE Model), which is convenient for everyday timekeeping.
### 🕴️ Business & Casual Style
Its classic design easily matches different looks — office, business meetings, parties or casual outfits.
## 📋 Product Specifications
- Brand: BINBOND
- Model: 2521
- For: Men
- Style: Business / Fashion
- Movement: Quartz
- Movement Model: PE
- Movement Origin: China
- Display: Analog / Pointer
- Dial Shape: Round
- Dial Diameter: 43mm
- Case Thickness: 12mm
- Strap Material: Stainless Steel
- Strap Length: 260mm
- Strap Width: 21mm
- Case Material: Alloy
- Glass: Mineral Tempered Glass
- Buckle: Butterfly Buckle
- Buckle Material: Stainless Steel
- Weight: Approximately 110g
- Functions: Luminous, Date & Day Calendar, Impact Resistance
## 🎁 What Comes With the Watch
✅ BINBOND 2521 Watch
✅ Free Watch Box
## 👔 Who Is It For?
The BINBOND 2521 is a versatile watch for men. You can choose it for yourself or as a gift for someone special — for the office, business meetings, parties, birthdays, anniversaries or special occasions.
## 🛍️ Add a Premium Touch to Your Style
A good watch is not just for telling the time — it is also a part of your personality and style. The premium finish and classic design of the BINBOND 2521 can give your everyday look a smart and elegant appearance.
Get your BINBOND 2521 today and add a stylish new piece to your watch collection.`,
  },
  {
    id: 4,
    shortDescription: `Chop garlic, onion, chilli, nuts, vegetables and meat in seconds — just press one button. It runs on USB charging and fits your hand, saving time and effort in the kitchen. The stainless steel blade is easy to wash, and being small and light, you can take it travelling, on picnics or camping.`,
    description: `Chopping garlic, cutting onion or mincing chilli for everyday cooking takes a lot of time and leaves your hands aching. This electric chopper does that work in a few seconds. Put the ingredients inside, fit the lid, and press one button.
What You Can Do With It
- Chop or mince garlic, ginger, onion and green chilli
- Crush or grind nuts and spices
- Cut vegetables and meat into small pieces
- Mash food soft for your baby's meals
- Chop ingredients for smoothies
Key Features
1. Fast & Easy: One press does the job — usually in under 30 seconds. Press the button again if you want it finer.
2. 4-in-1 Function: Chopping, mincing, peeling assistance, and a cleaning brush — all in one device.
3. Comfortable Grip: Its shape sits comfortably in your hand, so your hand does not get tired while using it.
4. Stainless Steel Blade: Cuts garlic, chilli and vegetables evenly.
5. Easy to Clean: The cup and blade come apart. Add a little detergent and water inside, run it for 5 seconds, then rinse under running water.
6. USB Rechargeable: Use it cord-free and take it anywhere you like.
7. Compact & Portable: Size about 20.5 × 9.5 × 8 cm.
Specifications
- Color: Green
- Size: About 20.5 × 9.5 × 8 cm
- Material: ABS plastic and stainless steel
- Charging: USB
What's in the Box
- 1 Handheld Electric Food Chopper
Note: Because of monitor and lighting differences, the actual colour of the product may differ slightly from the photos. Because it is measured by hand, the size may vary by 1–2 cm.`,
  },
  {
    id: 5,
    shortDescription: `Portable Sewing Machine MLSM-202 — for small everyday stitching, alterations and little sewing jobs around the house. It has double speed control, double thread stitching, a bright LED light and a built-in blade. Small and light, it takes up little space at home and is easy to carry anywhere.`,
    description: `We bring you the popular Portable Sewing Machine MLSM-202, to take the hassle out of small everyday stitching, alterations and little sewing jobs around the house. With modern features, double speed control and a compact design, this mini sewing machine is very effective for household work.
Sewing is now in the palm of your hand. Make small household stitching and repairs faster and more precise!
Key Features
1. Double Speed Control: The machine's speed can be set high or low to suit the work.
2. Dual Thread Stitching: The machine uses thread from both the top and the bottom, so the stitch is strong and does not come undone easily.
3. LED Light: A bright LED light for fine, precise stitching.
4. Built-in Cutter: A built-in blade for cutting the thread after sewing.
5. Foot Pedal: Press the pedal to run the machine, so both hands stay free to hold the fabric.
6. Portable & Lightweight: Small in size and light in weight, it takes up little space at home and is easy to carry.
Where to Use
- Quickly repair a torn part of a garment or a stitch that has come undone
- Make or alter small clothes for children
- Sew household items like curtains, cushion covers or tablecloths
Specifications
- Model: MLSM-202
- Speed: Double Speed (Low / High)
- Stitch System: Dual Thread (Upper & Lower)
- Light: LED
- Cutter: Built-in
- Control: Foot Pedal
- Best For: Thin to medium cotton or regular fabric
What's in the Box
- 3 Bobbins
- 1 Foot Pedal
- 1 Needle
- 1 Needle Threader (tool for threading the needle)
Caution: This machine works best on thin to medium cotton or regular fabric. To keep the machine lasting and to avoid breaking the needle, do not sew jeans or excessively thick fabric.
Make your everyday sewing easier and hassle-free — get this portable sewing machine today!`,
  },
  {
    id: 6,
    shortDescription: `Keep opened packets of chips, biscuits, muri and other foods airtight and fresh. With the 2-in-1 Mini Bag Sealer & Cutter you can seal and cut bags quickly.`,
    description: `No more worrying about open food packets going soft in the air! 🥨
The Handheld Mini Bag Sealer & Cutter is a smart 2-in-1 kitchen gadget that lets you easily seal open packets of chips, biscuits, muri, chanachur and various dry foods.
### ✨ Why Use It?
If an opened food packet is not closed properly, air gets in and can spoil the crispness and taste of the food. This Mini Bag Sealer helps close the mouth of the packet with heat sealing, so food can be stored better.
### 🔥 Fast & Easy Sealing
Simply place the mouth of the plastic bag on the sealer's sealing part and run the device — the heat seals the mouth of the bag. It is easy and convenient for everyday use.
### ✂️ Built-in Cutter
You do not need to look for separate scissors to open a bag or cut off an extra part. The built-in cutter on the device lets you cut the bag as needed.
### 🧲 Smart Magnetic Design
Thanks to the magnetic surface on the back, it can be stuck to the fridge door. That takes up less space in the kitchen and keeps it within easy reach when you need it.
### 🎒 Small & Portable
Its compact handheld design makes it easy to carry. It can be used in the kitchen as well as at the office, on picnics or while travelling.
### ⭐ Key Features
✓ 2-in-1 Bag Sealer & Cutter
✓ Fast Heat Sealing
✓ Built-in Safety Cutter
✓ Compact & Lightweight Design
✓ Portable and easy to use
✓ Magnetic Back Surface
✓ Suitable for various plastic food packets
✓ Usable in the Kitchen and while Travelling
### 📦 What's in the Package
1 × Handheld Mini Bag Sealer & Cutter
1 × USB Charging Cable
1 × User Manual
### 🛒 A Small but Essential Gadget for Your Kitchen
The Handheld Mini Bag Sealer & Cutter can be a great everyday helper for easily closing and tidying away open food packets.`,
  },
  {
    id: 7,
    shortDescription: `A new stylish and fashionable two-piece dress for women`,
    description: `Product details of
A new stylish and fashionable two-piece dress for women
Shirt: Butter silk
Pant: Butter silk
Body: Free size (42)
Top length: 36
Pant length: 36+
(100% genuine)
We sell products from a renowned brand. We always work to keep our product quality intact — the products are made by skilled craftsmen, so the finishing of each of our products is of very good quality. Each of our products is made to match the photos, so you can order reliably. The exact product shown in the photo will reach you.
A new stylish and fashionable two-piece dress for women`,
  },
];

// Footer "About" text: the stored value lost its last letters and reads
// "...3–5 dine deliver" in the footer. Only the exact truncated value
// is repaired — a custom footer text is never touched. The replacement is
// consistent English (the old text mixed Romanized Bangla and English in
// one sentence: "Dhaka-r vitore 1–2 din, Dhaka-r baire 3–5 dine delivery.").
const FOOTER_ABOUT_TRUNCATED = 'Bangladesh-er online shop — Cash on Delivery, Dhaka-r vitore 1–2 din, Dhaka-r baire 3–5 dine deliver';
const FOOTER_ABOUT_TRUNCATED_DOT = FOOTER_ABOUT_TRUNCATED + '.';
const FOOTER_ABOUT_FULL = 'Online shop in Bangladesh — Cash on Delivery, delivery in 1–2 days inside Dhaka, 3–5 days outside Dhaka.';

// Delivery time text: the stored zones say "1-2 din" / "3-5 din" while
// the placeholders and the code fallbacks say "days" — one wording
// ("days") everywhere. Only the exact old values are normalised.

// Hero title/subtitle: shudhu HUBOHU purono value thakle bodlay.
async function fixHeroCopy(db) {
  await db.query(
    'UPDATE settings SET setting_value = ? WHERE setting_key = ? AND setting_value = ?',
    [HERO_TITLE_NEW, 'hero_title', HERO_TITLE_OLD]);
  await db.query(
    'UPDATE settings SET setting_value = ? WHERE setting_key = ? AND setting_value = ?',
    [HERO_SUBTITLE_NEW, 'hero_subtitle', HERO_SUBTITLE_OLD]);
}

// Product-er naam: shudhu HUBOHU purono naam mille bodlay.
async function fixProductName(db) {
  await db.query(
    'UPDATE products SET name = ? WHERE name = ?',
    [PRODUCT_NEW_NAME, PRODUCT_OLD_NAME]);
}

// Footer About: shudhu kata (truncated) value mille purno bakko diye bodlay.
async function fixFooterAbout(db) {
  await db.query(
    'UPDATE settings SET setting_value = ? WHERE setting_key = ? AND setting_value = ?',
    [FOOTER_ABOUT_FULL, 'footer_about', FOOTER_ABOUT_TRUNCATED]);
  await db.query(
    'UPDATE settings SET setting_value = ? WHERE setting_key = ? AND setting_value = ?',
    [FOOTER_ABOUT_FULL, 'footer_about', FOOTER_ABOUT_TRUNCATED_DOT]);
}

// Delivery Zones-er somoy: shudhu HUBOHU '1-2 din' / '3-5 din' mille
// 'days' diye bodlay — charge, naam, status kichu bodlano hoy na.
async function fixDeliveryTimeText(db) {
  await db.query(
    "UPDATE delivery_zones SET delivery_time = '1–2 days' WHERE delivery_time = '1-2 din'");
  await db.query(
    "UPDATE delivery_zones SET delivery_time = '3–5 days' WHERE delivery_time = '3-5 din'");
}

// Product descriptions: for each of the five products above, read the
// stored description + short_description by id and replace a value
// only when it still contains Bengali script. An already-English (or
// admin-written) value is never touched, and a second boot changes
// nothing — the English replacements contain no Bengali script.
//
// PR #121: every product AND every field runs inside its own
// try/catch and logs its own failure (product id + field + error).
// PR #119 had no handling here, so one failed UPDATE — the
// product-4 short_description write, 46 characters over the
// VARCHAR(300) limit — aborted the whole loop and products 5, 6
// and 7 never ran, with nothing in the log saying which write
// failed. Now a failed write is logged and the loop carries on:
// a bad field can never block the other fields or products again.
async function fixProductDescriptions(db) {
  for (const product of PRODUCT_DESCRIPTIONS_ENGLISH) {
    try {
      const [rows] = await db.query(
        'SELECT id, description, short_description FROM products WHERE id = ?',
        [product.id]);
      const row = rows && rows[0];
      if (!row) continue;
      if (containsBengali(row.description)) {
        try {
          await db.query(
            'UPDATE products SET description = ? WHERE id = ?',
            [product.description, product.id]);
        } catch (err) {
          console.error(`Startup product description fix failed (product ${product.id}, description):`, err.message);
        }
      }
      if (product.shortDescription && containsBengali(row.short_description)) {
        try {
          await db.query(
            'UPDATE products SET short_description = ? WHERE id = ?',
            [product.shortDescription, product.id]);
        } catch (err) {
          console.error(`Startup product description fix failed (product ${product.id}, short_description):`, err.message);
        }
      }
    } catch (err) {
      console.error(`Startup product description fix failed (product ${product.id}):`, err.message);
    }
  }
}

module.exports = {
  fixHeroCopy,
  fixProductName,
  fixFooterAbout,
  fixDeliveryTimeText,
  fixProductDescriptions,
  containsBengali,
  HERO_TITLE_OLD,
  HERO_TITLE_NEW,
  HERO_SUBTITLE_OLD,
  HERO_SUBTITLE_NEW,
  PRODUCT_OLD_NAME,
  PRODUCT_NEW_NAME,
  PRODUCT_DESCRIPTIONS_ENGLISH,
};
