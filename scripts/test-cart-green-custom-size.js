// Green Add to Cart + immediate custom-size Add (fix/cart-green-custom-size-add).
//
//   (1) Product-page Add to Cart (buy box + sticky bar, .btn-add-cart):
//       donal asked for a VISIBLE background colour by default — the
//       solid navy read as almost black/invisible in dark mode. It is
//       now a vivid green gradient (green already means "cart/added"
//       on this site, and it is distinct from navy/gold/purple/
//       magenta/burgundy). Buy Now's sunset gradient is UNCHANGED,
//       homepage card buttons (.btn-card) are UNCHANGED.
//   (2) Admin Add/Edit Product option editors — ONE source of truth:
//       the SELECTED chips. Tick a preset and it becomes a selected
//       chip (the preset stays ticked while its chip exists);
//       untick it and the chip goes away. Click a chip's × and the
//       chip goes away AND its preset unticks. Type a value and
//       click Add (or Enter) and it becomes a selected chip right
//       away. A chip is a real checked *_values checkbox, so saving
//       works through the EXISTING server logic (routes/admin.js
//       unions *_values + custom_* — NO save-shape change).
//       The Selected row is ALWAYS visible (with a "Nothing
//       selected yet" hint when empty) — on Edit it shows the saved
//       values as chips even before any Size Type is chosen; the
//       Size Type dropdown only chooses WHICH presets are offered.
//       Nothing is pre-selected on Add. Empty / duplicate / 'null'
//       / 'undefined' Adds do nothing.
//       Honestly-changed behaviours (this batch, not regressions):
//       - Edit used to load a saved CUSTOM size (e.g. 5XL) as a
//         pre-filled text box; it now loads as a SELECTED chip
//         (with a × to remove it) and the box stays empty.
//       - The Edit size union used to be inlined (selectedSizes +
//         customSizeValues); it now runs through the shared
//         collectOptionValues() helper (same union, plus the
//         'null' guard) — the DELETE + re-INSERT save is unchanged.
//   (3) ROOT CAUSE found while proving (2) in PR #95: the ADD
//       form's preset checkboxes never rendered at all — the
//       presets IIFE did `container.innerHTML = <DocumentFragment>`,
//       which the browser stringifies to "[object
//       DocumentFragment]" instead of appending the labels. Fixed
//       to appendChild the fragment.
//       The EDIT form's empty custom box on load (donal's screenshot
//       showed none) is covered by stubbed-DOM checks (a) below.
//   (4) 'null' GUARD (fix/options-chip-add-remove): the literal
//       strings 'null' / 'undefined' (and real nulls) are dropped
//       on BOTH ends — server-side in collectOptionValues() (and
//       the Edit size union + the options/add route, which share
//       it), and client-side in every editor (typed values, and
//       the Edit page's `existing` list before rendering). A stored
//       'null' Size row therefore never shows in the editor again,
//       and the next Update Product deletes it from the database
//       (the Edit save DELETEs all Size rows and re-inserts the
//       selection). A stored typo such as 'nch' is NOT filtered —
//       it shows as a chip with a ×, so donal can remove it in
//       one click.
//   (5) Custom Size Types (feat/size-type-manager): donal asked to
//       add and remove Size Types himself ("size type add remove
//       jeno korte pari sei option ta dio"). The four built-ins
//       (Clothing, Shoes, Kids Clothing, General) are now server
//       constants (routes/admin.js BUILTIN_SIZE_TYPES); his own
//       types live in a new size_type_presets table (sql/
//       size_type_presets.sql, auto-created on boot in server.js).
//       The Add/Edit GET routes merge built-ins + customs and pass
//       them to the template, which renders them ONCE as the
//       #size-type-data JSON blob — both inline size scripts read
//       that blob (the old duplicated hardcoded preset objects are
//       now only a no-blob fallback, so they can never diverge).
//       A shared manager script (bottom of the template, one copy
//       for Add + Edit) adds "+ Add Size Type" (name + comma-
//       separated sizes, JSON fetch with the x-csrf-token header)
//       and a Remove button per CUSTOM type (confirm, then a JSON
//       delete that touches ONLY the preset row — products keep
//       their stored sizes). Built-ins are never listed for removal
//       and have no database row, so they cannot be deleted; hiding
//       a built-in was deliberately NOT added (it would need a
//       hidden-list store and risks confusing the preset mapping).
//       Validation on both ends: name required + unique
//       (case-insensitive, against built-ins and customs), at least
//       1 size; empty / duplicate / 'null' / 'undefined' sizes are
//       dropped (same guard discipline as (4)). bestType on Edit
//       auto-selects a custom type when the sizes match it.
//   (6) Option-group collapse (fix/options-collapse-colors-
//       weights): donal asked that Colors/Weights NOT show
//       automatically — "default vabe only size type dekhabe".
//       Colors + Weights now start COLLAPSED behind header
//       toggles ("🎨 Colors — 0 selected ▸") on Add and Edit; the
//       header summary names the selection (live on Add, server-
//       rendered on Edit); collapsing only hides the body, so
//       selections still submit. No localStorage memory —
//       collapsed every load. Sizes are unchanged and always
//       visible. Section 11 below proves it; sections 7 + 10
//       still prove the PR #97 chip/'null' behaviour and the
//       PR #98 custom size types on the same renders.
//
// No live MySQL needed: source + CSS checks, direct EJS renders,
// and the REAL inline size scripts run in a stubbed DOM (vm sandbox,
// same pattern as test-cart-buying.js — no headless browser).
// The manager fetch() calls are stubbed in the same sandbox.
//
// Run:  node scripts/test-cart-green-custom-size.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const vm = require('vm');
const ejs = require('ejs');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
const adminFormEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'admin', 'add-product.ejs'), 'utf8');
const productEjs = fs.readFileSync(path.join(__dirname, '..', 'views', 'product.ejs'), 'utf8');
const adminJs = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf8');
const serverJs = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const sizeTypeSql = fs.readFileSync(path.join(__dirname, '..', 'sql', 'size_type_presets.sql'), 'utf8');
const renderFile = util.promisify(ejs.renderFile);
const adminFormPath = path.join(__dirname, '..', 'views', 'admin', 'add-product.ejs');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// WCAG relative luminance / contrast vs white (same maths as the
// PR #93 gradient note, computed here so the numbers are not
// hand-typed).
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastVsWhite(hex) {
  return (1.05 / (luminance(hex) + 0.05)).toFixed(2);
}

// ---------- 1. Green Add to Cart: CSS ----------
check('css: .btn-add-cart has a vivid GREEN gradient by default (#16a34a -> #15803d -> #166534), white bold text',
  /\.btn-add-cart \{[^}]*background:\s*linear-gradient\(135deg, #16a34a 0%, #15803d 52%, #166534 100%\)[^}]*color:\s*#fff[^}]*font-weight:\s*700/.test(cssNoComments));
check('css: the gradient is NO LONGER solid navy (the old var(--navy) background is gone from .btn-add-cart)',
  !/\.btn-add-cart \{[^}]*background:\s*var\(--navy\)/.test(cssNoComments));
const greenStops = ['#16a34a', '#15803d', '#166534'];
greenStops.forEach((stop) => {
  const ratio = Number(contrastVsWhite(stop));
  check(`css contrast: green stop ${stop} vs white bold text is ${ratio}:1 (>= 3:1 large/bold bar${ratio >= 4.5 ? ', also >= 4.5:1' : ''})`,
    ratio >= 3.0);
});
check('css contrast: at least two of the three green stops pass 4.5:1 (only the vivid lightest stop sits at 3.30:1)',
  greenStops.filter((s) => Number(contrastVsWhite(s)) >= 4.5).length >= 2);
check('css: hover lifts + brightens on the green (filter brightness, translateY -2px, green glow), white text kept',
  /\.btn-add-cart:hover \{[^}]*filter:\s*brightness\(1\.08\)[^}]*transform:\s*translateY\(-2px\)[^}]*box-shadow:[^}]*rgba\(22, 163, 74/.test(cssNoComments)
  && !/\.btn-add-cart:hover \{[^}]*background:\s*var\(--accent\)/.test(cssNoComments));
check('css: focus-visible ring is green, disabled stays muted, .25s transition kept',
  /\.btn-add-cart:focus-visible \{[^}]*outline:\s*3px solid #16a34a/.test(cssNoComments)
  && /\.btn-add-cart:disabled \{[^}]*background:\s*var\(--border-strong\)[^}]*color:\s*var\(--text-muted\)[^}]*cursor:\s*not-allowed/.test(cssNoComments)
  && /\.btn-add-cart \{[^}]*transition:[^}]*\.25s/.test(cssNoComments));
check('css: AJAX states still readable on green (is-loading wait + .85 opacity, is-success solid site green + white)',
  /\.btn-add-cart\.is-loading \{[^}]*cursor:\s*wait[^}]*opacity:\s*\.85/.test(cssNoComments)
  && /\.btn-add-cart\.is-success \{[^}]*background:\s*var\(--success\)[^}]*color:\s*#fff/.test(cssNoComments));
check('css: Buy Now sunset gradient is EXACTLY unchanged (orange #ea580c -> red #dc2626 -> rose #be123c)',
  /\.btn-buy-now \{[^}]*background:\s*linear-gradient\(135deg, #ea580c 0%, #dc2626 52%, #be123c 100%\)/.test(cssNoComments));
check('css: homepage card buttons (.btn-card) are UNTOUCHED — still solid navy, gold hover (product page only)',
  /\.btn-card \{[^}]*background:\s*var\(--navy\)/.test(cssNoComments)
  && /\.btn-card:hover \{[^}]*background:\s*var\(--success\)/.test(cssNoComments));
check('css: reduced-motion still kills the button transitions',
  /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.btn-buy-now, \.btn-add-cart \{[^}]*transition:\s*none/.test(css));
check('product page: buy-box + sticky-bar buttons still share .btn-add-cart, IDs/names unchanged',
  /<button type="submit" class="btn-primary btn-add-cart" id="add-to-cart-btn"/.test(productEjs)
  && /<button type="button" class="btn-primary btn-add-cart" id="sticky-buy-btn"/.test(productEjs)
  && /<button type="submit" name="buy_now" value="1" class="btn-buy-now" id="buy-now-btn"/.test(productEjs)
  && /class="btn-buy-now" id="express-gateway-btn"/.test(productEjs));

// ---------- 2. Stubbed DOM (runs the REAL inline size scripts) ----------
// Mimics the browser bits the size IIFEs touch: getElementById,
// createElement/createTextNode/createDocumentFragment, innerHTML
// (a DocumentFragment assigned to innerHTML stringifies to
// "[object DocumentFragment]" in a real browser — the stub does
// the same, so the old Add-presets bug is observable), append /
// appendChild (fragments move their children), remove, listeners.
function makeTextNode(text) {
  return { nodeType: 3, textContent: String(text), parentNode: null, remove() {} };
}
function makeFragment() {
  const frag = {
    nodeType: 11, children: [], parentNode: null,
    // A real DocumentFragment stringifies to "[object
    // DocumentFragment]" — so does this stub, which is what makes
    // the old `innerHTML = <fragment>` bug observable.
    toString() { return '[object DocumentFragment]'; },
    appendChild(child) {
      if (child.parentNode) child.remove();
      child.parentNode = frag; frag.children.push(child); return child;
    },
  };
  return frag;
}
function makeStubEl(tag) {
  const el = {
    tagName: String(tag || 'div').toUpperCase(), nodeType: 1,
    children: [], _listeners: {}, _attrs: {}, style: {},
    textContent: '', value: '', name: '', type: '', checked: false,
    disabled: false, className: '', placeholder: '', parentNode: null,
    appendChild(child) {
      if (child && child.nodeType === 11) {
        child.children.slice().forEach((c) => el.appendChild(c));
        child.children.length = 0;
        return child;
      }
      if (child.parentNode) child.remove();
      child.parentNode = el; el.children.push(child); return child;
    },
    append(...nodes) {
      nodes.forEach((n) => {
        if (typeof n === 'string') el.appendChild(makeTextNode(n));
        else if (n) el.appendChild(n);
      });
    },
    remove() {
      if (el.parentNode) {
        const i = el.parentNode.children.indexOf(el);
        if (i >= 0) el.parentNode.children.splice(i, 1);
        el.parentNode = null;
      }
    },
    addEventListener(type, fn) { (el._listeners[type] = el._listeners[type] || []).push(fn); },
    fire(type, ev) { (el._listeners[type] || []).forEach((fn) => fn.call(el, ev || {})); },
    setAttribute(k, v) { el._attrs[k] = String(v); },
    getAttribute(k) { return el._attrs[k] === undefined ? null : el._attrs[k]; },
    querySelectorAll(sel) {
      const out = [];
      const m = sel.match(/^([a-z]+)\[name="([^"]+)"\](:checked)?$/i);
      (function walk(node) {
        node.children.forEach((c) => {
          if (c.nodeType !== 1) return;
          if (m && c.tagName.toLowerCase() === m[1].toLowerCase() && c.name === m[2]
            && (!m[3] || c.checked)) out.push(c);
          walk(c);
        });
      })(el);
      return out;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return el._innerHTML || ''; },
    set(v) { el.children.length = 0; el._innerHTML = String(v); },
    configurable: true,
  });
  return el;
}
function makeDoc(els) {
  return {
    getElementById(id) { return els[id] || null; },
    createElement(tag) { return makeStubEl(tag); },
    createTextNode(text) { return makeTextNode(text); },
    createDocumentFragment() { return makeFragment(); },
  };
}
function extractScript(html, marker) {
  const re = /<script>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) { if (m[1].includes(marker)) return m[1]; }
  return null;
}
function runScript(code, doc) {
  vm.runInNewContext(code, { document: doc, console });
}
// Flat list of descendant elements (labels, inputs, buttons...).
function descendants(el) {
  const out = [];
  if (!el || !el.children) return out;
  (function walk(node) {
    node.children.forEach((c) => { out.push(c); if (c.children) walk(c); });
  })(el);
  return out;
}
function customInputs(fieldsEl) {
  return descendants(fieldsEl).filter((e) => e.tagName === 'INPUT' && e.name === 'custom_sizes');
}
function rowButtons(fieldsEl) {
  return descendants(fieldsEl).filter((e) => e.tagName === 'BUTTON');
}
function chips(addedEl) {
  if (!addedEl) return [];
  return descendants(addedEl).filter((e) => e.tagName === 'LABEL');
}
function chipValues(addedEl) {
  return chips(addedEl).map((label) => {
    const box = descendants(label).find((e) => e.tagName === 'INPUT' && e.name === 'size_values');
    return box ? box.value : null;
  });
}
function chipChecked(addedEl) {
  return chips(addedEl).map((label) => {
    const box = descendants(label).find((e) => e.tagName === 'INPUT' && e.name === 'size_values');
    return box ? box.checked : false;
  });
}
function presetBoxes(optionsEl) {
  return descendants(optionsEl).filter((e) => e.tagName === 'INPUT' && e.name === 'size_values');
}
function presetValues(optionsEl) {
  return presetBoxes(optionsEl).map((b) => b.value);
}
function typeIntoAdd(input, value) {
  input.value = value;
  const row = input.parentNode;
  const addBtn = descendants(row).find((e) => e.tagName === 'BUTTON' && e.textContent === 'Add');
  if (!addBtn) return false;
  addBtn.fire('click', {});
  return true;
}

// ---------- 3. EJS renders ----------
const adminLocals = {
  siteName: 'Goince', csrfToken: 'tok123', categories: [], categoryGroups: [], categoryFlat: [],
  galleryImages: [], options: [], relatedIds: [], allProducts: [], videos: [],
  adminDisplayName: 'Admin', adminPhotoUrl: null, siteSettings: {},
  attributes: [], relatedProducts: [], selectedRelated: [], variants: [], stockHistory: [],
  // Custom Size Types (feat/size-type-manager): one custom type, so
  // every render below carries built-ins + a custom type — the same
  // shape routes/admin.js loadSizeTypes() passes.
  sizeTypeOptions: [
    { key: 'clothing', label: 'Clothing', builtin: true },
    { key: 'shoes', label: 'Shoes', builtin: true },
    { key: 'kids', label: 'Kids Clothing', builtin: true },
    { key: 'general', label: 'General', builtin: true },
    { key: 'custom:3', label: 'Jeans Waist', builtin: false, sizes: ['28', '30', '32', '34'] },
  ],
  sizeTypePresets: {
    clothing: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', 'Free Size'],
    shoes: ['36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47'],
    kids: ['0-3 Months', '3-6 Months', '6-12 Months', '1-2 Years', '2-3 Years', '3-4 Years', '5-6 Years', '7-8 Years', '9-10 Years', '11-12 Years'],
    general: ['Small', 'Medium', 'Large', 'Extra Large', 'One Size'],
    'custom:3': ['28', '30', '32', '34'],
  },
};
const sizeOptions = [
  { option_label: 'Size', value_name: 'S' },
  { option_label: 'Size', value_name: 'M' },
  { option_label: 'Size', value_name: 'L' },
  { option_label: 'Size', value_name: 'XL' },
];

(async () => {
  let addHtml = '';
  let editNoSizesHtml = '';
  let editWithSizesHtml = '';
  let editCustomOnlyHtml = '';
  let editJeansHtml = '';
  try {
    addHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, { product: null }));
  } catch (e) { check('render: Add Product form renders (EJS)', false, String(e && e.message)); }
  try {
    editNoSizesHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 9, name: 'New Tee', free_shipping: 0 }, options: [],
    }));
  } catch (e) { check('render: Edit Product (no sizes) renders (EJS)', false, String(e && e.message)); }
  try {
    editWithSizesHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 7, name: 'A.T.Z Two-Piece Tops', free_shipping: 0 }, options: sizeOptions,
    }));
  } catch (e) { check('render: Edit Product (S/M/L/XL sizes) renders (EJS)', false, String(e && e.message)); }
  try {
    editCustomOnlyHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 8, name: 'Big Tee', free_shipping: 0 },
      options: [{ option_label: 'Size', value_name: '5XL' }],
    }));
  } catch (e) { check('render: Edit Product (custom-only size 5XL) renders (EJS)', false, String(e && e.message)); }
  try {
    editJeansHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 11, name: 'Slim Jeans', free_shipping: 0 },
      options: [
        { option_label: 'Size', value_name: '28' },
        { option_label: 'Size', value_name: '30' },
      ],
    }));
  } catch (e) { check('render: Edit Product (custom-type sizes 28/30) renders (EJS)', false, String(e && e.message)); }

  // Source-level markers for the new flow (both sections).
  // CHANGED in fix/options-collapse-colors-weights (honest
  // update, not a weakening): the Selected COLORS / WEIGHTS rows
  // are no longer always visible — they live inside the collapsed
  // option-group bodies now (that IS the batch: donal asked that
  // Colors/Weights not show automatically). The Selected SIZES
  // rows are still ALWAYS visible, and the colors/weights rows
  // themselves are unchanged — only their parent body starts
  // display:none, behind a header that names the selection.
  check('source: BOTH sections have a dedicated "Selected sizes" container, separate from the preset container, and it is NEVER hidden (always visible, no display:none)',
    /id="add_added_sizes"/.test(adminFormEjs) && /id="edit_added_sizes"/.test(adminFormEjs)
    && adminFormEjs.indexOf('id="add_added_sizes"') > adminFormEjs.indexOf('id="add_custom_size_fields"')
    && adminFormEjs.indexOf('id="edit_added_sizes"') > adminFormEjs.indexOf('id="edit_custom_size_fields"')
    && !/id="add_added_sizes_wrap" style="display:none/.test(adminFormEjs)
    && !/id="edit_added_sizes_wrap" style="display:none/.test(adminFormEjs)
    && /Selected sizes:/.test(adminFormEjs) && /Selected colors:/.test(adminFormEjs) && /Selected weights:/.test(adminFormEjs));
  check('source: the Selected colors/weights rows now sit INSIDE the collapsed option-group bodies (the batch behaviour) — the rows themselves carry no display:none of their own, only the parent body starts hidden',
    /<div id="add_colors_body" class="option-group-body" style="display:none;">/.test(adminFormEjs)
    && /<div id="add_weights_body" class="option-group-body" style="display:none;">/.test(adminFormEjs)
    && adminFormEjs.indexOf('id="add_colors_body"') < adminFormEjs.indexOf('id="add_added_colors_wrap"')
    && adminFormEjs.indexOf('id="add_weights_body"') < adminFormEjs.indexOf('id="add_added_weights_wrap"')
    && !/id="add_added_colors_wrap" style="display:none/.test(adminFormEjs)
    && !/id="add_added_weights_wrap" style="display:none/.test(adminFormEjs));
  check('source: helper text explains the new flow in plain English (both sections)',
    /Type a size and click Add — it appears as a selected size right away/.test(adminFormEjs)
    && (adminFormEjs.match(/Type a size and click Add — it appears as a selected size right away/g) || []).length === 2);
  // CHANGED in fix/options-chip-add-remove (honest update, not a
  // weakening): the Edit size union used to be inlined here as
  // selectedSizes + customSizeValues; it now runs through the
  // shared collectOptionValues() helper — the same union, plus
  // the 'null' guard. The DELETE + re-INSERT save is unchanged.
  check('source: Edit handler still DELETEs + re-INSERTs the size union — now via the shared collectOptionValues() helper (same union + null guard)',
    /const finalSizes = collectOptionValues\(size_values, custom_sizes\);/.test(adminJs)
    && (adminJs.match(/collectOptionValues\(size_values, custom_sizes\)/g) || []).length >= 2
    && /DELETE FROM product_options WHERE product_id = \? AND LOWER\(option_label\) = 'size'/.test(adminJs)
    && /size_management === '1'/.test(adminJs)
    && !/const selectedSizes = Array\.isArray\(size_values\)/.test(adminJs)
    && !/const customSizeValues = String\(custom_sizes/.test(adminJs));
  check('source: "+ Add Another Size" still wires to addCustomField (both sections)',
    (adminFormEjs.match(/addEventListener\('click', function \(\) \{\s*addCustomField\(''\);\s*\}\)/g) || []).length >= 2);

  // ---------- 4. EDIT section in a stubbed DOM ----------
  function runEdit(html) {
    const els = {};
    ['edit_size_type', 'edit_size_options', 'edit_custom_size_fields', 'edit_add_custom_size_button',
      'edit_added_sizes_wrap', 'edit_added_sizes'].forEach((id) => {
      els[id] = makeStubEl(id === 'edit_size_type' ? 'select' : (id === 'edit_add_custom_size_button' ? 'button' : 'div'));
      els[id].id = id;
    });
    const code = extractScript(html, 'edit_custom_size_fields');
    if (!code) return { els, code: null };
    runScript(code, makeDoc(els));
    return { els, code };
  }

  // (a) donal's screenshot shape: product WITH preset-only sizes
  //     (S/M/L/XL, Size Type Clothing) must still get one empty box.
  if (editWithSizesHtml) {
    const { els, code } = runEdit(editWithSizesHtml);
    check('(a) edit script found in rendered HTML', !!code);
    if (code) {
      check('(a) edit with S/M/L/XL sizes: Size Type auto-detected as clothing, presets S/M/L/XL checked',
        els.edit_size_type.value === 'clothing'
        && presetValues(els.edit_size_options).join(',') === 'XS,S,M,L,XL,XXL,3XL,4XL,Free Size'
        && ['S', 'M', 'L', 'XL'].every((v) => presetBoxes(els.edit_size_options).find((b) => b.value === v && b.checked)));
      const inputs = customInputs(els.edit_custom_size_fields);
      check('(a) edit with S/M/L/XL sizes: EXACTLY ONE empty custom-size input exists on load (the missing box in donal\'s screenshot)',
        inputs.length === 1 && inputs[0].value === '');
      check('(a) edit with S/M/L/XL sizes: the empty box carries form="product-main-form" (submits with the form)',
        inputs.length === 1 && inputs[0].getAttribute('form') === 'product-main-form');
    }
  }
  if (editNoSizesHtml) {
    const { els, code } = runEdit(editNoSizesHtml);
    if (code) {
      const inputs = customInputs(els.edit_custom_size_fields);
      check('(a) edit with NO sizes: exactly one empty custom-size input exists on load',
        inputs.length === 1 && inputs[0].value === '');
    }
  }
  if (editCustomOnlyHtml) {
    const { els, code } = runEdit(editCustomOnlyHtml);
    if (code) {
      const inputs = customInputs(els.edit_custom_size_fields);
      // CHANGED in fix/options-chip-add-remove (honest update, not
      // a weakening): a saved CUSTOM size used to load as a
      // pre-filled text box; it now loads as a SELECTED chip (with
      // a × to remove it) and the custom box stays empty.
      check('(a) edit with custom-only size 5XL: the saved size loads as a SELECTED chip (not a pre-filled box); exactly one EMPTY custom box remains',
        chipValues(els.edit_added_sizes).join(',') === '5XL'
        && chipChecked(els.edit_added_sizes)[0] === true
        && inputs.length === 1 && inputs[0].value === '');
    }
  }

  // (b)–(f) the immediate-Add flow, on the S/M/L/XL edit page.
  if (editWithSizesHtml) {
    const { els, code } = runEdit(editWithSizesHtml);
    if (code) {
      const box = customInputs(els.edit_custom_size_fields)[0];
      check('(b) edit: the custom box has an "Add" button (per-box action)',
        !!descendants(box.parentNode).find((e) => e.tagName === 'BUTTON' && e.textContent === 'Add'));
      // (b) type 5XL + Add
      const clicked = typeIntoAdd(box, '5XL');
      check('(b) edit: typing "5XL" + Add creates a CHECKED size_values chip with value 5XL in the dedicated container',
        clicked && chipValues(els.edit_added_sizes).includes('5XL')
        && chipChecked(els.edit_added_sizes)[chipValues(els.edit_added_sizes).indexOf('5XL')] === true
        && !presetValues(els.edit_size_options).includes('5XL'));
      check('(b) edit: the box is cleared after Add, ready for the next size',
        box.value === '');
      check('(b) edit: the chip checkbox carries form="product-main-form" (saves on Update Product)',
        (() => {
          const label = chips(els.edit_added_sizes).find((l) => chipValues(els.edit_added_sizes)[chips(els.edit_added_sizes).indexOf(l)] === '5XL');
          const cb = label && descendants(label).find((e) => e.tagName === 'INPUT' && e.name === 'size_values');
          return cb && cb.getAttribute('form') === 'product-main-form';
        })());
      // (c) empty + duplicate Adds add nothing. The saved sizes
      // are chips too now, so the list is S,M,L,XL + the 5XL
      // added in (b) — none of the three Adds below may change it.
      const before = chips(els.edit_added_sizes).length;
      typeIntoAdd(box, '   ');
      typeIntoAdd(box, '5XL');
      typeIntoAdd(box, 'M'); // already-selected preset (a chip too)
      check('(c) edit: Add with an empty value, a duplicate chip value, or an already-selected preset adds nothing',
        chips(els.edit_added_sizes).length === before && chipValues(els.edit_added_sizes).join(',') === 'S,M,L,XL,5XL');
      // (b2) Enter key works too; a second size lands beside the first
      box.value = '48';
      box.fire('keydown', { key: 'Enter', preventDefault() {} });
      check('(b) edit: pressing Enter in the box Adds too ("48" chip appears, box cleared)',
        chipValues(els.edit_added_sizes).includes('48') && box.value === '');
      // (d) remove a chip with its ×
      const chip48 = chips(els.edit_added_sizes)[chipValues(els.edit_added_sizes).indexOf('48')];
      const xBtn = chip48 && descendants(chip48).find((e) => e.tagName === 'BUTTON' && e.textContent === '×');
      check('(d) edit: each chip has a × remove button', !!xBtn);
      if (xBtn) xBtn.fire('click', {});
      check('(d) edit: clicking × removes that chip only (the saved S/M/L/XL + 5XL chips stay)',
        chipValues(els.edit_added_sizes).join(',') === 'S,M,L,XL,5XL');
      // (e) switching Size Type does NOT wipe the chips
      els.edit_size_type.value = 'shoes';
      els.edit_size_type.fire('change', {});
      check('(e) edit: switching Size Type rebuilds the presets (shoes 36–47) but ALL chips SURVIVE (saved S/M/L/XL + 5XL)',
        presetValues(els.edit_size_options).join(',') === '36,37,38,39,40,41,42,43,44,45,46,47'
        && chipValues(els.edit_added_sizes).join(',') === 'S,M,L,XL,5XL');
      // (f) "+ Add Another Size" still adds an empty box
      const boxesBefore = customInputs(els.edit_custom_size_fields).length;
      els.edit_add_custom_size_button.fire('click', {});
      const boxesAfter = customInputs(els.edit_custom_size_fields);
      check('(f) edit: "+ Add Another Size" still adds another empty box (typed-but-never-Added path intact)',
        boxesAfter.length === boxesBefore + 1 && boxesAfter[boxesAfter.length - 1].value === '');
      check('(f) edit: a typed-but-never-Added value still sits in its custom_sizes box (old save path not broken)',
        (() => {
          boxesAfter[boxesAfter.length - 1].value = '34 inch';
          return customInputs(els.edit_custom_size_fields).some((i) => i.name === 'custom_sizes' && i.value === '34 inch');
        })());
    }
  }

  // ---------- 5. ADD section in a stubbed DOM ----------
  function runAdd(html) {
    const els = {};
    ['size_type', 'size_options', 'add_custom_size_fields', 'add_custom_size_button',
      'add_added_sizes_wrap', 'add_added_sizes'].forEach((id) => {
      els[id] = makeStubEl(id === 'size_type' ? 'select' : (id === 'add_custom_size_button' ? 'button' : 'div'));
      els[id].id = id;
    });
    const presetsCode = extractScript(html, "getElementById('size_type')");
    const customCode = extractScript(html, 'add_custom_size_button');
    const doc = makeDoc(els);
    // The Add size editor is ONE script block now (presets + chips
    // + custom box in a single IIFE), so both markers find the
    // same code — run it once, never twice (a second run would add
    // a second empty custom box).
    if (presetsCode) runScript(presetsCode, doc);
    if (customCode && customCode !== presetsCode) runScript(customCode, doc);
    return { els, presetsCode, customCode };
  }
  if (addHtml) {
    const { els, presetsCode, customCode } = runAdd(addHtml);
    check('(g) add scripts found in rendered HTML (presets + custom)', !!presetsCode && !!customCode);
    if (presetsCode) {
      els.size_type.value = 'clothing';
      els.size_type.fire('change', {});
      check('(g) add: choosing Size Type Clothing renders the 9 preset checkboxes (XS–Free Size)',
        presetValues(els.size_options).join(',') === 'XS,S,M,L,XL,XXL,3XL,4XL,Free Size'
        && presetBoxes(els.size_options).every((b) => b.name === 'size_values'));
      check('(g) add: presets render as real checkboxes, NOT the literal text "[object DocumentFragment]"',
        !els.size_options.innerHTML.includes('[object DocumentFragment]'));
    }
    if (customCode) {
      const inputs = customInputs(els.add_custom_size_fields);
      check('(a) add: exactly one empty custom-size input exists on load',
        inputs.length === 1 && inputs[0].value === '');
      const box = inputs[0];
      const clicked = typeIntoAdd(box, '5XL');
      check('(b) add: typing "5XL" + Add creates a CHECKED size_values chip and clears the box',
        clicked && chipValues(els.add_added_sizes).includes('5XL')
        && chipChecked(els.add_added_sizes)[0] === true && box.value === '');
      const before = chips(els.add_added_sizes).length;
      typeIntoAdd(box, '');
      typeIntoAdd(box, '5XL');
      check('(c) add: empty or duplicate Add adds nothing',
        chips(els.add_added_sizes).length === before);
      els.size_type.value = 'shoes';
      els.size_type.fire('change', {});
      check('(e) add: switching Size Type does NOT wipe the added chip',
        chipValues(els.add_added_sizes).join(',') === '5XL');
      const nBefore = customInputs(els.add_custom_size_fields).length;
      els.add_custom_size_button.fire('click', {});
      check('(f) add: "+ Add Another Size" still adds an empty box',
        customInputs(els.add_custom_size_fields).length === nBefore + 1);
    }
  }

  // ---------- 6. Add Product complete (feat/add-product-complete) ----------
  // (1) Sizes visible on Add: the sizes section is OPEN by default
  //     (markup + the collapsible script forcing it open on Add),
  //     other sections stay collapsed, Edit is untouched.
  // (2) Color + Weight editors on Add: same immediate-Add chip
  //     pattern as sizes, saved by the Add route into
  //     product_options ('Color' / 'Weight').
  // (3) Variants from the Add flow: sizes + colors auto-build the
  //     Size × Color combinations (same rows Manage Variants
  //     creates) and the admin lands on the variants page.
  // (4) Edit keeps working — including mixed Size + Color/Weight
  //     products, which the old either/or Edit display hid.
  if (addHtml) {
    check('(1) add render: sizes section is OPEN by default (no "collapsed" class, aria-expanded="true")',
      /<div class="collapsible-section" data-section="sizes">/.test(addHtml)
      && !/<div class="collapsible-section collapsed" data-section="sizes">/.test(addHtml)
      && /data-section="sizes"[\s\S]{0,600}?aria-expanded="true"/.test(addHtml));
    check('(1) add render: the OTHER sections stay collapsed (only sizes opens)',
      /<div class="collapsible-section collapsed" data-section="pricing">/.test(addHtml)
      && /<div class="collapsible-section collapsed" data-section="inventory">/.test(addHtml)
      && /<div class="collapsible-section collapsed" data-section="related">/.test(addHtml));
    check('(1) add render: section renamed to Size, Color & Weight Options',
      addHtml.includes('Product Size, Color &amp; Weight Options'));
    check('(1) collapsible script forces sizes open on the Add page (stale saved closed state ignored on Add only)',
      /var isAddPage = true;/.test(addHtml)
      && /\(isAddPage && id === 'sizes'\)\s*\n\s*\? true/.test(addHtml));
    check('(1) edit render: isAddPage is false, so Edit keeps its remembered section state',
      editWithSizesHtml && /var isAddPage = false;/.test(editWithSizesHtml));
    check('(1) add render: the old "manage it from the Edit page" note is replaced by the new reality',
      addHtml.includes('Sizes, colors and weights can be set above when you create the product')
      && addHtml.includes('taken to Manage Variants after saving')
      && !addHtml.includes('After saving the product, you can manage Size Variants, Color, or Weight options from the Edit page.'));
    check('(2) add render: Color + Weight editors exist (preset containers, custom boxes, Add buttons, Added rows)',
      ['color_options', 'add_custom_color_fields', 'add_custom_color_button', 'add_added_colors_wrap', 'add_added_colors',
        'weight_options', 'add_custom_weight_fields', 'add_custom_weight_button', 'add_added_weights_wrap', 'add_added_weights']
        .every((id) => addHtml.includes('id="' + id + '"')));
    check('(2) add render: color/weight helper text explains the immediate-Add flow',
      /it appears as a selected color right away/.test(addHtml)
      && /it appears as a selected weight right away/.test(addHtml));
  }

  // Generic stubbed-DOM helpers for the color/weight editors.
  function valuesNamed(containerEl, name) {
    return descendants(containerEl).filter((e) => e.tagName === 'INPUT' && e.name === name).map((b) => b.value);
  }
  function chipsNamed(addedEl, name) {
    return descendants(addedEl).filter((e) => e.tagName === 'LABEL')
      .map((label) => descendants(label).find((e) => e.tagName === 'INPUT' && e.name === name))
      .filter(Boolean);
  }
  function chipValuesNamed(addedEl, name) { return chipsNamed(addedEl, name).map((b) => b.value); }
  function customInputsNamed(fieldsEl, name) {
    return descendants(fieldsEl).filter((e) => e.tagName === 'INPUT' && e.name === name);
  }
  function runAddOptions(html) {
    const els = {};
    ['color_options', 'add_custom_color_fields', 'add_custom_color_button',
      'add_added_colors_wrap', 'add_added_colors',
      'weight_options', 'add_custom_weight_fields', 'add_custom_weight_button',
      'add_added_weights_wrap', 'add_added_weights'].forEach((id) => {
      els[id] = makeStubEl(id.indexOf('_button') >= 0 ? 'button' : 'div');
      els[id].id = id;
    });
    const code = extractScript(html, 'add_custom_color_fields');
    if (!code) return { els, code: null };
    runScript(code, makeDoc(els));
    return { els, code };
  }
  // All three editors in ONE stub doc, so cross-editor survival
  // (a Size Type switch must not wipe color/weight chips) is real.
  function runAddAll(html) {
    const els = {};
    ['size_type', 'size_options', 'add_custom_size_fields', 'add_custom_size_button',
      'add_added_sizes_wrap', 'add_added_sizes',
      'color_options', 'add_custom_color_fields', 'add_custom_color_button',
      'add_added_colors_wrap', 'add_added_colors',
      'weight_options', 'add_custom_weight_fields', 'add_custom_weight_button',
      'add_added_weights_wrap', 'add_added_weights'].forEach((id) => {
      els[id] = makeStubEl(id === 'size_type' ? 'select' : (id.indexOf('_button') >= 0 ? 'button' : 'div'));
      els[id].id = id;
    });
    const doc = makeDoc(els);
    const presetsCode = extractScript(html, "getElementById('size_type')");
    const customCode = extractScript(html, 'add_custom_size_button');
    const optionsCode = extractScript(html, 'add_custom_color_fields');
    // Same dedupe as runAdd: the Add size editor is one block now.
    if (presetsCode) runScript(presetsCode, doc);
    if (customCode && customCode !== presetsCode) runScript(customCode, doc);
    if (optionsCode) runScript(optionsCode, doc);
    return { els, presetsCode, customCode, optionsCode };
  }
  if (addHtml) {
    const { els, code } = runAddOptions(addHtml);
    check('(2) color/weight script found in rendered Add HTML', !!code);
    if (code) {
      check('(2) color presets render on load as real checkboxes (Black/White/Red/Blue/...), weight presets too (100g–5kg)',
        valuesNamed(els.color_options, 'color_values').join(',') === 'Black,White,Red,Blue,Green,Yellow,Orange,Pink,Purple,Brown,Grey,Navy'
        && valuesNamed(els.weight_options, 'weight_values').join(',') === '100g,250g,500g,750g,1kg,2kg,5kg');
      check('(2) presets render as real checkboxes, NOT "[object DocumentFragment]"',
        !els.color_options.innerHTML.includes('[object DocumentFragment]')
        && !els.weight_options.innerHTML.includes('[object DocumentFragment]'));
      check('(2) exactly one empty custom box each for colors and weights on load',
        customInputsNamed(els.add_custom_color_fields, 'custom_colors').length === 1
        && customInputsNamed(els.add_custom_color_fields, 'custom_colors')[0].value === ''
        && customInputsNamed(els.add_custom_weight_fields, 'custom_weights').length === 1
        && customInputsNamed(els.add_custom_weight_fields, 'custom_weights')[0].value === '');
      const colorBox = customInputsNamed(els.add_custom_color_fields, 'custom_colors')[0];
      const weightBox = customInputsNamed(els.add_custom_weight_fields, 'custom_weights')[0];
      const clickedColor = typeIntoAdd(colorBox, 'Maroon');
      check('(2) typing "Maroon" + Add creates a CHECKED color_values chip and clears the box',
        clickedColor && chipValuesNamed(els.add_added_colors, 'color_values').includes('Maroon')
        && chipsNamed(els.add_added_colors, 'color_values').every((b) => b.checked) && colorBox.value === '');
      const clickedWeight = typeIntoAdd(weightBox, '3kg');
      check('(2) typing "3kg" + Add creates a CHECKED weight_values chip and clears the box',
        clickedWeight && chipValuesNamed(els.add_added_weights, 'weight_values').includes('3kg')
        && chipsNamed(els.add_added_weights, 'weight_values').every((b) => b.checked) && weightBox.value === '');
      const beforeColor = chipsNamed(els.add_added_colors, 'color_values').length;
      const beforeWeight = chipsNamed(els.add_added_weights, 'weight_values').length;
      // Tick two presets first: an already-SELECTED preset is a
      // duplicate (an unticked preset is not — typing it is a
      // legitimate new choice, exactly like the size editor).
      descendants(els.color_options).find((e) => e.tagName === 'INPUT' && e.value === 'Red').checked = true;
      descendants(els.weight_options).find((e) => e.tagName === 'INPUT' && e.value === '1kg').checked = true;
      typeIntoAdd(colorBox, '   ');
      typeIntoAdd(colorBox, 'Maroon');
      typeIntoAdd(colorBox, 'Red'); // already-selected preset
      typeIntoAdd(weightBox, '');
      typeIntoAdd(weightBox, '3kg');
      typeIntoAdd(weightBox, '1kg'); // already-selected preset
      check('(2) empty / duplicate / already-selected-preset Adds add nothing (colors or weights)',
        chipsNamed(els.add_added_colors, 'color_values').length === beforeColor
        && chipsNamed(els.add_added_weights, 'weight_values').length === beforeWeight);
      weightBox.value = '10 pcs';
      weightBox.fire('keydown', { key: 'Enter', preventDefault() {} });
      check('(2) pressing Enter in a custom box Adds too ("10 pcs" weight chip appears)',
        chipValuesNamed(els.add_added_weights, 'weight_values').includes('10 pcs') && weightBox.value === '');
      const chip10 = chipsNamed(els.add_added_weights, 'weight_values')
        .map((b, i) => ({ b, i }))
        .find(({ b }) => b.value === '10 pcs');
      const chipLabel = chip10 && descendants(els.add_added_weights).filter((e) => e.tagName === 'LABEL')[chip10.i];
      const xBtn = chipLabel && descendants(chipLabel).find((e) => e.tagName === 'BUTTON' && e.textContent === '×');
      check('(2) each color/weight chip has a × remove button', !!xBtn);
      if (xBtn) xBtn.fire('click', {});
      check('(2) clicking × removes that chip only ("3kg" stays)',
        chipValuesNamed(els.add_added_weights, 'weight_values').join(',') === '3kg');
      els.add_custom_color_button.fire('click', {});
      check('(2) "+ Add Another Color" still adds another empty box',
        customInputsNamed(els.add_custom_color_fields, 'custom_colors').length === 2);
    }
    const all = runAddAll(addHtml);
    if (all.presetsCode && all.customCode && all.optionsCode) {
      const sizeBox = customInputs(all.els.add_custom_size_fields)[0];
      const colorBox = customInputsNamed(all.els.add_custom_color_fields, 'custom_colors')[0];
      const weightBox = customInputsNamed(all.els.add_custom_weight_fields, 'custom_weights')[0];
      typeIntoAdd(sizeBox, '5XL');
      typeIntoAdd(colorBox, 'Maroon');
      typeIntoAdd(weightBox, '3kg');
      all.els.size_type.value = 'shoes';
      all.els.size_type.fire('change', {});
      check('(2) switching Size Type rebuilds size presets but the color + weight chips SURVIVE (separate containers)',
        chipValuesNamed(all.els.add_added_colors, 'color_values').join(',') === 'Maroon'
        && chipValuesNamed(all.els.add_added_weights, 'weight_values').join(',') === '3kg'
        && chipValues(all.els.add_added_sizes).join(',') === '5XL');
    }
  }

  // (3) Server side: the Add route saves colors/weights + builds variants.
  check('(3) server: collectOptionValues helper unions checkbox + free-text values (trimmed, deduped)',
    /function collectOptionValues\(values, custom\) \{/.test(adminJs)
    && /const selected = Array\.isArray\(values\) \? values : \(values \? \[values\] : \[\]\);/.test(adminJs)
    && /const customList = String\(custom \|\| ''\)/.test(adminJs));
  check('(3) server: Add route collects sizes AND colors AND weights through the helper',
    /collectOptionValues\(size_values, custom_sizes\)/.test(adminJs)
    && /collectOptionValues\(color_values, custom_colors\)/.test(adminJs)
    && /collectOptionValues\(weight_values, custom_weights\)/.test(adminJs));
  check('(3) server: Add route inserts Color + Weight rows into product_options (same pattern as Size)',
    /\[result\.insertId, 'Color', value\]/.test(adminJs)
    && /\[result\.insertId, 'Weight', value\]/.test(adminJs)
    && /\[result\.insertId, 'Size', value\]/.test(adminJs));
  check('(3) server: sizes + colors auto-build Size × Color variant rows (find-or-create attributes, no duplicate values)',
    /function createSizeColorVariants\(productId, sizes, colors\) \{/.test(adminJs)
    && /SELECT id FROM attribute_values WHERE attribute_id = \? AND value = \?/.test(adminJs)
    && /INSERT INTO product_variants \(product_id, stock\) VALUES \(\?, 0\)/.test(adminJs)
    && /INSERT INTO product_variant_attributes \(variant_id, attribute_value_id\) VALUES \(\?, \?\)/.test(adminJs)
    && /createSizeColorVariants\(result\.insertId, sizeValues, colorValues\)/.test(adminJs));
  check('(3) server: Add redirects to Manage Variants (?from=add) when combinations were created and the admin may manage variants',
    /if \(variantsCreated > 0 && hasPermission\(req, 'products\.variants'\)\) \{/.test(adminJs)
    && /return res\.redirect\('\/admin\/products\/' \+ result\.insertId \+ '\/variants\?from=add'\);/.test(adminJs));
  check('(3) server: variants page receives fromAdd so it can show the hand-off note',
    /fromAdd: req\.query\.from === 'add'/.test(adminJs));
  check('(3) server: Edit size save no longer blocked by the first-option-label guard (DELETE stays scoped to Size rows only)',
    !/existingSizeOption/.test(adminJs)
    && /DELETE FROM product_options WHERE product_id = \? AND LOWER\(option_label\) = 'size'/.test(adminJs)
    && /size_management === '1'/.test(adminJs));
  check('(3) server: options/add never renames other rows (the old UPDATE product_options SET option_label is gone)',
    !/UPDATE product_options SET option_label/.test(adminJs)
    && /\['Color', 'Weight'\]\.includes\(submittedLabel\)/.test(adminJs));

  // (3) Variants hand-off page renders: banner + the combinations.
  const variantsPath = path.join(__dirname, '..', 'views', 'admin', 'product-variants.ejs');
  const variantsFixture = {
    product: { id: 9, name: 'Tee' },
    attributes: [
      { id: 1, name: 'Size', values: [{ id: 1, value: 'S' }, { id: 2, value: 'M' }] },
      { id: 2, name: 'Color', values: [{ id: 3, value: 'Red' }, { id: 4, value: 'Blue' }] },
    ],
    variants: [
      { id: 1, label: 'Size: S, Color: Red', stock: 0, price: null, compare_at_price: null, barcode: null, image: null },
      { id: 2, label: 'Size: S, Color: Blue', stock: 0, price: null, compare_at_price: null, barcode: null, image: null },
      { id: 3, label: 'Size: M, Color: Red', stock: 0, price: null, compare_at_price: null, barcode: null, image: null },
      { id: 4, label: 'Size: M, Color: Blue', stock: 0, price: null, compare_at_price: null, barcode: null, image: null },
    ],
    selectedValueIds: new Set([1, 2, 3, 4]),
  };
  let variantsAddHtml = '';
  let variantsPlainHtml = '';
  try {
    variantsAddHtml = await renderFile(variantsPath, Object.assign({}, adminLocals, variantsFixture, { fromAdd: true }));
  } catch (e) { check('render: variants page (?from=add) renders', false, String(e && e.message)); }
  try {
    variantsPlainHtml = await renderFile(variantsPath, Object.assign({}, adminLocals, variantsFixture, { fromAdd: false }));
  } catch (e) { check('render: variants page (plain) renders', false, String(e && e.message)); }
  if (variantsAddHtml) {
    check('(3) variants hand-off: the plain-English "set a price/stock for each combination" banner shows when from=add',
      variantsAddHtml.includes('Size × Color combinations are listed below')
      && variantsAddHtml.includes('Now set a price and stock for each combination'));
    check('(3) variants hand-off: all 4 Size × Color combinations are listed with stock/price fields',
      ['Size: S, Color: Red', 'Size: S, Color: Blue', 'Size: M, Color: Red', 'Size: M, Color: Blue']
        .every((label) => variantsAddHtml.includes(label))
      && (variantsAddHtml.match(/name="stock"/g) || []).length === 4
      && (variantsAddHtml.match(/name="price"/g) || []).length === 4);
    check('(3) variants hand-off: the sizes + colors that built the combinations show ticked',
      (variantsAddHtml.match(/checked/g) || []).length === 4);
  }
  if (variantsPlainHtml) {
    check('(3) variants page without from=add shows NO hand-off banner',
      !variantsPlainHtml.includes('Size × Color combinations are listed below'));
  }

  // (4) Edit keeps working — including mixed Size + Color/Weight products.
  let editMixedHtml = '';
  let editColorOnlyHtml = '';
  try {
    editMixedHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 7, name: 'Tee', free_shipping: 0 },
      options: [
        { option_label: 'Size', value_name: 'S', id: 1 },
        { option_label: 'Color', value_name: 'Red', id: 2 },
        { option_label: 'Weight', value_name: '1kg', id: 3 },
      ],
    }));
  } catch (e) { check('render: Edit Product (Size + Color + Weight) renders', false, String(e && e.message)); }
  try {
    editColorOnlyHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 8, name: 'Cap', free_shipping: 0 },
      options: [{ option_label: 'Color', value_name: 'Blue', id: 5 }],
    }));
  } catch (e) { check('render: Edit Product (Color-only) renders', false, String(e && e.message)); }
  if (editMixedHtml) {
    check('(4) edit mixed: the size editor is shown (not hidden by the old either/or display)',
      editMixedHtml.includes('id="edit_size_type"')
      && editMixedHtml.includes('Product Size Variants'));
    const managerBlock = editMixedHtml.slice(
      editMixedHtml.indexOf('Product Options — Color / Weight'),
      editMixedHtml.indexOf('/options/add')
    );
    check('(4) edit mixed: the Color/Weight manager lists Red + 1kg but NOT the size S (sizes stay in the size editor)',
      managerBlock.includes('>Red<') && managerBlock.includes('>1kg<') && !managerBlock.includes('>S<'));
    check('(4) edit mixed: the options/add form lets the admin pick Color or Weight for the new value',
      /<select name="option_label"[\s\S]{0,200}?<option value="Color"/.test(editMixedHtml)
      && /<option value="Weight"/.test(editMixedHtml));
  }
  if (editColorOnlyHtml) {
    check('(4) edit color-only: the size editor is STILL shown (sizes can be added later) and the manager lists Blue',
      editColorOnlyHtml.includes('id="edit_size_type"')
      && editColorOnlyHtml.includes('>Blue<'));
  }

  // (5) Storefront: once variants exist, the simple option pills
  //     hide (the variant dropdowns are the selectors) and the
  //     hidden option_id is cleared — otherwise a Size+Color
  //     product would offer the same choice twice, with sizes and
  //     colors mixed under one label.
  check('(5) storefront: option pills render ONLY when there are no variants',
    /<% if \(options && options\.length > 0 && !\(variants && variants\.length > 0\)\) \{ %>\s*<div class="option-selectors"/.test(productEjs));
  check('(5) storefront: option_id hidden input is empty when variants exist (no stray "Size: S" on a variant order)',
    /value="<%= \(options && options\.length > 0 && !\(variants && variants\.length > 0\)\) \? options\[0\]\.id : '' %>"/.test(productEjs));
  check('(5) storefront: the first-option-selected script is guarded the same way (no null-element error)',
    /<% if \(options && options\.length > 0 && !\(variants && variants\.length > 0\)\) \{ %>\s*\/\/ Page load hote-i prothom option-ta selected dekhano/.test(productEjs));

  // ---------- 7. Unified chip add/remove + 'null' guard ----------
  // (fix/options-chip-add-remove) — the checks the batch was built
  // for. Helpers: tick/untick a preset the way a real click does
  // (toggle, then the change event), click a chip's ×, and the
  // values a submit would actually send (checked presets +
  // checked chips, deduped).
  function checkedCount(el) {
    return descendants(el).filter((e) => e.tagName === 'INPUT' && e.checked).length;
  }
  function presetBoxIn(containerEl, value) {
    return descendants(containerEl).find((e) => e.tagName === 'INPUT' && e.value === value) || null;
  }
  function clickPreset(containerEl, value) {
    const box = presetBoxIn(containerEl, value);
    if (!box) return false;
    box.checked = true;
    box.fire('change', {});
    return true;
  }
  function uncheckPreset(containerEl, value) {
    const box = presetBoxIn(containerEl, value);
    if (!box) return false;
    box.checked = false;
    box.fire('change', {});
    return true;
  }
  function chipLabelByValue(addedEl, name, value) {
    return descendants(addedEl).filter((e) => e.tagName === 'LABEL')
      .find((label) => {
        const box = descendants(label).find((e) => e.tagName === 'INPUT' && e.name === name);
        return box && box.value === value;
      }) || null;
  }
  function clickChipX(addedEl, name, value) {
    const label = chipLabelByValue(addedEl, name, value);
    const x = label && descendants(label).find((e) => e.tagName === 'BUTTON' && e.textContent === '×');
    if (!x) return false;
    x.fire('click', {});
    return true;
  }
  function submittedValues(presetEl, addedEl, name) {
    const out = [];
    descendants(presetEl).forEach((e) => {
      if (e.tagName === 'INPUT' && e.name === name && e.checked && !out.includes(e.value)) out.push(e.value);
    });
    descendants(addedEl).forEach((e) => {
      if (e.tagName === 'INPUT' && e.name === name && e.checked && !out.includes(e.value)) out.push(e.value);
    });
    return out;
  }

  // (a) Add renders NOTHING selected.
  if (addHtml) {
    const all = runAddAll(addHtml);
    if (all.presetsCode && all.customCode && all.optionsCode) {
      check('(a) ADD renders NOTHING selected: Size Type unselected, zero checked boxes anywhere, zero chips, empty custom boxes',
        all.els.size_type.value === ''
        && checkedCount(all.els.size_options) === 0
        && checkedCount(all.els.color_options) === 0
        && checkedCount(all.els.weight_options) === 0
        && chips(all.els.add_added_sizes).length === 0
        && chips(all.els.add_added_colors).length === 0
        && chips(all.els.add_added_weights).length === 0
        && customInputs(all.els.add_custom_size_fields).length === 1 && customInputs(all.els.add_custom_size_fields)[0].value === ''
        && customInputsNamed(all.els.add_custom_color_fields, 'custom_colors').length === 1 && customInputsNamed(all.els.add_custom_color_fields, 'custom_colors')[0].value === ''
        && customInputsNamed(all.els.add_custom_weight_fields, 'custom_weights').length === 1 && customInputsNamed(all.els.add_custom_weight_fields, 'custom_weights')[0].value === '');
      // (b) ticking a preset adds its chip and keeps the preset selected.
      all.els.size_type.value = 'clothing';
      all.els.size_type.fire('change', {});
      const tickedSize = clickPreset(all.els.size_options, 'M');
      const tickedColor = clickPreset(all.els.color_options, 'Red');
      const tickedWeight = clickPreset(all.els.weight_options, '1kg');
      check('(b) ticking a preset adds it as a selected chip and the preset stays selected (sizes, colors, weights)',
        tickedSize && tickedColor && tickedWeight
        && chipValues(all.els.add_added_sizes).includes('M')
        && chipValuesNamed(all.els.add_added_colors, 'color_values').includes('Red')
        && chipValuesNamed(all.els.add_added_weights, 'weight_values').includes('1kg')
        && presetBoxIn(all.els.size_options, 'M').checked
        && presetBoxIn(all.els.color_options, 'Red').checked
        && presetBoxIn(all.els.weight_options, '1kg').checked
        && chipsNamed(all.els.add_added_sizes, 'size_values').every((b) => b.checked));
      // (c) × on a chip removes it AND unticks its preset; and
      // unticking a preset removes its chip too.
      const removedM = clickChipX(all.els.add_added_sizes, 'size_values', 'M');
      check('(c) clicking a chip\'s × removes the chip AND unticks its preset (size M)',
        removedM && !chipValues(all.els.add_added_sizes).includes('M')
        && presetBoxIn(all.els.size_options, 'M') && !presetBoxIn(all.els.size_options, 'M').checked);
      const untickedRed = uncheckPreset(all.els.color_options, 'Red');
      check('(c) unticking a preset removes its chip too (color Red)',
        untickedRed && !chipValuesNamed(all.els.add_added_colors, 'color_values').includes('Red'));
      // (d) typed 'null' / 'undefined' (any case) add NOTHING.
      const sizeBox = customInputs(all.els.add_custom_size_fields)[0];
      const colorBox = customInputsNamed(all.els.add_custom_color_fields, 'custom_colors')[0];
      const weightBox = customInputsNamed(all.els.add_custom_weight_fields, 'custom_weights')[0];
      const chipsBefore = chips(all.els.add_added_sizes).length + chips(all.els.add_added_colors).length + chips(all.els.add_added_weights).length;
      ['null', 'NULL', 'Null', 'undefined', 'UNDEFINED', '  ', ''].forEach((bad) => typeIntoAdd(sizeBox, bad));
      ['null', 'undefined'].forEach((bad) => typeIntoAdd(colorBox, bad));
      ['null', 'undefined'].forEach((bad) => typeIntoAdd(weightBox, bad));
      typeIntoAdd(weightBox, '1kg'); // duplicate of the ticked 1kg chip
      check('(d) typing null / NULL / undefined (any case), blank, or a duplicate adds NOTHING — sizes, colors or weights',
        chips(all.els.add_added_sizes).length + chips(all.els.add_added_colors).length + chips(all.els.add_added_weights).length === chipsBefore);
    }
  }

  // (e) Edit renders saved values as chips; a stored 'null' row
  // is filtered out and never shown.
  let editNullHtml = '';
  try {
    editNullHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 7, name: 'A.T.Z Two-Piece Tops', free_shipping: 0 },
      options: [
        { option_label: 'Size', value_name: 'S' },
        { option_label: 'Size', value_name: 'M' },
        { option_label: 'Size', value_name: 'null' },
        { option_label: 'Size', value_name: 'nch' },
      ],
    }));
  } catch (e) { check('render: Edit Product (S/M + stored null + nch) renders (EJS)', false, String(e && e.message)); }
  if (editNullHtml) {
    const { els, code } = runEdit(editNullHtml);
    check('(e) edit script found in the null-row render', !!code);
    if (code) {
      check('(e) Edit renders saved values as chips — S, M and the typo "nch" — in stored order',
        chipValues(els.edit_added_sizes).join(',') === 'S,M,nch'
        && chipChecked(els.edit_added_sizes).every((c) => c === true));
      check('(e) a stored literal "null" row is filtered out: no chip, no custom box, no preset shows "null"',
        !chipValues(els.edit_added_sizes).includes('null')
        && !customInputs(els.edit_custom_size_fields).some((i) => i.value === 'null')
        && !presetValues(els.edit_size_options).includes('null'));
      check('(e) the saved presets still show ticked (S/M) and exactly one EMPTY custom box exists',
        ['S', 'M'].every((v) => { const b = presetBoxIn(els.edit_size_options, v); return b && b.checked; })
        && customInputs(els.edit_custom_size_fields).length === 1
        && customInputs(els.edit_custom_size_fields)[0].value === '');
      // The typo row is removable in one click, like any chip.
      const removedNch = clickChipX(els.edit_added_sizes, 'size_values', 'nch');
      check('(e) the "nch" typo chip has a working × (donal removes it in one click, then Update Product deletes the row)',
        removedNch && chipValues(els.edit_added_sizes).join(',') === 'S,M');
    }
  }

  // (f) removing a saved chip removes it from the submitted values.
  if (editWithSizesHtml) {
    const { els, code } = runEdit(editWithSizesHtml);
    if (code) {
      const before = submittedValues(els.edit_size_options, els.edit_added_sizes, 'size_values');
      check('(f) before removal, the submitted values are the saved S/M/L/XL',
        before.join(',') === 'S,M,L,XL');
      const removed = clickChipX(els.edit_added_sizes, 'size_values', 'M');
      const after = submittedValues(els.edit_size_options, els.edit_added_sizes, 'size_values');
      check('(f) removing the saved "M" chip removes M from the submitted values (S/L/XL stay) — Update Product then deletes the M row',
        removed && after.join(',') === 'S,L,XL'
        && !presetBoxIn(els.edit_size_options, 'M').checked);
    }
  }

  // (g) Size Type switch never wipes chips; the Selected row is
  // visible even with NO Size Type chosen.
  if (editWithSizesHtml) {
    const { els, code } = runEdit(editWithSizesHtml);
    if (code) {
      els.edit_size_type.value = '';
      els.edit_size_type.fire('change', {});
      check('(g) with NO Size Type chosen, the Selected chips row still shows the saved S/M/L/XL (the dropdown only chooses which presets to offer)',
        chipValues(els.edit_added_sizes).join(',') === 'S,M,L,XL'
        && els.edit_added_sizes_wrap.style.display !== 'none'
        && !presetValues(els.edit_size_options).includes('S'));
      els.edit_size_type.value = 'kids';
      els.edit_size_type.fire('change', {});
      check('(g) switching Size Type to Kids rebuilds the presets but the chips SURVIVE',
        chipValues(els.edit_added_sizes).join(',') === 'S,M,L,XL'
        && presetValues(els.edit_size_options).join(',').indexOf('1-2 Years') >= 0);
    }
  }

  // (h) Colors + Weights: the same add/remove behaviour.
  if (addHtml) {
    const { els, code } = runAddOptions(addHtml);
    if (code) {
      const ticked = clickPreset(els.color_options, 'Blue');
      const weightTicked = clickPreset(els.weight_options, '500g');
      check('(h) ticking a color preset (Blue) and a weight preset (500g) adds their chips',
        ticked && weightTicked
        && chipValuesNamed(els.add_added_colors, 'color_values').includes('Blue')
        && chipValuesNamed(els.add_added_weights, 'weight_values').includes('500g'));
      const removedBlue = clickChipX(els.add_added_colors, 'color_values', 'Blue');
      check('(h) × on the Blue chip removes it AND unticks the Blue preset',
        removedBlue && !chipValuesNamed(els.add_added_colors, 'color_values').includes('Blue')
        && !presetBoxIn(els.color_options, 'Blue').checked);
      const weightBox = customInputsNamed(els.add_custom_weight_fields, 'custom_weights')[0];
      const beforeW = chips(els.add_added_weights).length;
      typeIntoAdd(weightBox, 'null');
      typeIntoAdd(weightBox, '500g'); // duplicate of the ticked chip
      check('(h) typed "null" or a duplicate adds no weight chip',
        chips(els.add_added_weights).length === beforeW);
      const untickedW = uncheckPreset(els.weight_options, '500g');
      check('(h) unticking the 500g preset removes its chip',
        untickedW && !chipValuesNamed(els.add_added_weights, 'weight_values').includes('500g'));
    }
  }

  // (i) Server: collectOptionValues REALLY drops null / 'null' /
  // 'undefined' (evaluated, not just a source regex).
  function extractFn(src, name) {
    const m = src.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}'));
    return m ? m[0] : null;
  }
  const nullishSrc = extractFn(adminJs, 'isNullishOptionValue');
  const collectSrc = extractFn(adminJs, 'collectOptionValues');
  check('(i) server source: isNullishOptionValue + collectOptionValues helpers exist', !!nullishSrc && !!collectSrc);
  if (nullishSrc && collectSrc) {
    const ctx = { result: null };
    vm.createContext(ctx);
    vm.runInContext(nullishSrc + '\n' + collectSrc + '\nresult = {\n'
      + 'mixed: collectOptionValues([null, "null", "NULL", "undefined", undefined, "  ", "", "S", "M", "M"], "null, Red, undefined,  "),\n'
      + 'singleNull: collectOptionValues("null", null),\n'
      + 'customNull: collectOptionValues(null, "null"),\n'
      + 'plain: collectOptionValues(["S", "M"], "5XL"),\n'
      + 'coerced: collectOptionValues([String(null), String(undefined)], ""),\n'
      + '};', ctx);
    check('(i) server: collectOptionValues drops null, "null", "NULL", "undefined", blanks — keeps S, M, Red (deduped); a String(null) value is dropped too',
      JSON.stringify(ctx.result.mixed) === JSON.stringify(['S', 'M', 'Red'])
      && JSON.stringify(ctx.result.singleNull) === JSON.stringify([])
      && JSON.stringify(ctx.result.customNull) === JSON.stringify([])
      && JSON.stringify(ctx.result.plain) === JSON.stringify(['S', 'M', '5XL'])
      && JSON.stringify(ctx.result.coerced) === JSON.stringify([]));
  }
  check('(i) server source: the options/add route refuses null-ish values too',
    /if \(valueName && !isNullishOptionValue\(valueName\)\) \{/.test(adminJs));

  // ---------- 10. Custom Size Types (feat/size-type-manager) ----------
  function blobJson(html) {
    const m = html.match(/<script id="size-type-data" type="application\/json">([\s\S]*?)<\/script>/);
    return m ? m[1] : null;
  }
  function managerButtons(listEl) {
    return descendants(listEl).filter((e) => e.tagName === 'BUTTON');
  }
  function listText(listEl) {
    return descendants(listEl).filter((e) => e.tagName === 'SPAN').map((s) => s.textContent).join(' | ');
  }
  function makeFetchStub() {
    const calls = [];
    let next = { ok: true };
    const stub = (url, opts) => {
      let body = null;
      try { body = opts && opts.body ? JSON.parse(opts.body) : null; } catch (e) { body = null; }
      calls.push({ url, opts, body });
      const resp = typeof next === 'function' ? next(url, opts) : next;
      return Promise.resolve({ json: () => Promise.resolve(resp) });
    };
    stub.calls = calls;
    stub.setNext = (r) => { next = r; };
    return stub;
  }
  // Runs a page's size IIFE AND the shared manager script in one
  // stubbed DOM, with a stubbed fetch() and window.confirm().
  function runWithManager(html, prefix, fetchStub) {
    const isEdit = prefix === 'edit';
    const ids = isEdit
      ? ['edit_size_type', 'edit_size_options', 'edit_custom_size_fields', 'edit_add_custom_size_button',
        'edit_added_sizes_wrap', 'edit_added_sizes',
        'edit_size_type_toggle', 'edit_size_type_form', 'edit_size_type_name', 'edit_size_type_sizes',
        'edit_size_type_save', 'edit_size_type_cancel', 'edit_size_type_error', 'edit_size_type_list']
      : ['size_type', 'size_options', 'add_custom_size_fields', 'add_custom_size_button',
        'add_added_sizes_wrap', 'add_added_sizes',
        'add_size_type_toggle', 'add_size_type_form', 'add_size_type_name', 'add_size_type_sizes',
        'add_size_type_save', 'add_size_type_cancel', 'add_size_type_error', 'add_size_type_list'];
    const els = {};
    ids.forEach((id) => {
      els[id] = makeStubEl(id === 'size_type' || id === 'edit_size_type' ? 'select'
        : (id.indexOf('_button') >= 0 || id.indexOf('_toggle') >= 0 || id.indexOf('_save') >= 0 || id.indexOf('_cancel') >= 0 ? 'button' : 'div'));
      els[id].id = id;
    });
    const blobEl = makeStubEl('script');
    blobEl.id = 'size-type-data';
    blobEl.textContent = blobJson(html) || '';
    els['size-type-data'] = blobEl;
    const metaEl = makeStubEl('meta');
    metaEl.content = 'tok123';
    metaEl.setAttribute('content', 'tok123');
    const doc = makeDoc(els);
    doc.querySelector = (sel) => (String(sel).indexOf('csrf-token') >= 0 ? metaEl : null);
    const sizeCode = extractScript(html, isEdit ? 'edit_custom_size_fields' : "getElementById('size_type')");
    const managerCode = extractScript(html, 'size_type_toggle');
    const sandbox = { document: doc, console, fetch: fetchStub, window: { confirm: () => true } };
    if (sizeCode) vm.runInNewContext(sizeCode, sandbox);
    if (managerCode) vm.runInNewContext(managerCode, sandbox);
    return { els, sizeCode, managerCode, doc };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  // (j-a) Renders merge the custom type into the dropdown + blob.
  if (addHtml) {
    const blob = blobJson(addHtml);
    const parsed = blob ? JSON.parse(blob) : null;
    check('(j-a) add render: dropdown offers the 4 built-ins + the custom type (Jeans Waist, marked Custom)',
      /<option value="clothing">Clothing<\/option>/.test(addHtml)
      && /<option value="shoes">Shoes<\/option>/.test(addHtml)
      && /<option value="kids">Kids Clothing<\/option>/.test(addHtml)
      && /<option value="general">General<\/option>/.test(addHtml)
      && /<option value="custom:3">Jeans Waist \(Custom\)<\/option>/.test(addHtml));
    check('(j-a) add render: the #size-type-data blob carries the merged presets (built-ins + custom:3 = 28/30/32/34)',
      !!parsed && JSON.stringify(parsed.presets['custom:3']) === JSON.stringify(['28', '30', '32', '34'])
      && JSON.stringify(parsed.presets.clothing) === JSON.stringify(['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', 'Free Size']));
    check('(j-a) add render: "+ Add Size Type" form + manage list + built-ins-cannot-be-removed note are present',
      /id="add_size_type_toggle"[^>]*>\+ Add Size Type<\/button>/.test(addHtml)
      && /id="add_size_type_name"/.test(addHtml) && /id="add_size_type_sizes"/.test(addHtml)
      && /id="add_size_type_save"/.test(addHtml) && /id="add_size_type_error"/.test(addHtml)
      && /id="add_size_type_list"/.test(addHtml)
      && /Clothing, Shoes, Kids Clothing and General are built-in and cannot be removed/.test(addHtml)
      && /Removing a size type never removes sizes from your products/.test(addHtml));
  }
  if (editWithSizesHtml) {
    check('(j-a) edit render: dropdown offers the 4 built-ins + the custom type, manager UI present (edit_ ids)',
      /<option value="custom:3">Jeans Waist \(Custom\)<\/option>/.test(editWithSizesHtml)
      && /<option value="clothing">Clothing<\/option>/.test(editWithSizesHtml)
      && /id="edit_size_type_toggle"[^>]*>\+ Add Size Type<\/button>/.test(editWithSizesHtml)
      && /id="edit_size_type_name"/.test(editWithSizesHtml) && /id="edit_size_type_list"/.test(editWithSizesHtml));
  }
  check('(j-a) template: NO hardcoded Size Type <option>s remain — both dropdowns are server-rendered from sizeTypeOptions',
    !/<option value="clothing">Clothing<\/option>\s*<option value="shoes">/.test(adminFormEjs)
    && (adminFormEjs.match(/__sizeTypeOptions\.forEach/g) || []).length === 2);
  check('(j-a) server source: BUILTIN_SIZE_TYPES + loadSizeTypes() merge built-ins + size_type_presets, GET add/edit pass sizeTypeOptions + sizeTypePresets',
    /const BUILTIN_SIZE_TYPES = \{/.test(adminJs)
    && /clothing: \{ label: 'Clothing'/.test(adminJs)
    && /async function loadSizeTypes\(\)/.test(adminJs)
    && /SELECT id, name, sizes FROM size_type_presets ORDER BY sort_order ASC, id ASC/.test(adminJs)
    && /'custom:' \+ row\.id/.test(adminJs)
    && (adminJs.match(/sizeTypeOptions: sizeTypes\.options, sizeTypePresets: sizeTypes\.presets/g) || []).length === 2);
  check('(j-a) server source: POST /products/size-types (add) + POST /products/size-types/:id/delete, both products.manage + JSON, CSRF via x-csrf-token header',
    /router\.post\('\/products\/size-types', requireAdmin, requirePermission\('products\.manage'\)/.test(adminJs)
    && /router\.post\('\/products\/size-types\/:id\/delete', requireAdmin, requirePermission\('products\.manage'\)/.test(adminJs)
    && /DELETE FROM size_type_presets WHERE id = \?/.test(adminJs)
    && !/DELETE FROM product_options/.test(adminJs.split("router.post('/products/size-types/:id/delete'")[1].split('router.post')[0])
    && /LOWER\(name\) = \?/.test(adminJs)
    && /A size type with this name already exists/.test(adminJs)
    && /at least one size/.test(adminJs));
  check('(j-a) server source: boot auto-creates size_type_presets (server.js) and sql/size_type_presets.sql documents it',
    /CREATE TABLE IF NOT EXISTS size_type_presets/.test(serverJs)
    && /UNIQUE KEY uq_size_type_name \(name\)/.test(serverJs)
    && /CREATE TABLE IF NOT EXISTS size_type_presets/.test(sizeTypeSql)
    && /Deleting a row NEVER touches product_options/.test(sizeTypeSql));

  // (j-b) Add page, stubbed DOM: the custom type is selectable and
  // its sizes render as presets; ticking one makes a chip.
  if (addHtml) {
    const fetchStub = makeFetchStub();
    const { els, sizeCode, managerCode } = runWithManager(addHtml, 'add', fetchStub);
    check('(j-b) add scripts found (size IIFE + shared manager script)', !!sizeCode && !!managerCode);
    if (sizeCode && managerCode) {
      els.size_type.value = 'custom:3';
      els.size_type.fire('change', {});
      check('(j-b) add: choosing the custom type renders its sizes as presets (28/30/32/34)',
        presetValues(els.size_options).join(',') === '28,30,32,34');
      const box30 = presetBoxes(els.size_options).find((b) => b.value === '30');
      if (box30) { box30.checked = true; box30.fire('change', {}); }
      check('(j-b) add: ticking a custom-type preset (30) makes a selected chip',
        chipValues(els.add_added_sizes).join(',') === '30');
      check('(j-b) add: manage list shows the custom type with a Remove button, and NO built-in row',
        managerButtons(els.add_size_type_list).length === 1
        && managerButtons(els.add_size_type_list)[0].textContent === 'Remove'
        && listText(els.add_size_type_list).indexOf('Jeans Waist (28, 30, 32, 34)') === 0
        && listText(els.add_size_type_list).indexOf('Clothing') === -1);
    }
  }

  // (j-c) Adding a custom type: saved via fetch, appears in the
  // dropdown immediately (no reload), its sizes render as presets.
  if (addHtml) {
    const fetchStub = makeFetchStub();
    fetchStub.setNext((url, opts) => {
      const b = JSON.parse(opts.body);
      return { ok: true, type: { key: 'custom:9', label: b.name, builtin: false, sizes: b.sizes } };
    });
    const { els } = runWithManager(addHtml, 'add', fetchStub);
    els.add_size_type_name.value = 'Waist Slim';
    els.add_size_type_sizes.value = '26, 28, 30';
    els.add_size_type_save.fire('click', {});
    await tick(); await tick();
    check('(j-c) add: saving a new type POSTs JSON to /admin/products/size-types with the CSRF header and the cleaned sizes',
      fetchStub.calls.length === 1
      && fetchStub.calls[0].url === '/admin/products/size-types'
      && JSON.stringify(fetchStub.calls[0].body) === JSON.stringify({ name: 'Waist Slim', sizes: ['26', '28', '30'] })
      && fetchStub.calls[0].opts.headers['x-csrf-token'] === 'tok123'
      && fetchStub.calls[0].opts.headers['Content-Type'] === 'application/json');
    check('(j-c) add: the new type appears immediately — blob updated, dropdown selected, its sizes render as presets, list shows it',
      JSON.stringify(JSON.parse(els['size-type-data'].textContent).presets['custom:9']) === JSON.stringify(['26', '28', '30'])
      && els.size_type.value === 'custom:9'
      && presetValues(els.size_options).join(',') === '26,28,30'
      && listText(els.add_size_type_list).indexOf('Waist Slim (26, 28, 30)') >= 0
      && els.add_size_type_error.style.display !== 'block');
  }

  // (j-d) Duplicate name / empty sizes are rejected client-side:
  // clear inline error, nothing sent to the server.
  if (addHtml) {
    const fetchStub = makeFetchStub();
    const { els } = runWithManager(addHtml, 'add', fetchStub);
    els.add_size_type_name.value = 'Jeans Waist';
    els.add_size_type_sizes.value = '36, 38';
    els.add_size_type_save.fire('click', {});
    check('(j-d) add: duplicate custom name (Jeans Waist) shows an inline error and sends NOTHING',
      fetchStub.calls.length === 0
      && els.add_size_type_error.style.display === 'block'
      && /already exists/.test(els.add_size_type_error.textContent));
    els.add_size_type_name.value = 'clothing';
    els.add_size_type_sizes.value = '36, 38';
    els.add_size_type_save.fire('click', {});
    check('(j-d) add: duplicate built-in name (clothing, case-insensitive) shows an inline error and sends NOTHING',
      fetchStub.calls.length === 0 && /already exists/.test(els.add_size_type_error.textContent));
    els.add_size_type_name.value = 'Waist Slim';
    els.add_size_type_sizes.value = '';
    els.add_size_type_save.fire('click', {});
    check('(j-d) add: empty sizes shows an inline error and sends NOTHING',
      fetchStub.calls.length === 0 && /at least one size/.test(els.add_size_type_error.textContent));
    els.add_size_type_sizes.value = 'null, undefined, , ';
    els.add_size_type_save.fire('click', {});
    check('(j-d) add: sizes that are ONLY null/undefined/empty show an inline error and send NOTHING',
      fetchStub.calls.length === 0 && /at least one size/.test(els.add_size_type_error.textContent));
    els.add_size_type_name.value = '';
    els.add_size_type_sizes.value = '26, 28';
    els.add_size_type_save.fire('click', {});
    check('(j-d) add: empty name shows an inline error and sends NOTHING',
      fetchStub.calls.length === 0 && /type a name/.test(els.add_size_type_error.textContent));
  }

  // (j-e) 'null' / 'undefined' / empty / duplicate size entries are
  // dropped before sending (same guard discipline as PR #97).
  if (addHtml) {
    const fetchStub = makeFetchStub();
    fetchStub.setNext((url, opts) => {
      const b = JSON.parse(opts.body);
      return { ok: true, type: { key: 'custom:10', label: b.name, builtin: false, sizes: b.sizes } };
    });
    const { els } = runWithManager(addHtml, 'add', fetchStub);
    els.add_size_type_name.value = 'Mixed Bag';
    els.add_size_type_sizes.value = 'null, 28, undefined, 30, , 28, NULL';
    els.add_size_type_save.fire('click', {});
    await tick(); await tick();
    check("(j-e) add: 'null'/'undefined'/empty/duplicate sizes are dropped — the server receives only ['28','30']",
      fetchStub.calls.length === 1
      && JSON.stringify(fetchStub.calls[0].body.sizes) === JSON.stringify(['28', '30']));
  }

  // (j-f) Removing a custom type: confirm, delete fetch, gone from
  // the dropdown + blob + list; the selected type clears.
  if (addHtml) {
    const fetchStub = makeFetchStub();
    fetchStub.setNext({ ok: true });
    const { els } = runWithManager(addHtml, 'add', fetchStub);
    els.size_type.value = 'custom:3';
    els.size_type.fire('change', {});
    check('(j-f) add: custom type selected before removal (sanity — presets 28/30/32/34 shown)',
      presetValues(els.size_options).join(',') === '28,30,32,34');
    managerButtons(els.add_size_type_list)[0].fire('click', {});
    await tick(); await tick();
    check('(j-f) add: removing POSTs to /admin/products/size-types/3/delete',
      fetchStub.calls.length === 1
      && fetchStub.calls[0].url === '/admin/products/size-types/3/delete');
    check('(j-f) add: after removal the type is gone from the blob, the dropdown clears, presets are empty, the list is empty',
      !JSON.parse(els['size-type-data'].textContent).presets['custom:3']
      && els.size_type.value === ''
      && presetBoxes(els.size_options).length === 0
      && managerButtons(els.add_size_type_list).length === 0);
  }

  // (j-g) Edit: bestType auto-selects the CUSTOM type when the
  // product's sizes match it; presets render ticked, chips exist.
  if (editJeansHtml) {
    const fetchStub = makeFetchStub();
    const { els, sizeCode, managerCode } = runWithManager(editJeansHtml, 'edit', fetchStub);
    check('(j-g) edit scripts found (size IIFE + shared manager script)', !!sizeCode && !!managerCode);
    if (sizeCode && managerCode) {
      check('(j-g) edit: bestType auto-selects the custom type (custom:3) for a 28/30 product',
        els.edit_size_type.value === 'custom:3');
      check('(j-g) edit: custom presets render ticked (28/30) and the saved sizes are chips',
        presetValues(els.edit_size_options).join(',') === '28,30,32,34'
        && presetBoxes(els.edit_size_options).filter((b) => b.checked).map((b) => b.value).join(',') === '28,30'
        && chipValues(els.edit_added_sizes).join(',') === '28,30');
    }
  }

  // (j-h) Removing a type NEVER removes stored product sizes: the
  // 28/30 chips survive the removal on Edit.
  if (editJeansHtml) {
    const fetchStub = makeFetchStub();
    fetchStub.setNext({ ok: true });
    const { els } = runWithManager(editJeansHtml, 'edit', fetchStub);
    check('(j-h) edit: chips exist before removal (28/30)', chipValues(els.edit_added_sizes).join(',') === '28,30');
    managerButtons(els.edit_size_type_list)[0].fire('click', {});
    await tick(); await tick();
    check('(j-h) edit: after removing the custom type, the stored sizes are STILL chips (28/30) — only the preset row is gone',
      chipValues(els.edit_added_sizes).join(',') === '28,30'
      && chipChecked(els.edit_added_sizes).every((c) => c === true)
      && fetchStub.calls.length === 1
      && fetchStub.calls[0].url === '/admin/products/size-types/3/delete'
      && !JSON.parse(els['size-type-data'].textContent).presets['custom:3']);
  }

  // (j-i) Built-ins are undeletable: no Remove button for them, and
  // the delete endpoint can only delete a size_type_presets row.
  if (addHtml) {
    const fetchStub = makeFetchStub();
    const { els } = runWithManager(addHtml, 'add', fetchStub);
    check('(j-i) add: the manage list has exactly ONE row (the custom type) — no built-in can be removed from this UI',
      managerButtons(els.add_size_type_list).length === 1
      && listText(els.add_size_type_list).indexOf('Clothing') === -1
      && listText(els.add_size_type_list).indexOf('Shoes') === -1
      && listText(els.add_size_type_list).indexOf('General') === -1);
  }
  check('(j-i) server source: the delete endpoint parses a NUMERIC id and deletes only from size_type_presets — a built-in has no row, so no route can delete one',
    /const id = parseInt\(req\.params\.id, 10\) \|\| 0;/.test(adminJs)
    && /if \(!id\) return res\.status\(400\)/.test(adminJs)
    && (adminJs.match(/DELETE FROM size_type_presets/g) || []).length === 1
    && !/DELETE FROM size_type_presets WHERE name/.test(adminJs));

  // (j-k) Server: parseSizeTypeSizes REALLY drops null-ish entries
  // (evaluated, not just a source regex) — reuses the PR #97 guard.
  const parseSrc = extractFn(adminJs, 'parseSizeTypeSizes');
  const nullishSrc2 = extractFn(adminJs, 'isNullishOptionValue');
  const collectSrc2 = extractFn(adminJs, 'collectOptionValues');
  check('(j-k) server source: parseSizeTypeSizes helper exists and reuses collectOptionValues (the PR #97 null guard)',
    !!parseSrc && !!nullishSrc2 && !!collectSrc2 && /collectOptionValues\(\[\], joined\)/.test(parseSrc));
  if (parseSrc && nullishSrc2 && collectSrc2) {
    const ctx = { result: null };
    vm.createContext(ctx);
    vm.runInContext(nullishSrc2 + '\n' + collectSrc2 + '\n' + parseSrc + '\nresult = {\n'
      + 'mixed: parseSizeTypeSizes("null, 28, undefined, , 30, 28, NULL"),\n'
      + 'array: parseSizeTypeSizes(["null", "32", undefined, ""]), \n'
      + 'empty: parseSizeTypeSizes(""),\n'
      + 'nullInput: parseSizeTypeSizes(null),\n'
      + '};', ctx);
    check("(j-k) server: parseSizeTypeSizes drops null/'null'/'undefined'/blanks and dedupes — 'null, 28, undefined, , 30, 28, NULL' becomes ['28','30']",
      JSON.stringify(ctx.result.mixed) === JSON.stringify(['28', '30'])
      && JSON.stringify(ctx.result.array) === JSON.stringify(['32'])
      && JSON.stringify(ctx.result.empty) === JSON.stringify([])
      && JSON.stringify(ctx.result.nullInput) === JSON.stringify([]));
  }

  // ---------- 11. Option-group collapse (fix/options-collapse-colors-weights) ----------
  // donal's screenshot + words: "egulo automatic rekho na. ami je
  // size type select korbo seta dekhabe. default vabe only size
  // type dekhabe and select korte parbe." — the Colors and Weights
  // preset grids showed automatically and cluttered the form. Now:
  // by default ONLY the Size Type (+ its sizes) shows; Colors and
  // Weights each start COLLAPSED behind a header toggle that names
  // the selection ("0 selected" / "2 selected: Red, Blue"), and
  // expand on click. No localStorage memory — collapsed every
  // load, exactly as he asked. Collapsing only hides the body
  // (display:none): the chip checkboxes stay in the DOM and in
  // the form, so a collapsed group's selections still submit. On
  // Edit, the Color/Weight manager is ONE combined section (saved
  // list + add form — there is no preset grid on Edit), so it gets
  // ONE toggle whose summary is server-rendered from the saved
  // options. (g) below is the PR #97 + PR #98 proof inside the
  // new collapsed context; sections 7 + 10 above are the full
  // regression net for those batches on the same renders.
  // (a) Add renders Colors/Weights collapsed, sizes visible.
  if (addHtml) {
    check('(k-a) add render: Colors + Weights bodies start collapsed (display:none), with a header toggle each (aria-expanded=false, chevron ▸)',
      /<div id="add_colors_body" class="option-group-body" style="display:none;">/.test(addHtml)
      && /<div id="add_weights_body" class="option-group-body" style="display:none;">/.test(addHtml)
      && /id="add_colors_toggle"[^>]*aria-expanded="false"[^>]*aria-controls="add_colors_body"/.test(addHtml)
      && /id="add_weights_toggle"[^>]*aria-expanded="false"[^>]*aria-controls="add_weights_body"/.test(addHtml)
      && /id="add_colors_chevron">▸</.test(addHtml)
      && /id="add_weights_chevron">▸</.test(addHtml));
    check('(k-a) add render: the Size Type dropdown + Available Sizes stay visible (NOT inside a collapsed group — sizes are the default)',
      /<select id="size_type">/.test(addHtml)
      && /<div id="size_options" style="display:flex;/.test(addHtml)
      && !/data-option-group="sizes"/.test(addHtml)
      && addHtml.indexOf('id="size_type"') < addHtml.indexOf('id="add_colors_body"'));
    check('(k-a) add render: both collapsed headers start at "0 selected"',
      /id="add_colors_summary">0 selected</.test(addHtml)
      && /id="add_weights_summary">0 selected</.test(addHtml));
    const toggleCode = extractScript(addHtml, 'Option-group collapse toggle');
    check('(k-a) toggle script found in rendered Add HTML', !!toggleCode);
    check('(k-a) the toggle script keeps NO memory: no localStorage read/write anywhere in it (collapsed every load, as donal asked)',
      !!toggleCode && !/localStorage\.(getItem|setItem|removeItem)/.test(toggleCode));
    check('(k-a) the toggle script only hides the body (display none/empty) — it never removes or unchecks anything',
      !!toggleCode && /body\.style\.display = open \? '' : 'none';/.test(toggleCode)
      && !/\.remove\(\)/.test(toggleCode) && !/checked = false/.test(toggleCode));
  }

  // Runs the Add color/weight editor IIFE + the toggle script in
  // ONE stub doc, with the new toggle/body/summary/chevron
  // elements present and the bodies starting display:none (as the
  // render sets them). The editor's syncSummary() updates the
  // header spans, so the summary behaviour is exercised for real.
  function runAddCollapse(html) {
    const els = {};
    ['color_options', 'add_custom_color_fields', 'add_custom_color_button',
      'add_added_colors_wrap', 'add_added_colors',
      'weight_options', 'add_custom_weight_fields', 'add_custom_weight_button',
      'add_added_weights_wrap', 'add_added_weights',
      'add_colors_toggle', 'add_colors_summary', 'add_colors_chevron', 'add_colors_body',
      'add_weights_toggle', 'add_weights_summary', 'add_weights_chevron', 'add_weights_body'].forEach((id) => {
      els[id] = makeStubEl(id.indexOf('_button') >= 0 || id.indexOf('_toggle') >= 0 ? 'button'
        : (id.indexOf('_summary') >= 0 || id.indexOf('_chevron') >= 0 ? 'span' : 'div'));
      els[id].id = id;
    });
    els.add_colors_body.style.display = 'none';
    els.add_weights_body.style.display = 'none';
    els.add_colors_summary.textContent = '0 selected';
    els.add_weights_summary.textContent = '0 selected';
    els.add_colors_chevron.textContent = '▸';
    els.add_weights_chevron.textContent = '▸';
    els.add_colors_toggle.setAttribute('aria-expanded', 'false');
    els.add_weights_toggle.setAttribute('aria-expanded', 'false');
    const doc = makeDoc(els);
    const optionsCode = extractScript(html, 'add_custom_color_fields');
    const toggleCode = extractScript(html, 'Option-group collapse toggle');
    if (optionsCode) runScript(optionsCode, doc);
    if (toggleCode) runScript(toggleCode, doc);
    return { els, optionsCode, toggleCode };
  }
  if (addHtml) {
    const { els, optionsCode, toggleCode } = runAddCollapse(addHtml);
    check('(k-b/c) collapse scripts found (options editor + toggle)', !!optionsCode && !!toggleCode);
    if (optionsCode && toggleCode) {
      check('(k-b/c) on load the preset grids are hidden (bodies display:none) while the editor still rendered the presets into them',
        els.add_colors_body.style.display === 'none'
        && els.add_weights_body.style.display === 'none'
        && valuesNamed(els.color_options, 'color_values').length === 12
        && valuesNamed(els.weight_options, 'weight_values').length === 7);
      // (b) Colors toggle opens + closes.
      els.add_colors_toggle.fire('click', {});
      check('(k-b) clicking the Colors toggle reveals the grid + custom + selected rows (body shown, chevron ▾, aria-expanded true)',
        els.add_colors_body.style.display === ''
        && els.add_colors_chevron.textContent === '▾'
        && els.add_colors_toggle.getAttribute('aria-expanded') === 'true'
        && els.add_weights_body.style.display === 'none');
      els.add_colors_toggle.fire('click', {});
      check('(k-b) clicking the Colors toggle again hides them (body display:none, chevron ▸, aria-expanded false)',
        els.add_colors_body.style.display === 'none'
        && els.add_colors_chevron.textContent === '▸'
        && els.add_colors_toggle.getAttribute('aria-expanded') === 'false');
      // (c) Weights toggle, same.
      els.add_weights_toggle.fire('click', {});
      check('(k-c) clicking the Weights toggle reveals it (chevron ▾, aria-expanded true) while Colors stays collapsed',
        els.add_weights_body.style.display === ''
        && els.add_weights_chevron.textContent === '▾'
        && els.add_weights_toggle.getAttribute('aria-expanded') === 'true'
        && els.add_colors_body.style.display === 'none');
      els.add_weights_toggle.fire('click', {});
      check('(k-c) clicking the Weights toggle again hides it',
        els.add_weights_body.style.display === 'none'
        && els.add_weights_chevron.textContent === '▸'
        && els.add_weights_toggle.getAttribute('aria-expanded') === 'false');
      // (e) selections survive collapse — tick while open, then collapse.
      els.add_colors_toggle.fire('click', {});
      els.add_weights_toggle.fire('click', {});
      clickPreset(els.color_options, 'Red');
      clickPreset(els.weight_options, '1kg');
      check('(k-e) ticking presets while open creates the chips AND names them in the collapsed-header summaries',
        chipValuesNamed(els.add_added_colors, 'color_values').join(',') === 'Red'
        && chipValuesNamed(els.add_added_weights, 'weight_values').join(',') === '1kg'
        && els.add_colors_summary.textContent === '1 selected: Red'
        && els.add_weights_summary.textContent === '1 selected: 1kg');
      els.add_colors_toggle.fire('click', {});
      els.add_weights_toggle.fire('click', {});
      check('(k-e) collapsing does NOT remove the chip inputs: both chips are still present AND checked in the DOM while hidden (they still submit)',
        els.add_colors_body.style.display === 'none'
        && els.add_weights_body.style.display === 'none'
        && chipValuesNamed(els.add_added_colors, 'color_values').join(',') === 'Red'
        && chipsNamed(els.add_added_colors, 'color_values').every((b) => b.checked)
        && chipValuesNamed(els.add_added_weights, 'weight_values').join(',') === '1kg'
        && chipsNamed(els.add_added_weights, 'weight_values').every((b) => b.checked)
        && submittedValues(els.color_options, els.add_added_colors, 'color_values').join(',') === 'Red'
        && submittedValues(els.weight_options, els.add_added_weights, 'weight_values').join(',') === '1kg');
      check('(k-e) the header summaries still name the selections while collapsed (nothing is invisible)',
        els.add_colors_summary.textContent === '1 selected: Red'
        && els.add_weights_summary.textContent === '1 selected: 1kg');
      els.add_colors_toggle.fire('click', {});
      check('(k-e) expanding again shows the same chips (collapse/expand is lossless)',
        els.add_colors_body.style.display === ''
        && chipValuesNamed(els.add_added_colors, 'color_values').join(',') === 'Red');
      // (g) the editors still work in the new context: typed
      // 'null' adds nothing, a typed value still becomes a chip,
      // and removing chips returns the summary to 0.
      const colorBox = customInputsNamed(els.add_custom_color_fields, 'custom_colors')[0];
      typeIntoAdd(colorBox, 'null');
      check('(k-g) PR #97 null guard still holds inside the collapsed group: typing "null" adds no chip',
        chipValuesNamed(els.add_added_colors, 'color_values').join(',') === 'Red');
      typeIntoAdd(colorBox, 'Maroon');
      check('(k-g) typing "Maroon" + Add adds its chip and the summary becomes "2 selected: Red, Maroon"',
        chipValuesNamed(els.add_added_colors, 'color_values').join(',') === 'Red,Maroon'
        && els.add_colors_summary.textContent === '2 selected: Red, Maroon');
      clickChipX(els.add_added_colors, 'color_values', 'Red');
      clickChipX(els.add_added_colors, 'color_values', 'Maroon');
      check('(k-g) removing both chips returns the summary to "0 selected"',
        els.add_colors_summary.textContent === '0 selected'
        && chipsNamed(els.add_added_colors, 'color_values').length === 0);
    }
  }

  // (f) Size Type behaviour: selecting a type shows ONLY that
  // type's presets (renderSizes, unchanged by this batch).
  if (addHtml) {
    const { els, presetsCode } = runAdd(addHtml);
    if (presetsCode) {
      els.size_type.value = 'clothing';
      els.size_type.fire('change', {});
      check('(k-f) selecting Size Type Clothing shows ONLY its 9 presets (XS–Free Size)',
        presetValues(els.size_options).join(',') === 'XS,S,M,L,XL,XXL,3XL,4XL,Free Size');
      els.size_type.value = 'shoes';
      els.size_type.fire('change', {});
      check('(k-f) switching to Shoes shows ONLY shoe sizes (36–47) — no clothing preset leaks through',
        presetValues(els.size_options).join(',') === '36,37,38,39,40,41,42,43,44,45,46,47');
    }
    // The custom type lives in the #size-type-data blob, which
    // runAdd's stub doc does not carry — runWithManager does (the
    // same helper section 10 uses), so the custom-type leg runs
    // there instead of in the blob-less stub.
    const fetchStub = makeFetchStub();
    const withManager = runWithManager(addHtml, 'add', fetchStub);
    if (withManager.sizeCode && withManager.managerCode) {
      withManager.els.size_type.value = 'custom:3';
      withManager.els.size_type.fire('change', {});
      check('(k-f) selecting the custom Jeans Waist type shows ONLY its sizes (28/30/32/34) — PR #98 custom types still work',
        presetValues(withManager.els.size_options).join(',') === '28,30,32,34');
    }
  }

  // (d) Edit: saved values are named in the collapsed header;
  // expanding shows the manager (list + add form).
  let editSavedOptionsHtml = '';
  let editNoOptionsHtml = '';
  let editNullOptionHtml = '';
  try {
    editSavedOptionsHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 7, name: 'Tee', free_shipping: 0 },
      options: [
        { option_label: 'Size', value_name: 'S', id: 1 },
        { option_label: 'Color', value_name: 'Red', id: 2 },
        { option_label: 'Color', value_name: 'Blue', id: 6 },
        { option_label: 'Weight', value_name: '500g', id: 3 },
      ],
    }));
  } catch (e) { check('render: Edit Product (saved Red/Blue + 500g) renders (EJS)', false, String(e && e.message)); }
  try {
    editNoOptionsHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 9, name: 'Plain Tee', free_shipping: 0 }, options: [],
    }));
  } catch (e) { check('render: Edit Product (no options) renders (EJS)', false, String(e && e.message)); }
  try {
    editNullOptionHtml = await renderFile(adminFormPath, Object.assign({}, adminLocals, {
      product: { id: 9, name: 'Tee', free_shipping: 0 },
      options: [
        { option_label: 'Color', value_name: 'null', id: 2 },
        { option_label: 'Weight', value_name: '1kg', id: 3 },
      ],
    }));
  } catch (e) { check('render: Edit Product (stored null color + 1kg) renders (EJS)', false, String(e && e.message)); }
  if (editSavedOptionsHtml) {
    check('(k-d) edit render: the collapsed header names the saved values — "Colors: Red, Blue · Weights: 500g"',
      /id="edit_options_summary">Colors: Red, Blue · Weights: 500g</.test(editSavedOptionsHtml));
    check('(k-d) edit render: the Color/Weight manager starts collapsed (body display:none, toggle aria-expanded=false, chevron ▸)',
      /<div id="edit_options_body" class="option-group-body" style="display:none;">/.test(editSavedOptionsHtml)
      && /id="edit_options_toggle"[^>]*aria-expanded="false"[^>]*aria-controls="edit_options_body"/.test(editSavedOptionsHtml)
      && /id="edit_options_chevron">▸</.test(editSavedOptionsHtml));
    check('(k-d) edit render: the saved values are still in the collapsed body (list shows Red, Blue, 500g with Remove buttons)',
      editSavedOptionsHtml.includes('>Red<') && editSavedOptionsHtml.includes('>Blue<') && editSavedOptionsHtml.includes('>500g<')
      && (editSavedOptionsHtml.match(/Remove<\/button>/g) || []).length >= 3);
    // Toggle in a stubbed DOM: the manager content is server HTML,
    // so the stub only proves the toggle itself opens/closes the
    // body — the content assertions above cover what it reveals.
    const els = {};
    ['edit_options_toggle', 'edit_options_summary', 'edit_options_chevron', 'edit_options_body'].forEach((id) => {
      els[id] = makeStubEl(id.indexOf('_toggle') >= 0 ? 'button'
        : (id.indexOf('_summary') >= 0 || id.indexOf('_chevron') >= 0 ? 'span' : 'div'));
      els[id].id = id;
    });
    els.edit_options_body.style.display = 'none';
    els.edit_options_chevron.textContent = '▸';
    els.edit_options_toggle.setAttribute('aria-expanded', 'false');
    const toggleCode = extractScript(editSavedOptionsHtml, 'Option-group collapse toggle');
    check('(k-d) toggle script found in rendered Edit HTML', !!toggleCode);
    if (toggleCode) {
      runScript(toggleCode, makeDoc(els));
      els.edit_options_toggle.fire('click', {});
      check('(k-d) clicking the Edit toggle expands the manager (body shown, chevron ▾, aria-expanded true)',
        els.edit_options_body.style.display === ''
        && els.edit_options_chevron.textContent === '▾'
        && els.edit_options_toggle.getAttribute('aria-expanded') === 'true');
      els.edit_options_toggle.fire('click', {});
      check('(k-d) clicking again collapses it (body display:none, chevron ▸)',
        els.edit_options_body.style.display === 'none'
        && els.edit_options_chevron.textContent === '▸'
        && els.edit_options_toggle.getAttribute('aria-expanded') === 'false');
    }
  }
  if (editNoOptionsHtml) {
    check('(k-d) edit render (no saved options): the header says "0 selected" and the manager still starts collapsed',
      /id="edit_options_summary">0 selected</.test(editNoOptionsHtml)
      && /<div id="edit_options_body" class="option-group-body" style="display:none;">/.test(editNoOptionsHtml));
  }
  if (editNullOptionHtml) {
    check('(k-d) edit render: a stored literal "null" Color row is NOT named in the header summary (only "Weights: 1kg")',
      /id="edit_options_summary">Weights: 1kg</.test(editNullOptionHtml));
  }

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
})();
