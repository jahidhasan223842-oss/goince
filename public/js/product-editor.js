// Rich-text editors for the Add/Edit Product form
// (fix/product-rich-text-editor).
//
// Editor: Jodit 4.21.1 (MIT licence, vendored in public/js/vendor —
// no CDN, no licence key, no monthly fee, no account). Why Jodit:
// it is the only completely free candidate that covers the whole
// approved feature list out of the box — tables (with merge cells
// and a header row), YouTube embeds, HTML source view, Find &
// Replace, line height, and paste-from-Word cleanup. Quill (BSD)
// has no tables, no video embed and no source view; CKEditor 5's
// free GPL classic build has no source view and no Find & Replace.
// The three features Jodit does not ship natively — emoji picker,
// inline code, the ready spec block and the customer-view preview —
// are small custom buttons below (extraButtons), not plugins.
//
// Two editors:
//   * Long Description — the full toolbar (everything donal asked
//     for; he must never have to ask why a feature is missing).
//   * Short Description — inline formatting ONLY (bold, italic,
//     underline, strikethrough, link). No headings, tables, images,
//     blocks or lists: it is a 300-visible-character card snippet.
//     The 300 limit counts visible text only (tags never count) and
//     is also enforced server-side (lib/rich-text.js).
//
// If Jodit fails to load for any reason the plain textareas stay
// exactly as they were — the form still saves. No AI writing and no
// real-time collaboration (both need paid services; donal writes his
// own copy and runs a one-person shop).
(function () {
  'use strict';

  var descTa = document.getElementById('product-description');
  var shortTa = document.getElementById('product-short-description');
  var form = document.getElementById('product-main-form');
  if (!descTa && !shortTa) return;
  if (!window.Jodit) return; // vendored file missing: plain textareas stay usable

  var csrfMeta = document.querySelector('meta[name="csrf-token"]');
  var csrfToken = csrfMeta ? csrfMeta.getAttribute('content') : '';

  function isDarkTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }

  // Visible text only (tags excluded) — the same count the server
  // enforces for the Short Description.
  function visibleLength(html) {
    var div = document.createElement('div');
    div.innerHTML = html || '';
    return (div.textContent || '').replace(/\s+/g, ' ').trim().length;
  }

  // ---- Custom buttons (features Jodit does not ship natively) ----

  var EMOJIS = ['😊', '👍', '❤️', '🔥', '⭐', '✅', '🎉', '💯', '👌', '🛍️', '📦', '🚚', '💰', '✨', '🌟', '😍', '👏', '💪', '🎁', '⏰', '📱', '👗', '⌚', '👟', '🏠', '🍳'];

  function openPopup(editor, title, buildContent) {
    closePopup();
    var overlay = document.createElement('div');
    overlay.className = 'goince-editor-popup-overlay';
    overlay.id = 'goince-editor-popup';
    var box = document.createElement('div');
    box.className = 'goince-editor-popup';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', title);
    var head = document.createElement('div');
    head.className = 'goince-editor-popup-head';
    var heading = document.createElement('strong');
    heading.textContent = title;
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'goince-editor-popup-close';
    closeBtn.textContent = '✕';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.addEventListener('click', closePopup);
    head.appendChild(heading);
    head.appendChild(closeBtn);
    var body = document.createElement('div');
    body.className = 'goince-editor-popup-body';
    buildContent(body, editor);
    box.appendChild(head);
    box.appendChild(body);
    overlay.appendChild(box);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closePopup(); });
    document.body.appendChild(overlay);
  }

  function closePopup() {
    var old = document.getElementById('goince-editor-popup');
    if (old && old.parentNode) old.parentNode.removeChild(old);
  }

  // Custom button icons (Jodit looks them up by name in extraIcons).
  var extraIcons = {
    inlinecode: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><text x="12" y="17" text-anchor="middle" font-size="11" font-family="monospace" fill="currentColor">&lt;/&gt;</text></svg>',
    emoji: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="10" r="1.3" fill="currentColor"/><circle cx="15" cy="10" r="1.3" fill="currentColor"/><path d="M8 14.5c1 1.6 2.4 2.4 4 2.4s3-.8 4-2.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    specblock: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M8 6h12M8 12h12M8 18h12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="4" cy="6" r="1.3" fill="currentColor"/><circle cx="4" cy="12" r="1.3" fill="currentColor"/><circle cx="4" cy="18" r="1.3" fill="currentColor"/></svg>',
    customerpreview: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
  };

  var extraButtons = [
    {
      name: 'inlinecode',
      icon: 'inlinecode',
      tooltip: 'Inline code',
      exec: function (editor) {
        var selected = '';
        try { selected = window.getSelection ? window.getSelection().toString() : ''; } catch (e) { selected = ''; }
        if (!selected) {
          editor.s.insertHTML('<code>code</code>&nbsp;');
          return;
        }
        var safe = selected.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        editor.s.insertHTML('<code>' + safe + '</code>');
      },
    },
    {
      name: 'emoji',
      icon: 'emoji',
      tooltip: 'Insert emoji',
      exec: function (editor) {
        openPopup(editor, 'Insert emoji', function (body) {
          var grid = document.createElement('div');
          grid.className = 'goince-emoji-grid';
          EMOJIS.forEach(function (em) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'goince-emoji-btn';
            b.textContent = em;
            b.addEventListener('click', function () {
              editor.s.insertHTML(em);
              closePopup();
              editor.s.focus();
            });
            grid.appendChild(b);
          });
          body.appendChild(grid);
        });
      },
    },
    {
      name: 'specblock',
      icon: 'specblock',
      tooltip: 'Insert spec block (Material / Use / Care)',
      exec: function (editor) {
        editor.s.insertHTML(
          '<h3>Material</h3><p>Write the material here.</p>' +
          '<h3>Use</h3><p>Write how to use it here.</p>' +
          '<h3>Care</h3><p>Write care instructions here.</p>'
        );
      },
    },
    {
      name: 'customerpreview',
      icon: 'customerpreview',
      tooltip: 'Customer view — how this will look on the product page',
      exec: function (editor) {
        openPopup(editor, 'Customer view — Product Details on the product page', function (body) {
          var frame = document.createElement('div');
          frame.className = 'long-description-section goince-preview-frame';
          var heading = document.createElement('h2');
          heading.textContent = 'Product Details';
          var desc = document.createElement('div');
          desc.className = 'description';
          desc.innerHTML = editor.value || '<p style="color:var(--text-muted)">Nothing written yet.</p>';
          frame.appendChild(heading);
          frame.appendChild(desc);
          body.appendChild(frame);
        });
      },
    },
  ];

  // ---- Full editor: Long Description ----

  var descEditor = null;
  if (descTa) {
    descEditor = new window.Jodit(descTa, {
      language: 'en',
      theme: isDarkTheme() ? 'dark' : 'default',
      toolbarSticky: true,
      toolbarAdaptive: true,
      showWordsCounter: true,
      showCharsCounter: true,
      spellcheck: true,
      enter: 'p',
      minHeight: 320,
      // Fixed height (not 'auto'): Jodit's own resize plugin only
      // adds the drag handle when height is not 'auto' (see the
      // resizeHandler plugin in the vendored jodit.min.js). 320 keeps
      // the starting size exactly as it was — the editing area is
      // still ~260px, the box just stops growing with the content
      // and scrolls inside instead; drag the handle to make it
      // bigger or smaller (it cannot shrink below minHeight).
      height: 320,
      allowResizeY: true,
      // Jodit's own switch for the status-bar credit (the vendored
      // poweredByJodit plugin only adds the link when this is off).
      // The MIT licence file stays vendored; only the visible
      // credit goes.
      hidePoweredByJodit: true,
      placeholder: 'Write the product details — material, use cases, care instructions, or anything a customer should know.',
      // Paste from Word: keep the formatting, strip the Word junk.
      // Never ask first — donal pastes from Word often enough that
      // the prompt would just get in the way.
      askBeforePasteFromWord: false,
      processPasteFromWord: true,
      defaultActionOnPaste: 'insert_as_html',
      // Image upload goes to the admin-only endpoint (requireAdmin +
      // products.manage + CSRF header). Images by URL need no
      // endpoint — the URL is pasted in the image dialog.
      uploader: {
        url: '/admin/products/editor-image',
        filesVariableName: function () { return 'image'; },
        headers: csrfToken ? { 'x-csrf-token': csrfToken } : null,
        format: 'json',
        imagesExtensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'],
      },
      extraButtons: extraButtons,
      extraIcons: extraIcons,
      buttons: [
        'source', '|',
        'bold', 'italic', 'underline', 'strikethrough', 'subscript', 'superscript', '|',
        'brush', 'fontsize', 'paragraph', 'inlinecode', '|',
        'ul', 'ol', '|',
        'align', 'outdent', 'indent', 'lineHeight', '|',
        'hr', 'link', 'unlink', 'image', 'video', 'table', '|',
        'undo', 'redo', 'cut', 'copy', 'paste', 'selectall', 'eraser', '|',
        'find', 'symbols', 'emoji', 'specblock', 'customerpreview', '|',
        'fullsize',
      ],
      // Mobile: the toolbar wraps instead of overflowing (the CSS in
      // public/css/product-editor.css keeps it scrollable as well).
      buttonsMD: [
        'source', '|', 'bold', 'italic', 'underline', 'strikethrough', '|',
        'brush', 'fontsize', 'paragraph', 'inlinecode', '|', 'ul', 'ol', '|',
        'align', 'lineHeight', '|', 'link', 'image', 'video', 'table', '|',
        'undo', 'redo', 'eraser', '|', 'find', 'symbols', 'emoji', 'specblock', 'customerpreview', '|', 'fullsize',
      ],
      buttonsSM: [
        'bold', 'italic', 'underline', '|', 'brush', 'paragraph', '|',
        'ul', 'ol', '|', 'link', 'image', 'table', '|', 'undo', 'redo', '|', 'fullsize',
      ],
      buttonsXS: [
        'bold', 'italic', 'underline', '|', 'paragraph', '|', 'link', 'image', '|', 'undo', 'redo', '|', 'fullsize',
      ],
    });
  }

  // ---- Light editor: Short Description (inline formatting only) ----

  var shortEditor = null;
  var shortLastGood = shortTa ? shortTa.value : '';
  var shortCountEl = document.getElementById('short-desc-count');
  var SHORT_MAX = 300;

  function updateShortCount() {
    if (!shortCountEl || !shortEditor) return;
    var len = visibleLength(shortEditor.value);
    shortCountEl.textContent = len + ' / ' + SHORT_MAX + ' characters';
    shortCountEl.classList.toggle('over-limit', len > SHORT_MAX);
  }

  if (shortTa) {
    shortEditor = new window.Jodit(shortTa, {
      language: 'en',
      theme: isDarkTheme() ? 'dark' : 'default',
      toolbarSticky: false,
      toolbarAdaptive: true,
      showCharsCounter: false,
      showWordsCounter: false,
      spellcheck: true,
      enter: 'br',
      minHeight: 70,
      // Same fixed-height reason as the Long Description: without
      // it Jodit never creates the drag handle. 130 total is ~70px
      // of editing area + ~38px toolbar + 20px status bar, so the
      // starting size is the same as before.
      height: 130,
      allowResizeY: true,
      // Same status-bar credit switch as the Long Description.
      hidePoweredByJodit: true,
      placeholder: 'e.g. 100% cotton comfortable t-shirt, perfect for everyday wear.',
      askBeforePasteFromWord: false,
      processPasteFromWord: true,
      defaultActionOnPaste: 'insert_as_html',
      uploader: { url: '' }, // no image upload in the short editor
      buttons: ['bold', 'italic', 'underline', 'strikethrough', '|', 'link', 'unlink'],
      buttonsMD: ['bold', 'italic', 'underline', 'strikethrough', '|', 'link', 'unlink'],
      buttonsSM: ['bold', 'italic', 'underline', 'strikethrough', '|', 'link', 'unlink'],
      buttonsXS: ['bold', 'italic', 'underline', 'strikethrough', '|', 'link', 'unlink'],
    });
    // 300 visible characters, enforced live: pasting or typing past
    // the limit restores the last good value (tags never count).
    shortEditor.e.on('change', function () {
      var len = visibleLength(shortEditor.value);
      if (len > SHORT_MAX) {
        shortEditor.value = shortLastGood;
      } else {
        shortLastGood = shortEditor.value;
      }
      updateShortCount();
    });
    shortLastGood = shortEditor.value;
    updateShortCount();
  }

  // ---- Theme: follow the admin light/dark toggle ----

  function applyEditorTheme() {
    var dark = isDarkTheme();
    document.querySelectorAll('.jodit-container').forEach(function (c) {
      c.classList.toggle('jodit_theme_dark', dark);
    });
    [descEditor, shortEditor].forEach(function (ed) {
      if (ed) { try { ed.options.theme = dark ? 'dark' : 'default'; } catch (e) { /* ignore */ } }
    });
  }
  document.querySelectorAll('.theme-toggle-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { setTimeout(applyEditorTheme, 0); });
  });
  if (window.MutationObserver) {
    new MutationObserver(applyEditorTheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }

  // ---- Collapsible sections: refresh the editors when a section
  // opens or closes, so the sticky toolbar re-measures correctly. ----
  function refreshEditors() {
    [descEditor, shortEditor].forEach(function (ed) {
      if (ed) { try { ed.e.fire('resize'); } catch (e) { /* ignore */ } }
    });
  }
  document.querySelectorAll('.section-toggle, #expand-all-sections, #collapse-all-sections').forEach(function (el) {
    el.addEventListener('click', function () { setTimeout(refreshEditors, 50); });
  });

  // ---- Submit: sync editor content into the textareas first ----
  // (Jodit normally syncs on change, but a submit must never lose
  // the last keystroke — including when validation or a collapsed
  // section is involved.)
  if (form) {
    form.addEventListener('submit', function () {
      if (descEditor) {
        try { descEditor.synchronizeValues(); } catch (e) { /* ignore */ }
        descTa.value = descEditor.value;
      }
      if (shortEditor) {
        try { shortEditor.synchronizeValues(); } catch (e) { /* ignore */ }
        shortTa.value = shortEditor.value;
      }
      closePopup();
    });
  }

  // Escape closes the emoji / customer-view popup.
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePopup();
  });
})();
