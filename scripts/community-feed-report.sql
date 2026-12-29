-- Read only. Seven complete UTC days, leaving at least 24h for each save.
-- Compare arms on the mean user-level rate. No user IDs leave this query.
WITH cohort AS MATERIALIZED (
  SELECT arm,user_id,post_id,author_id,created_at,impression_at,saved_at,reported_at,hidden_at,load_ms
  FROM community_feed_exposures
  WHERE version='interest-v1'
    AND created_at>=datetime('now','start of day','-8 days','-1 hour')
    AND created_at<datetime('now','start of day','-1 day')
), mixed AS (
  SELECT user_id FROM cohort GROUP BY user_id HAVING COUNT(DISTINCT arm)>1
), eligible AS MATERIALIZED (
  SELECT * FROM cohort WHERE user_id NOT IN (SELECT user_id FROM mixed)
), per_reader AS (
  SELECT arm,user_id,COUNT(*) AS views,COUNT(DISTINCT author_id) AS makers,
    COUNT(DISTINCT CASE WHEN saved_at>=impression_at AND saved_at<datetime(impression_at,'+24 hours')
      THEN post_id END) AS saves
  FROM eligible
  WHERE impression_at>=datetime('now','start of day','-8 days')
    AND impression_at<datetime('now','start of day','-1 day')
  GROUP BY arm,user_id
), rates AS (
  SELECT arm,COUNT(*) AS readers,SUM(views) AS views,SUM(saves) AS unique_saves,
    AVG(1.0*saves/views) AS mean_user_save_rate,AVG(makers) AS mean_unique_makers,
    AVG(1.0*makers/views) AS mean_maker_share
  FROM per_reader GROUP BY arm
), safety AS (
  SELECT arm,COUNT(*) AS deliveries,
    COUNT(CASE WHEN hidden_at<datetime(created_at,'+24 hours') THEN 1 END)*1.0/COUNT(*) AS hide_rate,
    COUNT(CASE WHEN reported_at<datetime(created_at,'+24 hours') THEN 1 END)*1.0/COUNT(*) AS report_rate
  FROM eligible WHERE created_at>=datetime('now','start of day','-8 days') GROUP BY arm
), timing AS (
  SELECT arm,load_ms,cume_dist() OVER (PARTITION BY arm ORDER BY load_ms) AS fraction
  FROM eligible WHERE load_ms IS NOT NULL AND created_at>=datetime('now','start of day','-8 days')
)
SELECT rates.*,deliveries,hide_rate,report_rate,
  (SELECT MIN(load_ms) FROM timing WHERE timing.arm=rates.arm AND fraction>=0.95) AS p95_load_ms,
  (SELECT COUNT(*) FROM mixed) AS excluded_crossovers,
  mean_user_save_rate - (SELECT mean_user_save_rate FROM rates WHERE arm='control') AS difference_from_control
FROM rates JOIN safety USING(arm) ORDER BY arm;
