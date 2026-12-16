/** Команда (0026, волна 3): приглашения по одноразовой ссылке (S15). Сам токен не хранится: только его sha256. */
import { pgTable, uuid, text, boolean, integer, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum, roleEnum } from "./core";

export const INVITE_KINDS = ["join", "reset"] as const;
/** join — новый человек; reset — новая ссылка «Задать пароль» для существующего (вместо временного пароля в мессенджере). */
export type InviteKind = (typeof INVITE_KINDS)[number];

export const teamInvites = pgTable("team_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull(),
  kind: text("kind").$type<InviteKind>().notNull().default("join"),
  /** Для reset: чей пароль задаётся. Для join: кто появился после приёма. */
  userId: uuid("user_id"),
  /** Подсказка имени от владельца; человек может поменять его при приёме. */
  nameHint: text("name_hint").notNull().default(""),
  job: text("job").notNull().default("manager"),
  role: roleEnum("role").notNull().default("manager"),
  businesses: businessEnum("businesses").array().notNull().default(sql`'{polar,homestory}'::business[]`),
  locale: text("locale").notNull().default("ru"),
  canFinance: boolean("can_finance").notNull().default(false),
  canHealth: boolean("can_health").notNull().default(false),
  canExport: boolean("can_export").notNull().default(false),
  canApprove: boolean("can_approve").notNull().default(false),
  approveLimitCents: integer("approve_limit_cents"),
  createdBy: uuid("created_by").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
  acceptedAt: ts("accepted_at"),
  revokedAt: ts("revoked_at"),
  revokedBy: uuid("revoked_by"),
  /** 0058: how the system sends the link: `link` (owner copies it), `email`, `whatsapp`. `contact` — the address / number. */
  channel: text("channel").notNull().default("link"),
  contact: text("contact").notNull().default(""),
  sentAt: ts("sent_at"),
  sendCount: integer("send_count").notNull().default(0),
  sendError: text("send_error"),
  /** 0058: the role preset, the section toggles and the working hours that are applied to the person when the link is accepted. */
  preset: text("preset"),
  sections: jsonb("sections").$type<{ allow: string[]; grant?: string[] } | null>(),
  shift: jsonb("shift").$type<Record<string, unknown> | null>(),
}, (t) => [
  uniqueIndex("team_invites_token_idx").on(t.tokenHash),
  index("team_invites_created_idx").on(t.createdAt),
]);
export type TeamInvite = typeof teamInvites.$inferSelect;
