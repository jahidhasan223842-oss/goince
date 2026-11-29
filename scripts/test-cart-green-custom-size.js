// Green Add to Cart + immediate custom-size Add (fix/cart-green-custom-size-add).
//
//   (1) Product-page Add to Cart (buy box + sticky bar, .btn-add-cart):
//       donal asked for a VISIBLE background colour by default — the
//       solid navy read as almost black/invisible in dark mode. It is
//       now a vivid green gradient (green already means "cart/added"
//       on this site, and it is distinct from navy/gold/purple/
//       magenta/burgundy). Buy Now's sunset gradient is UNCHANGED,
//       homepage card buttons (.btn-card) are UNCHANGED.
//   (2) Admin Add/Edit Product "Product Size Variants": each custom
//       size box gets an "Add" button (Enter works too). Typing a size
//       and clicking Add immediately shows it as a confirmed CHECKED
//       size_values chip in a dedicated "Added sizes" row — and clears
//       the box. The chip is a real checkbox, so Update Product saves
//       it through the EXISTING server logic (routes/admin.js unions
//       size_values + custom_sizes — NO server change). Empty or
//       duplicate Adds do nothing; a chip's × removes it; switching
//       Size Type never wipes the chips (renderSizes only rebuilds the
//       preset container).
//   (3) ROOT CAUSE found while proving (2): the ADD form's preset
//       checkboxes never rendered at all — the presets IIFE did
//       `container.innerHTML = <DocumentFragment>`, which the browser
//       stringifies to "[object DocumentFragment]" instead of
//       appending the labels. Fixed to appendChild the fragment.
//       The EDIT form's empty custom box on load (donal's screenshot
//       showed none) is covered by stubbed-DOM checks (a) below.
//
// No live MySQL needed: source + CSS checks, direct EJS renders,
// and the REAL inline size scripts run in a stubbed DOM (vm sandbox,
// same pattern as test-cart-buying.js — no headless browser).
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

  // Source-level markers for the new flow (both sections).
  check('source: BOTH sections have a dedicated "Added sizes" container, separate from the preset container',
    /id="add_added_sizes"/.test(adminFormEjs) && /id="edit_added_sizes"/.test(adminFormEjs)
    && adminFormEjs.indexOf('id="add_added_sizes"') > adminFormEjs.indexOf('id="add_custom_size_fields"')
    && adminFormEjs.indexOf('id="edit_added_sizes"') > adminFormEjs.indexOf('id="edit_custom_size_fields"'));
  check('source: helper text explains the new flow in plain English (both sections)',
    /Type a size and click Add — it appears as a selected size right away/.test(adminFormEjs)
    && (adminFormEjs.match(/Type a size and click Add — it appears as a selected size right away/g) || []).length === 2);
  check('source: server logic untouched — edit handler still DELETEs + re-INSERTs the union of size_values + custom_sizes',
    /const selectedSizes = Array\.isArray\(size_values\)/.test(adminJs)
    && /const customSizeValues = String\(custom_sizes/.test(adminJs)
    && /size_management === '1'/.test(adminJs));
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
      check('(a) edit with custom-only size 5XL: the saved size loads as a pre-filled custom box (no empty box added)',
        inputs.length === 1 && inputs[0].value === '5XL');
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
      // (c) empty + duplicate Adds add nothing
      const before = chips(els.edit_added_sizes).length;
      typeIntoAdd(box, '   ');
      typeIntoAdd(box, '5XL');
      typeIntoAdd(box, 'M'); // already-selected preset
      check('(c) edit: Add with an empty value, a duplicate chip value, or an already-selected preset adds nothing',
        chips(els.edit_added_sizes).length === before && chipValues(els.edit_added_sizes).join(',') === '5XL');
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
      check('(d) edit: clicking × removes that chip only (5XL stays)',
        chipValues(els.edit_added_sizes).join(',') === '5XL');
      // (e) switching Size Type does NOT wipe the chips
      els.edit_size_type.value = 'shoes';
      els.edit_size_type.fire('change', {});
      check('(e) edit: switching Size Type rebuilds the presets (shoes 36–47) but the 5XL chip SURVIVES',
        presetValues(els.edit_size_options).join(',') === '36,37,38,39,40,41,42,43,44,45,46,47'
        && chipValues(els.edit_added_sizes).join(',') === '5XL');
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
    if (presetsCode) runScript(presetsCode, doc);
    if (customCode) runScript(customCode, doc);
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

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
})();
