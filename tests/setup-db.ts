import { migrate } from "drizzle-orm/postgres-js/migrator";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

export const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgres://polar:polar@localhost:5432/polar_test";

/** `resetDb` truncates every table: refuse any database whose name does not say «test» (a shared dev database was damaged once). */
function assertTestDb(url: string) {
  const name = new URL(url).pathname.replace(/^\//u, "");
  if (!/test/iu.test(name)) throw new Error(`TEST_DATABASE_URL должен указывать на базу с «test» в имени, сейчас «${name}».`);
}

export function useTestEnv() {
  assertTestDb(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.STORAGE_DRIVER = "local";
  process.env.STORAGE_LOCAL_DIR = "/tmp/polar-test-storage";
  process.env.APP_URL = "https://polar.example.com";
  process.env.TELEGRAM_BOT_TOKEN = "123:TEST";
  process.env.TELEGRAM_ALLOWED_CHAT_IDS = "777";
  process.env.IG_USER_ID = "17841400000000000";
  process.env.IG_ACCESS_TOKEN = "IGTEST";
  process.env.ANTHROPIC_API_KEY = "test";
  // the vision check of drawn slide pictures (carousel/picture-vision.ts) is one more model call: off by default in tests, on where tested
  process.env.CAROUSEL_IMAGE_CHECK ??= "0";
}

export async function resetDb() {
  await migrate(db(), { migrationsFolder: "./drizzle" });
  await db().execute(sql`truncate team_invites, gsc_sites, gsc_query_daily, gsc_page_daily, gsc_site_daily, kw_demand_cache, kw_api_usage, contacts, conversations, messages, deals, orders, payments, quotes, passes, price_items, settings, tasks, activities, reply_templates, campaigns, automations, webhook_events, posts, post_series, post_events, assets, asset_speech, media_insights, account_daily, ad_insights_daily, bookings, hypotheses, content_ideas, reports, telegram_sessions, ig_account, brand, users, task_checklist_items, task_templates, comments, attachments, audit_log, subscriptions, notifications, domain_events, approvals, ai_proposals, automation_rules, automation_runs, ai_runs, agent_settings, ai_config, metric_daily, goals, lab_bindings, lab_items, lab_measurements, lab_reports, client_links, rate_limits, user_totp, user_backup_codes, feedback, consent_records, waivers, post_versions, post_slide_signals, design_lessons, brand_fonts, plan_runs, knowledge_entries, catalog_sources, catalog_items, product_research, trend_cards, manual_trends, viral_videos, library_tags, post_tags, post_favorites, social_connections, publication_deliveries, ads_ad_daily, ads_activity, ads_analysis_runs, ads_lessons, ads_backtests, seo_audit_runs, remix_projects, remix_variants, api_tokens, video_projects, video_versions, brand_photos, invoices, invoice_lines, invoice_counters, expenses, payment_links, payment_events, data_requests, retention_reports, erasure_ledger, bank_statements, bank_lines, bank_profiles, month_closes, material_items, material_usages, material_collections, material_collection_items, material_source_files, material_consents, integration_credentials, marketing_targets, ad_accounts, ad_binding_rules, ads_objects, ads_stats_daily, ads_breakdowns_daily, ads_api_usage, fx_daily, marketing_cards, marketing_card_suppressions, marketing_rule_params, marketing_tracking_confirmations, marketing_manual_spend, lead_how_found, marketing_money_settings, marketing_lint_acks, marketing_notify_prefs, ads_search_terms_daily, ads_keyword_daily, ads_negatives, google_recommendations, landing_pages, kw_keywords, kw_metrics_monthly, kw_negative_lists, kw_negative_items, kw_positions_daily, ads_actions, ads_intended_state, marketing_weekly_reports, ad_material_matches, creative_concepts, ad_creative_links, creative_tags, competitors, competitor_domains, competitor_pages, serp_snapshots, serp_items, auction_insights_imports, auction_insights_rows, ad_library_items, competitor_events, competitor_digests, competitor_settings, serp_provider_registry, ads_stats_hourly, site_hits, ads_alerts, ads_protection_settings, ads_whitelists, ads_ip_exclusions, ads_stop_events, tracking_sites, touchpoints, visitor_links, lead_attribution, meta_leads, conversion_events, conversion_deliveries, conversion_destinations, ads_ad_daily_actions, ads_spend_recon, call_events, ad_creative_drafts, marketing_analyses, marketing_insight_items, external_refs, source_archive, deal_stage_history, companies, contact_companies, custom_field_defs, sensitive_values, deal_product_rows, polar_client_cards, certificates, polar_staff, polar_directory, altegio_import_runs, ads_launches, ads_office_reports, idea_analysis, idea_outcomes, idea_leaders, music_tracks, montage_runs, estimates, estimate_learning, estimate_catalog, estimate_rules, estimate_formulas, estimate_golden, estimate_method_requests, supplier_accounts, supplier_products, supplier_price_cache, supplier_price_watch, supplier_price_changes, inbox_leads, unrouted_messages, channel_accounts, wa_templates, ai_reply_drafts, ai_reply_feedback restart identity cascade`);
  // 0055: настройки «Распределения» засеяны миграцией — возвращаем значения по умолчанию
  await db().execute(sql`update inbox_routing set reminder_min = 15, escalation_min = 30, auto_reply_on = true, auto_lead = true, skip_off_shift = true, auto_accept = false, ai_reply_mode = 'approval', ai_reply_forced_at = null`);
  (await import("@/lib/crm/routing")).clearRoutingCache();
  // 0028: встроенные воронки панели (из миграции) остаются, перенесённые — удаляются
  await db().execute(sql`delete from pipeline_stages where pipeline_id in (select id from pipelines where source <> 'system')`);
  await db().execute(sql`delete from pipelines where source <> 'system'`);
}
