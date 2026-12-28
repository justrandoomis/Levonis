import { visibleSql } from '../../listing';

// The same eligibility predicate serves backfill, the atomic publish fence and
// live verification. In the hot path, restrict products BEFORE walking any
// arrays or joining relations. CROSS JOIN keeps indexed lookups on the right.
export const columns = 'product_id,origin,image_id,object_key,option_value_id,color_id,variant_id';

export function catalog(bounded = false): string {
  // A single A1 angle should not materialize every photo, color and option
  // on the same product. Carry each shortlisted origin through its PK lookup.
  // Keep the products lookup on its rowid, even before ANALYZE has run.
  const scope = bounded ? `
      SELECT p.id,CASE WHEN k.origin GLOB 'legacy-*' THEN p.images END AS images,
        p.light_image,k.origin,k.image_id
      FROM shortlist k CROSS JOIN products p NOT INDEXED
      WHERE p.rowid=(SELECT rowid FROM products WHERE id=k.product_id) AND`
    : 'SELECT p.id,p.images,p.light_image FROM products p WHERE';
  return `
    visible AS MATERIALIZED (
      ${scope} ${visibleSql('p', true)}
    ),
    sources(product_id,origin,image_id,url,key_hint,option_value_id,color_id,variant_id) AS (
      SELECT p.id,'gallery',i.id,i.url,i.r2_key,i.option_value_id,i.color_id,i.variant_id
      FROM visible p CROSS JOIN product_images i
      WHERE i.product_id=p.id AND i.quarantined=0 AND i.r2_key<>''
        ${bounded ? "AND p.origin='gallery' AND i.id=p.image_id" : ''}
      UNION ALL
      SELECT id,'light','light',light_image,NULL,NULL,NULL,NULL FROM visible WHERE light_image<>''
        ${bounded ? "AND origin='light'" : ''}
      UNION ALL
      SELECT p.id,'option',o.id,o.image,NULL,o.id,NULL,NULL
      FROM visible p CROSS JOIN product_option_values o
      WHERE o.product_id=p.id AND o.image<>''
        ${bounded ? "AND p.origin='option' AND o.id=p.image_id" : ''}
      UNION ALL
      SELECT p.id,'color',c.id,c.image,NULL,NULL,c.id,NULL
      FROM visible p CROSS JOIN product_colors c
      WHERE c.product_id=p.id AND c.image<>''
        ${bounded ? "AND p.origin='color' AND c.id=p.image_id" : ''}
      UNION ALL
      -- The legacy gallery applies only to products without relation rows.
      -- A quarantined relation also suppresses this mirror.
      SELECT p.id,'legacy-'||j.key,
        CASE WHEN j.type='object' THEN COALESCE(NULLIF(json_extract(j.value,'$.id'),''),'img_legacy_'||j.key)
             ELSE 'img_legacy_'||j.key END,
        CASE WHEN j.type='text' THEN j.value
             WHEN j.type='object' THEN COALESCE(NULLIF(json_extract(j.value,'$.url'),''),'/files/'||json_extract(j.value,'$.key')) END,
        CASE WHEN j.type='object' THEN NULLIF(json_extract(j.value,'$.key'),'') END,
        CASE WHEN j.type='object' THEN json_extract(j.value,'$.option_value_id') END,
        CASE WHEN j.type='object' THEN json_extract(j.value,'$.color_id') END,
        CASE WHEN j.type='object' THEN json_extract(j.value,'$.variant_id') END
      FROM visible p CROSS JOIN json_each(CASE WHEN json_valid(p.images) THEN p.images ELSE '[]' END) j
      WHERE j.type IN ('text','object') AND typeof(j.key)='integer'
        ${bounded ? "AND p.origin='legacy-'||j.key" : ''}
        AND NOT EXISTS(SELECT 1 FROM product_images i WHERE i.product_id=p.id)
    ),
    eligible AS MATERIALIZED (
      SELECT s.product_id,s.origin,s.image_id,substr(s.url,8) AS object_key,
        COALESCE(s.option_value_id,'') AS option_value_id,
        COALESCE(s.color_id,'') AS color_id,
        COALESCE(s.variant_id,'') AS variant_id
      FROM sources s
      WHERE s.url GLOB '/files/products/*.webp' AND length(s.url)<=507
        AND s.url NOT GLOB '*[^a-zA-Z0-9_./-]*' AND instr(s.url,'//')=0
        AND instr(s.url,'/../')=0 AND instr(s.url,'/./')=0
        AND (s.key_hint IS NULL OR s.key_hint=substr(s.url,8))
        AND NOT EXISTS (SELECT 1 FROM file_objects f WHERE f.object_key=substr(s.url,8)
          AND (f.visibility<>'public' OR f.deleted_at IS NOT NULL))
        AND (COALESCE(s.option_value_id,'')<>'') + (COALESCE(s.color_id,'')<>'') + (COALESCE(s.variant_id,'')<>'') <= 1
        AND (COALESCE(s.option_value_id,'')='' OR EXISTS (
          SELECT 1 FROM product_option_values o JOIN product_option_groups g ON g.id=o.group_id
          WHERE o.id=s.option_value_id AND o.product_id=s.product_id AND o.active=1 AND o.merged_into=''
            AND g.product_id=s.product_id AND g.active=1))
        AND (COALESCE(s.color_id,'')='' OR EXISTS (
          SELECT 1 FROM product_colors c WHERE c.id=s.color_id AND c.product_id=s.product_id AND c.active=1))
        AND (COALESCE(s.variant_id,'')='' OR EXISTS (
          SELECT 1 FROM product_variants v WHERE v.id=s.variant_id AND v.product_id=s.product_id AND v.active=1))
    )`;
}

// Both directions matter. Equal counts alone miss changed files and bindings.
export const unchanged = `
  NOT EXISTS (SELECT * FROM eligible EXCEPT SELECT ${columns} FROM visual_images WHERE version=?)
  AND NOT EXISTS (SELECT ${columns} FROM visual_images WHERE version=? EXCEPT SELECT * FROM eligible)`;

export const matches = `
  WITH shortlist AS MATERIALIZED (
    SELECT digest,${columns} FROM visual_images i INDEXED BY visual_candidates
    WHERE version=? AND version=(SELECT active FROM visual_control WHERE singleton=1)
      AND digest IN (SELECT value FROM json_each(?))
  ), collisions AS MATERIALIZED (
    SELECT digest,MIN(product_id)<>MAX(product_id)
      OR MIN(option_value_id)<>MAX(option_value_id)
      OR MIN(color_id)<>MAX(color_id)
      OR MIN(variant_id)<>MAX(variant_id) AS shared
    FROM shortlist GROUP BY digest
  ), ${catalog(true)}
  SELECT i.digest,i.product_id,i.image_id,i.option_value_id,i.color_id,i.variant_id,d.shared
  FROM shortlist i JOIN eligible e USING (${columns})
  JOIN collisions d ON d.digest=i.digest
  JOIN visual_files f ON f.object_key=i.object_key AND f.digest=i.digest
  ORDER BY i.product_id,i.origin,i.image_id`;
