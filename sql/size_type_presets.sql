-- Custom Size Types (feat/size-type-manager).
--
-- Donal asked to add and remove Size Types himself, in the admin,
-- without code ("size type add remove jeno korte pari sei option ta
-- dio"). The Size Type dropdown on Add/Edit Product used to be four
-- hardcoded types only (Clothing, Shoes, Kids Clothing, General).
-- His own types live here; the four built-ins are NOT rows in this
-- table — they are constants in routes/admin.js (BUILTIN_SIZE_TYPES)
-- and can never be deleted.
--
-- The server creates this table itself on boot (server.js,
-- "Custom Size Types batch tables"), so the live deploy needs no
-- manual step. This file is the documented source of the schema —
-- run it by hand only if the boot creation was skipped:
--   mysql -u root -p goince_db < sql/size_type_presets.sql
--
-- size_type_presets — one row per custom Size Type.
--   name  — shown in the Size Type dropdown, e.g. "Jeans Waist".
--           UNIQUE (MySQL's default collation is case-insensitive,
--           so "jeans waist" and "Jeans Waist" collide, as intended).
--   sizes — JSON array of the sizes, e.g. ["28", "30", "32", "34"].
--           Parsed on read; entries that are empty / 'null' /
--           'undefined' are dropped by the same guard as product
--           options (routes/admin.js collectOptionValues).
--   sort_order — display order in the dropdown (after the built-ins).
--
-- Deleting a row NEVER touches product_options: products that used
-- the type keep their stored sizes, which keep rendering as
-- selected chips / custom values on Edit (the sizes live on the
-- product, not on the type).
CREATE TABLE IF NOT EXISTS size_type_presets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  sizes TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_size_type_name (name),
  INDEX idx_size_type_sort (sort_order, id)
);
