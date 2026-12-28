-- Existing merchant and import fields remain the only catalogue source.
CREATE INDEX IF NOT EXISTS visual_color_hex ON product_colors(hex,product_id,id) WHERE active=1 AND hex<>'';
CREATE INDEX IF NOT EXISTS visual_published_hex ON product_option_value_swatches(published_hex,product_id,option_value_id) WHERE published_hex<>'';
CREATE INDEX IF NOT EXISTS visual_variant_code ON product_variants(sku COLLATE NOCASE,product_id,id) WHERE active=1;
CREATE INDEX IF NOT EXISTS visual_parent_code ON products(sku COLLATE NOCASE,id);
CREATE INDEX IF NOT EXISTS visual_external_code ON product_external_ids(value COLLATE NOCASE,product_id) WHERE searchable=1;
CREATE INDEX IF NOT EXISTS visual_value_code ON product_option_values(sku_part COLLATE NOCASE,product_id,id) WHERE active=1;
CREATE INDEX IF NOT EXISTS visual_color_code ON product_colors(sku_part COLLATE NOCASE,product_id,id) WHERE active=1;
