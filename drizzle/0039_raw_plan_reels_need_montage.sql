-- Data backfill (owner 07.12): a Reels the machine made from a plan idea / trend / occasion whose video is the trimmed source footage
-- (not a montage export of its project) is not «Готов»: it needs its montage. Same rule as src/lib/content/reel-state.ts, applied once to
-- the posts that were rendered before the rule existed. Locked posts (approved / scheduled / publishing / published) are not touched.
WITH raw AS (
  SELECT p.id FROM posts p
  WHERE p.format = 'reel'
    AND p.status IN ('draft', 'ready', 'pending_approval', 'failed', 'rejected')
    AND (p.idea_id IS NOT NULL OR p.origin IN ('plan', 'trend', 'occasion'))
    AND jsonb_array_length(p.output_asset_ids) > 0
    AND NOT EXISTS (
      SELECT 1 FROM video_projects vp
      WHERE vp.post_id = p.id AND vp.export_asset_id IS NOT NULL AND p.source_asset_ids ->> 0 = vp.export_asset_id::text
    )
), flagged AS (
  UPDATE posts p
  SET video_options = coalesce(p.video_options, '{"removeSilence":true,"maxDurationSec":90,"captions":false,"endCard":false}'::jsonb) || '{"needsMontage":true}'::jsonb,
      status = CASE WHEN p.status IN ('ready', 'pending_approval') THEN 'draft'::post_status ELSE p.status END,
      updated_at = now()
  FROM raw WHERE p.id = raw.id
  RETURNING p.id
)
UPDATE approvals a
SET status = 'cancelled', closed_reason = 'Нужен монтаж: это исходное видео без монтажа', decided_at = now(), decided_via = 'system'
FROM flagged
WHERE a.kind = 'post.publish' AND a.entity_id = flagged.id::text AND a.status = 'pending';
