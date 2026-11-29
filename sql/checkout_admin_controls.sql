-- Checkout admin controls (feat/checkout-admin-controls).
--
-- Customer Order Notes: the checkout Order Notes field (Admin >
-- Settings > Checkout) is stored on the order itself. The live
-- server also auto-creates this column on boot (server.js), so no
-- manual step is needed on deploy — this file documents the change.
ALTER TABLE orders ADD COLUMN customer_notes TEXT DEFAULT NULL;
--
-- Settings keys (defaults live in lib/checkout-settings.js and are
-- the fallback when a key was never saved, so these rows are only
-- documentation — the admin panel writes the real values):
--
--   checkout_email_mode          'optional'   -- required | optional | hidden
--   checkout_village_mode        'optional'   -- required | optional | hidden
--   checkout_area_mode           'required'   -- required | optional | hidden
--   checkout_address_line_mode   'required'   -- required | optional | hidden
--   checkout_loyalty_visible     '1'          -- show/hide the points redeem box
--   checkout_show_order_summary  '1'          -- show/hide the Order Summary box
--   checkout_show_reassurance    '1'          -- show/hide the reassurance lines
--   checkout_show_review         '1'          -- show/hide "Review Your Order"
--   checkout_show_prefill_note   '1'          -- show/hide the "Signed in as…" note
--   checkout_guest_allowed       '1'          -- guests may check out (off = login)
--   checkout_cod_allowed         '1'          -- global COD (per-product COD still applies)
--   checkout_min_order_amount    '0'          -- minimum order in ৳, 0 = none
--   checkout_order_notes_enabled '0'          -- show the Order Notes field
--
-- There is deliberately NO key for customer_name, phone, district,
-- delivery_area, payment_method or transaction_id — those stay
-- required in code (lib/checkout.js + public/js/checkout.js) and
-- can never be toggled from the admin panel.
INSERT IGNORE INTO settings (setting_key, setting_value) VALUES
  ('checkout_email_mode', 'optional'),
  ('checkout_village_mode', 'optional'),
  ('checkout_area_mode', 'required'),
  ('checkout_address_line_mode', 'required'),
  ('checkout_loyalty_visible', '1'),
  ('checkout_show_order_summary', '1'),
  ('checkout_show_reassurance', '1'),
  ('checkout_show_review', '1'),
  ('checkout_show_prefill_note', '1'),
  ('checkout_guest_allowed', '1'),
  ('checkout_cod_allowed', '1'),
  ('checkout_min_order_amount', '0'),
  ('checkout_order_notes_enabled', '0');
