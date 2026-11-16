/**
 * Wave 5 package V «Видео»: server side of the browser video editor (SOCIAL-ASSIST-PORT §2.4, §9.6).
 * The footage itself never reaches these tables: the source file stays in the browser (IndexedDB), only the montage
 * document (words, cuts, captions, plaques, style) is stored, as numbered versions. The exported MP4 is an `assets` row.
 * Migration: drizzle/0012_video.sql. Owner of this file: package V.
 */
import { pgTable, uuid, text, integer, jsonb, real, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const VIDEO_PROJECT_STATUSES = ["draft", "ready", "archived"] as const;
export type VideoProjectStatus = (typeof VIDEO_PROJECT_STATUSES)[number];
export const VIDEO_VERSION_SOURCES = ["edit", "transcript", "cleanup", "ai_plan", "template", "revert", "import"] as const;
export type VideoVersionSource = (typeof VIDEO_VERSION_SOURCES)[number];

export const videoProjects = pgTable("video_projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  title: text("title").notNull().default(""),
  status: text("status").$type<VideoProjectStatus>().notNull().default("draft"),
  /** Reels post this video is for (`posts.id`); set by «Привязать к посту». */
  postId: uuid("post_id"),
  /** Name / size / duration of the source as the person opened it: to recognise the same file after a reload. */
  sourceName: text("source_name"),
  sourceBytes: integer("source_bytes"),
  durationSec: real("duration_sec"),
  speechLanguage: text("speech_language"),
  currentVersion: integer("current_version").notNull().default(0),
  /** Version that the last export was made from; export is «устарел» when it differs from `current_version`. */
  exportedVersion: integer("exported_version"),
  exportAssetId: uuid("export_asset_id"),
  exportedAt: ts("exported_at"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("video_projects_business_idx").on(t.business, t.updatedAt), index("video_projects_post_idx").on(t.postId)]);
export type VideoProject = typeof videoProjects.$inferSelect;

export const videoVersions = pgTable("video_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull(),
  version: integer("version").notNull(),
  /** `MontageDoc` (src/lib/video-editor/doc.ts). */
  doc: jsonb("doc").$type<Record<string, unknown>>().notNull(),
  source: text("source").$type<VideoVersionSource>().notNull().default("edit"),
  note: text("note"),
  /** ai_runs.id of the montage plan / transcription behind this version, if any. */
  aiRunId: uuid("ai_run_id"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("video_versions_project_version_idx").on(t.projectId, t.version)]);
export type VideoVersion = typeof videoVersions.$inferSelect;

export const VIDEO_TABLES = ["video_projects", "video_versions"] as const;
