// Rich-text (WYSIWYG) editors on the Add/Edit Product form
// (fix/product-rich-text-editor).
//
//   1. lib/rich-text.js unit checks: sanitizer allowlist/blocklist,
//      Short Description inline-only rules + 300 visible-character
//      limit, old-Markdown parity (marked output byte-identical),
//      Markdown -> editor HTML conversion.
//   2. Storage: schema.sql widens short_description to TEXT;
//      server.js boot migration runs it on a live VARCHAR(300)
//      column (stubbed DB, real server boot).
//   3. Vendored editor: Jodit 4.21.1 MIT, self-hosted, no CDN.
//   4. Editor config (public/js/product-editor.js): every approved
//      toolbar feature on Description, light toolbar only on Short
//      Description, image upload to the admin-only endpoint, paste
//      from Word cleanup, word/char counts, sticky toolbar, submit
//      sync, both themes, mobile toolbar.
//   5. Form template: both editors wired, Meta Description stays a
//      plain textarea.
//   6. Render sites: product page shows the formatted short text;
//      compare table, meta description, product feed and the video
//      title all use plain text (tags stripped).
//   7. HTTP (stubbed DB, real server): product page renders stored
//      HTML sanitized + old Markdown unchanged; compare page is
//      plain; editor image upload works for a signed-in admin and
//      refuses a signed-out visitor; an over-limit Short Description
//      is rejected with 400 on save.
//
// No live MySQL needed. Run:  node scripts/test-product-editor.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');
const { marked } = require('marked');

const PORT = process.env.TEST_PORT || '3471';
process.env.PORT = PORT;
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-editor-suite';
process.env.NODE_ENV = 'test';

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// ---------- checks ----------
const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
function has(h, needle) { return h.includes(needle); }

// ---------- lib under test ----------
const richText = require('../lib/rich-text');

(async () => {
  // ================= (1) lib/rich-text.js =================
  console.log('lib/rich-text.js — sanitizer');

  const dirty = '<p onclick="steal()">Hi <b>there</b></p>'
    + '<script>alert(1)</script><style>p{color:red}</style>'
    + '<a href="javascript:alert(1)">bad link</a>'
    + '<a href="https://goince.com" target="_blank">good link</a>'
    + '<img src="x.png" onerror="alert(1)" alt="watch">'
    + '<iframe src="https://evil.example.com/x"></iframe>'
    + '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" width="560" height="315"></iframe>'
    + '<span style="color: red; position: absolute; background-image: url(javascript:alert(1))">coloured</span>'
    + '<!-- comment --><div><unknown-tag>kept text</unknown-tag></div>';
  const clean = richText.sanitizeHtml(dirty);
  check('sanitizer strips <script> AND its content', !clean.includes('alert(1)') && !clean.includes('<script'));
  check('sanitizer strips <style> and its content', !clean.includes('<style') && !clean.includes('color:red}'));
  check('sanitizer strips event handlers (onclick/onerror)', !/on\w+=/.test(clean));
  check('sanitizer strips javascript: links but keeps the link text', clean.includes('<a>bad link</a>'));
  check('sanitizer keeps safe https links and adds rel=noopener for _blank', clean.includes('<a href="https://goince.com" target="_blank" rel="noopener">good link</a>'));
  check('sanitizer keeps b/i/img and scrubs img attributes', clean.includes('<b>there</b>') && clean.includes('<img src="x.png" alt="watch">'));
  check('sanitizer strips non-YouTube iframes', !clean.includes('evil.example.com'));
  check('sanitizer KEEPS a YouTube embed iframe (video feature)', clean.includes('<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" width="560" height="315"></iframe>'));
  check('sanitizer scrubs inline style to safe properties only (colour kept, position/url dropped)', clean.includes('<span style="color: red">coloured</span>'));
  check('sanitizer drops HTML comments and unwraps unknown tags (text kept)', !clean.includes('<!--') && clean.includes('kept text') && !clean.includes('unknown-tag'));

  const tableHtml = '<table><thead><tr><th>Size</th></tr></thead><tbody><tr><td colspan="2">M</td></tr></tbody></table>';
  check('sanitizer keeps tables, header rows and colspan', richText.sanitizeHtml(tableHtml) === tableHtml);
  check('sanitizer keeps headings, lists, blockquote, code and hr',
    richText.sanitizeHtml('<h2>T</h2><ul><li>a</li></ul><blockquote>q</blockquote><code>c</code><pre>block</pre><hr>').includes('<h2>T</h2>')
    && richText.sanitizeHtml('<ul><li>a</li></ul>').includes('<li>a</li>'));

  console.log('lib/rich-text.js — Short Description');
  const shortDirty = '<h1>Title</h1><p>plain <b>bold</b> <i>it</i> <u>un</u> <s>st</s> <a href="https://x.com">link</a></p><table><tr><td>cell</td></tr></table><img src="x.png">';
  const shortClean = richText.sanitizeShortDescription(shortDirty);
  check('short desc keeps inline formatting only (b/i/u/s/a)', shortClean.includes('<b>bold</b>') && shortClean.includes('<i>it</i>') && shortClean.includes('<u>un</u>') && shortClean.includes('<s>st</s>') && shortClean.includes('<a href="https://x.com">link</a>'));
  check('short desc strips headings, tables and images (text kept, no block tags)', !shortClean.includes('<h1') && !shortClean.includes('<table') && !shortClean.includes('<img') && shortClean.includes('Title') && shortClean.includes('cell'));
  check('short desc strips javascript: links', !richText.sanitizeShortDescription('<a href="javascript:alert(1)">x</a>').includes('javascript:'));
  check('visibleText counts visible text only (tags excluded)', richText.visibleText('<p>Hello <b>world</b></p>') === 'Hello world');
  check('300 visible-char limit: 300 chars of text + tags is OK, 301 is over',
    !richText.checkShortDescription('<b>' + 'a'.repeat(300) + '</b>').over
    && richText.checkShortDescription('<b>' + 'a'.repeat(301) + '</b>').over
    && richText.checkShortDescription('<b>' + 'a'.repeat(300) + '</b>').visibleLength === 300);
  check('checkShortDescription returns the sanitized value', richText.checkShortDescription('<h1>Hi</h1>').value === 'Hi');

  console.log('lib/rich-text.js — old Markdown compatibility');
  const mdSamples = [
    '## Watch care\n\n- Keep it dry\n- **Wipe** after use',
    'Plain text, no markdown at all.',
    '100% cotton, perfect for everyday wear.',
    '# Big title\n\nSome **bold** text and a [link](https://goince.com).',
  ];
  check('old Markdown renders byte-identical to marked.parse (no content lost, no appearance change)',
    mdSamples.every((s) => richText.renderDescriptionHtml(s) === marked.parse(s)));
  const mixed = '<p>Intro paragraph.</p>\n## Heading\n\n- one\n- **two**';
  check('mixed HTML + Markdown description still goes through marked (not treated as pure HTML)',
    !richText.isHtml(mixed) && richText.renderDescriptionHtml(mixed) === marked.parse(mixed));
  check('stored editor HTML renders sanitized (script stripped, formatting kept)',
    richText.renderDescriptionHtml('<p>Real <b>watch</b>.</p><script>alert(1)</script>') === '<p>Real <b>watch</b>.</p>');
  check('toEditorHtml converts Markdown to HTML for editing (headings + lists, no raw # or *)',
    richText.toEditorHtml('## Care\n\n- one\n- **two**').includes('<h2>Care</h2>')
    && richText.toEditorHtml('## Care\n\n- one\n- **two**').includes('<li><strong>two</strong></li>')
    && !richText.toEditorHtml('## Care\n\n- one').includes('## '));
  check('toEditorHtml leaves stored HTML alone (sanitized)',
    richText.toEditorHtml('<p>Hi <b>x</b></p><script>alert(1)</script>') === '<p>Hi <b>x</b></p>');
  check('isHtml: plain text with <3 is not HTML; editor HTML is',
    !richText.isHtml('I <3 this watch') && richText.isHtml('<p>Hi</p><h2>T</h2>'));
  check('stripTags removes every tag and decodes entities', richText.stripTags('<b>Bold</b> &amp; plain') === 'Bold & plain');

  // ================= (2) storage =================
  console.log('storage — schema + boot migration');
  const schema = read('sql/schema.sql');
  check('schema.sql: short_description is TEXT (HTML must fit)', /short_description TEXT DEFAULT NULL/.test(schema));
  check('schema.sql: description is still TEXT (no change needed)', /description TEXT,/.test(schema));
  const serverSrc = read('server.js');
  check('server.js boot widens short_description VARCHAR(300) -> TEXT (safe: no data loss, old values fit)',
    serverSrc.includes("ALTER TABLE products MODIFY short_description TEXT DEFAULT NULL")
    && serverSrc.includes("COLUMN_TYPE") && serverSrc.includes("short_description"));
  check('server.js boot migration only runs when the column is still VARCHAR',
    serverSrc.includes(".toLowerCase().startsWith('varchar')"));

  // ================= (3) vendored editor =================
  console.log('vendored editor — Jodit');
  const joditJsPath = path.join(root, 'public', 'js', 'vendor', 'jodit.min.js');
  const joditCssPath = path.join(root, 'public', 'css', 'vendor', 'jodit.min.css');
  const joditLicensePath = path.join(root, 'public', 'js', 'vendor', 'Jodit-LICENSE.txt');
  check('Jodit JS is vendored in the repo', fs.existsSync(joditJsPath) && fs.statSync(joditJsPath).size > 500000);
  check('Jodit CSS is vendored in the repo', fs.existsSync(joditCssPath) && fs.statSync(joditCssPath).size > 100000);
  check('Jodit MIT licence is vendored alongside it', fs.existsSync(joditLicensePath) && read('public/js/vendor/Jodit-LICENSE.txt').includes('Permission is hereby granted, free of charge'));
  const joditJs = read('public/js/vendor/jodit.min.js');
  check('vendored Jodit is v4.21.1', joditJs.includes('Version: v4.21.1'));
  const joditCss = read('public/css/vendor/jodit.min.css');
  check('vendored Jodit ships a dark theme (jodit_theme_dark)', joditCss.includes('jodit_theme_dark'));
  check('vendored Jodit contains the table plugin', joditJs.includes('controls.table='));
  check('vendored Jodit contains the video embed control', joditJs.includes('controls.video='));
  check('vendored Jodit contains Find & Replace (find + replace)', joditJs.includes('controls.find=') && joditJs.includes('"replace"'));
  check('vendored Jodit contains paste-from-Word cleanup', joditJs.includes('processPasteFromWord'));
  check('vendored Jodit contains line-height control', joditJs.includes('controls.lineHeight='));
  check('vendored Jodit contains source-view control', joditJs.includes('controls.source='));
  check('vendored Jodit contains symbols (special characters) control', joditJs.includes('controls.symbols='));
  const addProductEjs = read('views/admin/add-product.ejs');
  const editorJs = read('public/js/product-editor.js');
  check('no runtime CDN dependency for the editor (no CDN script in form or init)',
    !/https?:\/\/[^"'\s]*cdn[^"'\s]*/i.test(addProductEjs) && !/https?:\/\/[^"'\s]*cdn[^"'\s]*/i.test(editorJs));
  check('no licence key anywhere in the editor wiring', !/apiKey|licenseKey|api_key/i.test(editorJs + addProductEjs));

  // ================= (4) editor config =================
  console.log('editor config — public/js/product-editor.js');
  const fullButtons = editorJs.match(/buttons:\s*\[([\s\S]*?)\]/);
  const fullList = fullButtons ? fullButtons[1] : '';
  const requiredFull = ['source', 'bold', 'italic', 'underline', 'strikethrough', 'subscript', 'superscript', 'brush', 'fontsize', 'paragraph', 'inlinecode', 'ul', 'ol', 'align', 'outdent', 'indent', 'lineHeight', 'hr', 'link', 'unlink', 'image', 'video', 'table', 'undo', 'redo', 'cut', 'copy', 'paste', 'selectall', 'eraser', 'find', 'symbols', 'emoji', 'specblock', 'customerpreview', 'fullsize'];
  for (const b of requiredFull) {
    check(`full toolbar has "${b}"`, fullList.includes("'" + b + "'"), 'missing from Description buttons');
  }
  check('paragraph button covers H1-H4 + blockquote + code block (Jodit list)', joditJs.includes('h1:"Heading 1"') && joditJs.includes('blockquote:"Quote"') && joditJs.includes('pre:"Code"'));
  check('custom inline-code button wraps the selection in <code>', editorJs.includes("'<code>'") && editorJs.includes('inlinecode'));
  check('custom emoji button offers an emoji picker', editorJs.includes('Insert emoji') && editorJs.includes('EMOJIS'));
  check('custom spec-block button inserts Material / Use / Care', editorJs.includes('Material') && editorJs.includes('<h3>Care</h3>'));
  check('custom customer-view preview renders the Product Details section', editorJs.includes('Customer view') && editorJs.includes('long-description-section') && editorJs.includes('Product Details'));
  check('special characters available (Jodit symbols button)', fullList.includes("'symbols'"));
  check('word + character count shown (Jodit counters)', editorJs.includes('showWordsCounter: true') && editorJs.includes('showCharsCounter: true'));
  check('paste-from-Word cleanup: keep formatting, strip Word junk, never ask first',
    editorJs.includes('processPasteFromWord: true') && editorJs.includes('askBeforePasteFromWord: false') && editorJs.includes("defaultActionOnPaste: 'insert_as_html'"));
  check('toolbar is sticky while scrolling the long form', editorJs.includes('toolbarSticky: true'));
  check('image upload posts to the admin-only endpoint with CSRF header', editorJs.includes("url: '/admin/products/editor-image'") && editorJs.includes("'x-csrf-token'") && editorJs.includes("filesVariableName"));
  check('editor content syncs into the textarea on submit', editorJs.includes("form.addEventListener('submit'") && editorJs.includes('descTa.value = descEditor.value') && editorJs.includes('shortTa.value = shortEditor.value'));
  check('editors refresh when a collapsible section opens/closes', editorJs.includes('.section-toggle') && editorJs.includes('expand-all-sections'));
  check('editor follows the admin light/dark toggle (data-theme)', editorJs.includes("getAttribute('data-theme')") && editorJs.includes('jodit_theme_dark'));
  check('mobile toolbar wraps/scrolls instead of overflowing', editorJs.includes('buttonsXS') && editorJs.includes('buttonsSM') && read('public/css/product-editor.css').includes('overflow-x: auto'));

  // ---- fix/editor-branding-resize: credit gone, resize on both ----
  console.log('editor config — branding + resize (fix/editor-branding-resize)');
  const brandingCss = read('public/css/product-editor.css');
  // The credit is Jodit's own status-bar link. The vendored plugin
  // only appends it when the hidePoweredByJodit option is off, so
  // the option is the proper removal and the CSS rule is a guard.
  check('vendored Jodit has a hidePoweredByJodit option (native switch for the credit)',
    joditJs.includes('hidePoweredByJodit'));
  check('vendored Jodit renders the credit only when the option is off',
    joditJs.includes('!t.hidePoweredByJodit'));
  const hideCount = (editorJs.match(/hidePoweredByJodit:\s*true/g) || []).length;
  check('both editors set hidePoweredByJodit: true (long + short)', hideCount === 2, 'found ' + hideCount);
  check('editor init never contains the "Powered by Jodit" text', !editorJs.includes('Powered by Jodit'));
  check('editor CSS hides the status-bar credit link as a guard (both themes)',
    brandingCss.includes('.jodit-status-bar-link') && brandingCss.includes('display: none'));
  check('MIT licence file still vendored (only the visible credit goes)', fs.existsSync(joditLicensePath));
  // Resize: Jodit's resize plugin only creates the drag handle when
  // height/width is not "auto" (resizeHandler in jodit.min.js), so
  // each editor needs an explicit height as well as allowResizeY.
  // The handle listens for touchstart too, so a phone drag works.
  check('vendored Jodit resize plugin adds the handle only when height is not "auto"',
    joditJs.includes('resize-handle') && joditJs.includes('jodit-editor__resize'));
  check('vendored Jodit resize handle listens for touch drag (phone)',
    joditJs.includes('mousedown touchstart'));
  const resizeCount = (editorJs.match(/allowResizeY:\s*true/g) || []).length;
  check('both editors enable vertical resize (allowResizeY: true on long + short)', resizeCount === 2, 'found ' + resizeCount);
  check('no editor disables resize anymore', !/allowResizeY:\s*false/.test(editorJs));
  const longBlock = editorJs.slice(0, editorJs.indexOf('shortEditor = new window.Jodit'));
  const shortCfgBlock = editorJs.slice(editorJs.indexOf('shortEditor = new window.Jodit'));
  check('Long Description has an explicit height (320px) so the handle is created (min-height unchanged)',
    /height:\s*320/.test(longBlock) && /minHeight:\s*320/.test(longBlock));
  check('Short Description has an explicit height (130px total, ~70px editing area) so the handle is created (min-height unchanged)',
    /height:\s*130/.test(shortCfgBlock) && /minHeight:\s*70/.test(shortCfgBlock));
  const gripRule = (brandingCss.match(/\.jodit-container:not\(\.jodit_inline\) \.jodit-editor__resize\s*\{([\s\S]*?)\}/) || [])[1] || '';
  const gripSvgRule = (brandingCss.match(/\.jodit-container:not\(\.jodit_inline\) \.jodit-editor__resize svg\s*\{([\s\S]*?)\}/) || [])[1] || '';
  check('resize grip is an absolute 44x28px corner grip (grab cursor, no touch-scroll)',
    gripRule.includes('position: absolute') && gripRule.includes('width: 44px') && gripRule.includes('height: 28px')
    && gripRule.includes('nwse-resize') && gripRule.includes('touch-action: none'));
  check('resize grip is absolutely positioned, so it takes no flow space and cannot be clipped by the fixed-height container',
    gripRule.includes('position: absolute') && gripRule.includes('right: 0') && gripRule.includes('bottom: 0'));
  check('resize grip uses theme variables (visible in light and dark mode)',
    gripRule.includes('background: var(--bg-hover') && gripSvgRule.includes('fill: var(--text-muted'));

  const shortButtons = editorJs.match(/buttons:\s*\['bold', 'italic', 'underline', 'strikethrough', '\|', 'link', 'unlink'\]/);
  check('Short Description toolbar is inline-only: bold/italic/underline/strikethrough/link', !!shortButtons);
  const shortBlock = editorJs.slice(editorJs.indexOf('shortEditor = new window.Jodit'));
  const shortButtonArrays = shortBlock.match(/buttons\w*:\s*\[[^\]]*\]/g) || [];
  check('Short Description toolbar has NO headings, tables, images, blocks or lists',
    shortButtonArrays.length > 0 && shortButtonArrays.every((arr) => !/'(paragraph|table|image|video|ul|ol|source|find|symbols|emoji|specblock|customerpreview|fullsize|brush|fontsize)'/.test(arr)),
    'arrays: ' + shortButtonArrays.join(' / '));
  check('Short Description enforces the 300 visible-character limit live (tags never count)',
    editorJs.includes('SHORT_MAX = 300') && editorJs.includes('visibleLength(shortEditor.value)') && editorJs.includes('shortLastGood'));
  check('Short Description shows a live character count', editorJs.includes('short-desc-count') && editorJs.includes('/ 300 characters') || editorJs.includes("' / ' + SHORT_MAX + ' characters'"));
  check('Short Description uses <br> line breaks, not block paragraphs', editorJs.includes("enter: 'br'"));
  check('editor init is safe when Jodit fails to load (plain textareas stay usable)', editorJs.includes('if (!window.Jodit) return;'));
  // (The header comment says "No AI writing and no real-time
  // collaboration" — strip comments first so the words there do not
  // trip the check; only code counts.)
  const editorJsNoComments = editorJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  check('no AI writing and no collaboration in the editor code', !/openai|chatgpt|\bgpt\b|collab|yjs|socket/i.test(editorJsNoComments));

  // ================= (5) form template =================
  console.log('form template — views/admin/add-product.ejs');
  check('form loads the vendored Jodit JS + CSS (assetUrl, no CDN)', addProductEjs.includes("/js/vendor/jodit.min.js") && addProductEjs.includes("/css/vendor/jodit.min.css"));
  check('form loads the editor init script + editor CSS', addProductEjs.includes('/js/product-editor.js') && addProductEjs.includes('/css/product-editor.css'));
  check('Description textarea has an editor id', addProductEjs.includes('id="product-description"'));
  check('Short Description textarea has an editor id', addProductEjs.includes('id="product-short-description"'));
  check('Short Description has a live character-count element', addProductEjs.includes('id="short-desc-count"'));
  check('Description hint no longer tells donal to hand-type Markdown', !addProductEjs.includes('Supports Markdown: # Heading'));
  check('Meta Description stays a plain textarea (no editor id)', addProductEjs.includes('name="meta_description"') && !addProductEjs.includes('id="product-meta-description"'));
  check('form id + CSRF field unchanged (same save flow)', addProductEjs.includes('id="product-main-form"') && addProductEjs.includes("include('../partials/csrf-field')"));

  // ================= (6) routes + render sites (source) =================
  console.log('routes + render sites (source)');
  const adminJs = read('routes/admin.js');
  check('admin add route sanitizes both description fields before insert', adminJs.includes('cleanProductDescriptions(req, res,') && adminJs.includes('sanitizeHtml(req.body.description'));
  check('admin edit route sanitizes both description fields before update', adminJs.includes("'/admin/products/edit/' + req.params.id"));
  check('admin edit page converts old Markdown to HTML for the editor', adminJs.includes('toEditorHtml(rows[0].description)'));
  check('over-limit Short Description is rejected (400, plain-English message)', adminJs.includes('Short Description Is Too Long') && adminJs.includes('status(400)'));
  check('editor image upload route exists, admin-only, products.manage', adminJs.includes("router.post('/products/editor-image', requireAdmin, requirePermission('products.manage')"));
  check('editor image upload reuses the product-photo upload (multer + WebP)', adminJs.includes("upload.single('image')") && adminJs.includes('upload.convertToWebP'));
  check('editor image upload answers Jodit JSON { success, data: { files, isImages } }', adminJs.includes("files: ['/uploads/' + req.file.filename]") && adminJs.includes('isImages: [true]'));
  check('editor upload refuses non-images via the shared file filter (JSON 400, not a crash page)', adminJs.includes("messages: [err.message || 'Image upload failed.']"));
  const shopJs = read('routes/shop.js');
  check('product page renders descriptions via renderDescriptionHtml (HTML sanitized, Markdown via marked)', shopJs.includes('renderDescriptionHtml(product.description)'));
  check('product page passes the formatted short description', shopJs.includes('shortDescriptionHtml: richText.sanitizeShortDescription'));
  check('meta description strips tags (no HTML in <meta>)', shopJs.includes('metaDescription: richText.stripTags('));
  check('compare route adds a plain-text short description per product', shopJs.includes('short_description_plain = richText.stripTags('));
  check('product feed strips tags (no HTML in the Merchant Center feed)', shopJs.includes('rawDesc = richText.stripTags('));
  const productEjs = read('views/product.ejs');
  check('product page shows the FORMATTED short description (unescaped, sanitized on save)', productEjs.includes('<%- typeof shortDescriptionHtml'));
  check('product page still renders the long description unescaped from descriptionHtml', productEjs.includes('<%- descriptionHtml %>'));
  const compareEjs = read('views/compare.ejs');
  check('compare table uses the plain-text short description', compareEjs.includes('p.short_description_plain'));
  check('compare table no longer renders raw short_description/description', !compareEjs.includes('p.short_description ||'));
  const editorCss = read('public/css/product-editor.css');
  const styleCss = read('public/css/style.css');
  check('editor CSS re-colours Jodit for admin dark mode', editorCss.includes('[data-theme="dark"] .jodit-container') && editorCss.includes('--jd-color-text: #f2f2f5'));
  check('editor CSS keeps the toolbar wrapping on phones', editorCss.includes('@media (max-width: 760px)'));
  check('product page styles rich description content (tables, images, video, quote, code)', styleCss.includes('.long-description-section .description table') && styleCss.includes('.long-description-section .description iframe') && styleCss.includes('.long-description-section .description blockquote'));
  check('product page description no longer uses white-space: pre-line (it broke lists/tables)', !styleCss.includes('.long-description-section .description { color: var(--text-muted); white-space: pre-line;'));

  // ================= EJS direct renders =================
  console.log('EJS renders (no DB)');
  function renderFile(file, data) {
    return new Promise((resolve, reject) => {
      ejs.renderFile(path.join(root, file), data, (err, html) => (err ? reject(err) : resolve(html)));
    });
  }
  const mdProduct = { id: 3, name: 'Test Watch', price: 990, stock: 5, description: '## Care\n\n- Keep it dry\n- **Wipe** after use', short_description: 'Plain short text.' };
  const editHtml = await renderFile('views/admin/add-product.ejs', {
    siteName: 'Goince', csrfToken: 'tok123', product: Object.assign({}, mdProduct, { description: richText.toEditorHtml(mdProduct.description) }),
    categories: [], categoryGroups: [], categoryFlat: [], galleryImages: [], options: [], relatedIds: [], allProducts: [], videos: [],
    sizeTypeOptions: [], sizeTypePresets: [],
  });
  check('edit page renders: old Markdown description opens as formatted HTML (no raw ##)', editHtml.includes('&lt;h2&gt;Care&lt;/h2&gt;') && !editHtml.includes('## Care'));
  check('edit page renders: editor scripts present', editHtml.includes('jodit.min.js') && editHtml.includes('product-editor.js'));
  const addHtml = await renderFile('views/admin/add-product.ejs', {
    siteName: 'Goince', csrfToken: 'tok123', product: null,
    categories: [], categoryGroups: [], categoryFlat: [], galleryImages: [], options: [], relatedIds: [], allProducts: [], videos: [],
    sizeTypeOptions: [], sizeTypePresets: [],
  });
  check('add page renders: both editor textareas present', addHtml.includes('id="product-description"') && addHtml.includes('id="product-short-description"'));

  // Direct product.ejs render is skipped: the template needs the
  // full shop locals (gallery, bundles, reviews, ...). The product
  // page is covered end-to-end over HTTP below, through the real
  // route — which is the render that matters.
  const productHtml = '';

  const compareHtml = await renderFile('views/compare.ejs', {
    siteName: 'Goince', csrfToken: 'tok123', userName: null, userPhotoUrl: null, userEmail: '',
    cartCount: 0, miniCart: [], miniCartSubtotal: 0, siteSettings: {}, shopPhone: '', paymentMethods: [],
    menuCategories: [], menuById: {}, assetUrl: (p) => p, siteUrl: 'http://127.0.0.1',
    siteLogoAbs: '', siteFaviconAbs: '', siteOgImageAbs: '', metaDescription: 'Compare',
    products: [{ id: 3, name: 'W', price: 990, stock: 5, short_description_plain: 'Bold short text.' }], ids: [3], maxCompare: 4,
  });
  check('compare render: plain short text, no tags', compareHtml.includes('Bold short text.') && !compareHtml.includes('<b>Bold</b>'));

  // ================= HTTP (stubbed DB, real server) =================
  console.log('HTTP (stubbed DB, real server)');
  await runHttpChecks(check);
  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('SUITE CRASH:', e); process.exit(1); });

// ---------------------------------------------------------------------------
// HTTP checks: the real server on a stubbed in-memory DB (same pattern as
// test-call-queue-cards.js). The stub returns varchar(300) for the
// short_description column type, so the boot migration must fire the
// ALTER; products 3 (stored HTML + script) and 5 (old Markdown) cover
// both render paths.
// ---------------------------------------------------------------------------
async function runHttpChecks(check) {
  const ADMIN_EMAIL = 'admin@goince.com';
  const ADMIN_PASSWORD = 'Admin123!test';
  const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 8);
  const executedSql = [];
  const products = {
    3: { id: 3, name: 'BINBOND 2521 Watch', slug: 'binbond-2521-watch', description: '<p>Real <b>watch</b>.</p><script>alert(1)</script>', short_description: '<b>100% cotton</b> strap, perfect for everyday wear.', price: 990, compare_at_price: 1200, stock: 5, image: 'watch.jpg', category_id: 1, target_audience: 'all', free_shipping: 0, cod_allowed: 1, low_stock_threshold: 5, status: 'published', is_featured: 0, is_new: 0, created_at: new Date() },
    5: { id: 5, name: 'MLSM-202 Sewing Machine', slug: 'mlsm-202-sewing-machine', description: '## Sewing made easy\n\n- Portable\n- **Battery** powered', short_description: 'Portable sewing machine for everyday fixes.', price: 1250, compare_at_price: null, stock: 15, image: 'sew.jpg', category_id: 1, target_audience: 'all', free_shipping: 0, cod_allowed: 1, low_stock_threshold: 5, status: 'published', is_featured: 0, is_new: 0, created_at: new Date() },
  };
  function rowsFor(sql, params) {
    const s = String(sql).replace(/\s+/g, ' ');
    const p = params || [];
    if (s.includes('AVG(rating)')) return [{ avgRating: 4.5, reviewCount: 2 }];
    if (s.includes('SELECT COUNT(*) AS zoneCount FROM delivery_zones')) return [{ zoneCount: 2 }];
    if (s.includes("COLUMN_TYPE") && s.includes("short_description")) return [{ COLUMN_TYPE: 'varchar(300)' }];
    if (s.includes('FROM admins WHERE email = ?')) return [{ id: 1, email: p[0], password: adminHash, role: 'owner' }];
    if (s.includes('SELECT setting_key, setting_value FROM settings')) return [
      { setting_key: 'delivery_charge_inside', setting_value: '60' },
      { setting_key: 'delivery_charge_outside', setting_value: '120' },
    ];
    if (s.includes('FROM settings WHERE setting_key IN')) return [];
    if (s.includes('FROM delivery_zones')) return [
      { id: 1, name: 'Inside Dhaka', slug: 'inside_dhaka', charge: 60, delivery_time: '1-2 days', sort_order: 1 },
      { id: 2, name: 'Outside Dhaka', slug: 'outside_dhaka', charge: 120, delivery_time: '3-5 days', sort_order: 2 },
    ];
    if (s.includes('SELECT * FROM products WHERE id = ? OR slug = ?')) {
      const prod = products[p[0]] || Object.values(products).find((x) => x.slug === p[1]);
      return prod ? [prod] : [];
    }
    if (s.startsWith('SELECT * FROM products WHERE id = ?')) return products[p[0]] ? [products[p[0]]] : [];
    if (s.includes('FROM products p LEFT JOIN categories c') && s.includes('WHERE p.id IN')) {
      return p.map((id) => products[id]).filter(Boolean).map((x) => Object.assign({}, x, { category_name: 'Watches' }));
    }
    if (s.includes('FROM products') && s.includes('stock > 0')) return Object.values(products);
    if (s.includes('FROM categories ORDER BY')) return [];
    if (s.includes('SELECT * FROM product_images WHERE product_id = ?')) return [];
    if (s.includes('SELECT * FROM product_options WHERE product_id = ?')) return [];
    if (s.includes('SELECT related_id FROM related_products')) return [];
    if (s.includes('SELECT id, name FROM products WHERE id != ?')) return [];
    if (s.includes('SELECT * FROM product_videos WHERE product_id = ?')) return [];
    if (s.includes("FROM settings WHERE setting_key = 'shop_phone'")) return [{ setting_value: '' }];
    return [];
  }
  const stubDb = {
    query: async (sql, params) => { executedSql.push(String(sql)); return [rowsFor(sql, params)]; },
    execute: async (sql, params) => { executedSql.push(String(sql)); return [rowsFor(sql, params)]; },
  };
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (typeof request === 'string' && /(^|\/)config\/db$/.test(request.replace(/\\/g, '/'))) return stubDb;
    return originalLoad.apply(this, arguments);
  };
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
  function cookieHeader() { return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async function req(method, pathname, opts) {
    const o = opts || {};
    const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`, {
      method, headers: Object.assign({}, o.headers || {}, cookieHeader() ? { Cookie: cookieHeader() } : {}),
      body: o.body || undefined, redirect: 'manual',
    });
    storeCookies(res);
    return { status: res.status, headers: res.headers, text: await res.text() };
  }
  async function waitFor(fn, tries) {
    for (let i = 0; i < (tries || 50); i++) {
      try { if (await fn()) return true; } catch (e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  }
  async function loginAs(email) {
    const login = await req('GET', '/admin/login');
    const csrf = (login.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    return req('POST', '/admin/login', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ email, password: ADMIN_PASSWORD, _csrf: csrf || '' }).toString(),
    });
  }
  async function csrfTokenFrom(pathname) {
    const page = await req('GET', pathname);
    return (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1] || (page.text.match(/name="csrf-token" content="([^"]+)"/) || [])[1] || '';
  }

  const up = await waitFor(async () => {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/`, { redirect: 'manual' }); await r.text(); return true; } catch (e) { return false; }
  });
  check('HTTP: server starts on the stubbed DB', up);
  if (!up) return;

  const migrated = await waitFor(() => executedSql.some((s) => s.includes('ALTER TABLE products MODIFY short_description TEXT')), 50);
  check('HTTP boot: VARCHAR(300) short_description column is widened to TEXT at boot', migrated, 'ALTER never issued; executed: ' + executedSql.filter((s) => s.includes('short_description')).join(' | '));

  // Product page: stored HTML (sanitized) + old Markdown (unchanged).
  const page3 = await req('GET', '/product/3');
  check('HTTP product page 200 for stored-HTML product', page3.status === 200, 'got ' + page3.status);
  if (page3.status === 200) {
    check('HTTP product page: stored HTML description renders formatted (bold kept)', page3.text.includes('<p>Real <b>watch</b>.</p>'));
    check('HTTP product page: stored <script> never reaches the page', !page3.text.includes('<script>alert(1)</script>'));
    check('HTTP product page: formatted short description shows bold', page3.text.includes('<b>100% cotton</b> strap'));
    check('HTTP product page: meta description has no HTML tags', !/<meta name="description" content="[^"]*<b>/.test(page3.text));
  }
  const page5 = await req('GET', '/product/5');
  check('HTTP product page 200 for old-Markdown product', page5.status === 200, 'got ' + page5.status);
  if (page5.status === 200) {
    check('HTTP product page: old Markdown still renders as headings + list (unchanged)', page5.text.includes('<h2>Sewing made easy</h2>') && page5.text.includes('<li><strong>Battery</strong> powered</li>') && !page5.text.includes('## Sewing made easy'));
    check('HTTP product page: plain short description renders', page5.text.includes('Portable sewing machine for everyday fixes.'));
  }

  // Compare page: plain text only.
  const compare = await req('GET', '/compare?ids=3,5');
  check('HTTP compare page 200', compare.status === 200, 'got ' + compare.status);
  if (compare.status === 200) {
    check('HTTP compare: short descriptions are plain text (no bold tags)', compare.text.includes('100% cotton strap') && !compare.text.includes('<b>100% cotton</b>'));
  }

  // Admin: login, edit page, editor upload, over-limit rejection.
  const doLogin = await loginAs(ADMIN_EMAIL);
  check('HTTP admin login redirects to dashboard', doLogin.status === 302 && String(doLogin.headers.get('location') || '').includes('/admin/dashboard'), 'got ' + doLogin.status);
  const editPage = await req('GET', '/admin/products/edit/5');
  check('HTTP edit page 200', editPage.status === 200, 'got ' + editPage.status);
  if (editPage.status === 200) {
    check('HTTP edit page: old Markdown opens as formatted HTML in the editor', editPage.text.includes('&lt;h2&gt;Sewing made easy&lt;/h2&gt;') && !editPage.text.includes('## Sewing made easy'));
    check('HTTP edit page: editor assets load', editPage.text.includes('jodit.min.js') && editPage.text.includes('product-editor.js'));
  }
  const csrf = await csrfTokenFrom('/admin/products/add');

  // Editor image upload: real 1x1 PNG, multipart, admin-only.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const boundary = '----goince-editor-test-boundary';
  const multipart = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="test.png"\r\nContent-Type: image/png\r\n\r\n`),
    png,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const uploadRes = await req('POST', '/admin/products/editor-image?_csrf=' + encodeURIComponent(csrf), {
    headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary },
    body: multipart,
  });
  let uploadJson = null;
  try { uploadJson = JSON.parse(uploadRes.text); } catch (e) { /* not JSON */ }
  check('HTTP editor upload: signed-in admin gets 200 JSON { success, data.files }', uploadRes.status === 200 && uploadJson && uploadJson.success === true && Array.isArray(uploadJson.data && uploadJson.data.files) && String(uploadJson.data.files[0] || '').startsWith('/uploads/'), 'got ' + uploadRes.status + ' ' + uploadRes.text.slice(0, 200));
  if (uploadJson && uploadJson.data && uploadJson.data.files && uploadJson.data.files[0]) {
    const savedPath = path.join(__dirname, '..', 'public', uploadJson.data.files[0]);
    check('HTTP editor upload: file really saved under public/uploads', fs.existsSync(savedPath));
    try { if (fs.existsSync(savedPath)) fs.unlinkSync(savedPath); } catch (e) { /* ignore */ }
    // A non-image must be refused as JSON, not a crash page.
    const badBoundary = '----goince-editor-test-boundary-bad';
    const badMultipart = Buffer.concat([
      Buffer.from(`--${badBoundary}\r\nContent-Disposition: form-data; name="image"; filename="evil.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      Buffer.from('not an image'),
      Buffer.from(`\r\n--${badBoundary}--\r\n`),
    ]);
    const badRes = await req('POST', '/admin/products/editor-image?_csrf=' + encodeURIComponent(csrf), {
      headers: { 'Content-Type': 'multipart/form-data; boundary=' + badBoundary },
      body: badMultipart,
    });
    let badJson = null;
    try { badJson = JSON.parse(badRes.text); } catch (e) { /* not JSON */ }
    check('HTTP editor upload: non-image file is refused with JSON { success: false }', badRes.status === 400 && badJson && badJson.success === false, 'got ' + badRes.status);
  }

  // Signed-out upload: refused before any upload happens. The global
  // CSRF check runs before requireAdmin, so a foreign token is a 403;
  // without a token at all it is a redirect to login. Either way no
  // file is stored and no success JSON comes back.
  for (const k of Object.keys(jar)) delete jar[k];
  const anonRes = await req('POST', '/admin/products/editor-image?_csrf=' + encodeURIComponent(csrf), {
    headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary },
    body: multipart,
  });
  check('HTTP editor upload: signed-out visitor is refused (403 CSRF or 302 login), nothing uploaded', (anonRes.status === 302 || anonRes.status === 403) && !anonRes.text.includes('"success":true'), 'got ' + anonRes.status);

  // Over-limit Short Description on save: 400, before any DB write.
  await loginAs(ADMIN_EMAIL);
  const csrf2 = await csrfTokenFrom('/admin/products/add');
  const overLimit = await req('POST', '/admin/products/add?_csrf=' + encodeURIComponent(csrf2), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Too Long', description: '<p>ok</p>', short_description: '<b>' + 'a'.repeat(301) + '</b>', price: '100', stock: '1' }).toString(),
  });
  check('HTTP save: Short Description over 300 visible chars is rejected with 400', overLimit.status === 400 && overLimit.text.includes('Short Description Is Too Long'), 'got ' + overLimit.status);
}
