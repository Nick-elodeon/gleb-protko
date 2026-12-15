-- 15.12 price-watch incident: ZALUZI.LV priced without a colour (a cheaper, wrong price) and the nightly run wrote 888 «changes».
-- 1) drop the wrong prices of that run; 2) forget the baselines it overwrote (a fresh silent baseline is stored on the next night);
-- 3) rebuild the watch labels from the product title + size + colour («Alu 50 мм, лесенка · 100×150 · 50-0001»).
DELETE FROM "supplier_price_cache" WHERE "supplier" = 'zaluzi' AND "fetched_at" >= '2026-12-15 00:00:00+00' AND "fetched_at" < '2026-12-16 00:00:00+00';--> statement-breakpoint
DELETE FROM "supplier_price_changes" WHERE "at" >= '2026-12-15 11:30:00+00' AND "at" <= '2026-12-15 12:30:00+00';--> statement-breakpoint
UPDATE "supplier_price_watch" SET "last_cents" = NULL, "last_at" = NULL WHERE "last_at" >= '2026-12-15 11:30:00+00' AND "last_at" <= '2026-12-15 12:30:00+00';--> statement-breakpoint
UPDATE "supplier_price_watch" w SET "label" = concat_ws(' · ',
  NULLIF(COALESCE(NULLIF(p."title", ''), p."key"), ''),
  replace((w."w_mm" / 10.0)::float8::text, '.', ',') || '×' || replace((w."h_mm" / 10.0)::float8::text, '.', ','),
  NULLIF(CASE WHEN w."supplier" = 'zaluzi' THEN (
      SELECT c.value ->> 'text' FROM jsonb_each(COALESCE(p."config" -> 'colors', '{}'::jsonb)) e, jsonb_array_elements(e.value) c
      WHERE c.value ->> 'id' = w."choices" ->> (SELECT f.value ->> 'fieldId' FROM jsonb_array_elements(COALESCE(p."config" -> 'fields', '[]'::jsonb)) f WHERE f.value ->> 'type' = 'Color' LIMIT 1) LIMIT 1)
    ELSE (
      SELECT o.value ->> 'text' FROM jsonb_array_elements(COALESCE(p."config" -> 'selects', '[]'::jsonb)) s, jsonb_array_elements(COALESCE(s.value -> 'options', '[]'::jsonb)) o
      WHERE s.value ->> 'name' = p."config" ->> 'fabricSelect' AND o.value ->> 'id' = w."choices" ->> (p."config" ->> 'fabricSelect') LIMIT 1) END, ''))
FROM "supplier_products" p WHERE p."supplier" = w."supplier" AND p."key" = w."product_key";
