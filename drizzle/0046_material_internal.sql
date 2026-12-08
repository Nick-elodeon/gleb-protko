ALTER TABLE "material_items" ADD COLUMN "internal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Files the panel made itself are working files, not library items (owner 08.12): b-roll cuts, frame sheets, assembled drafts and
-- remix renders (asset source system/render), montage exports (a project's export, an earlier export titled «Монтаж: …»), post results.
-- Nothing is deleted: projects and posts keep their files, the AI gate keeps the marks; «Материалы» and pickers just stop listing them.
DO $$
DECLARE n integer;
BEGIN
  UPDATE "material_items" m SET "internal" = true
  FROM "assets" a
  WHERE a."id" = m."asset_id" AND m."internal" = false AND (
    coalesce(a."source", '') IN ('system', 'render')
    OR EXISTS (SELECT 1 FROM "video_projects" vp WHERE vp."export_asset_id" = a."id")
    OR EXISTS (SELECT 1 FROM "posts" p WHERE p."output_asset_ids" ? a."id"::text)
    OR coalesce(m."title", '') LIKE 'Монтаж: %'
  );
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE 'material_internal: % panel-made material rows hidden from «Материалы»', n;
END $$;
