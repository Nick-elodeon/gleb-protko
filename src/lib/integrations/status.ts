/**
 * ОДИН источник статуса «подключено» (Настройки, Подключения маркетинга, блок «Настройка» на «Сегодня», «Аналитика»).
 * Раньше каждый экран считал по-своему: Настройки — по записям кабинетов, Подключения — по ключу, «Сегодня» — по ключу и данным.
 * Теперь «подключено» значит: есть рабочий доступ (ключ в базе или в настройках сервера). Запись кабинета без ключа — не подключение.
 * Три состояния рекламы: «off» не подключено, «read» подключено только чтение (Meta) / данные приходят отчётом (Google), «full» полный доступ.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { env, integrationStatus } from "@/lib/env";
import { aiReady } from "@/lib/ai";
import { adScope, adsTotals } from "@/lib/ads/repo";
import { ymd } from "@/lib/time";
import { altegioConfigured } from "@/lib/altegio/creds";
import { anyMailboxReady } from "@/lib/mail/creds";

export type AdsLinkState = "off" | "read" | "full";
export type ConnectionFacts = {
  ai: boolean; telegram: boolean; twofa: boolean; instagram: boolean;
  /** Meta: «full» — есть право менять рекламу, «read» — только чтение. */
  meta: AdsLinkState;
  /** Google: «full» — ключ API, «read» — расход приходит отчётом из кабинета. */
  google: AdsLinkState;
  altegio: boolean; email: boolean;
};

export const isLinked = (s: AdsLinkState) => s !== "off";

/** Чистая часть: состояние Meta по фактам (ключ в базе, право менять, ключ в настройках сервера). */
export function metaState(f: { credential: boolean; write: boolean; env: boolean }): AdsLinkState {
  if (f.credential) return f.write ? "full" : "read";
  return f.env ? "read" : "off";
}
/** Чистая часть: состояние Google (ключ API, либо приходят данные отчётом). */
export function googleState(f: { api: boolean; data: boolean }): AdsLinkState {
  return f.api ? "full" : f.data ? "read" : "off";
}

export async function loadConnectionFacts(s: Session, now = new Date()): Promise<ConnectionFacts> {
  const [ai, [u], [totp], ig, creds, googleData, altegio, mailbox] = await Promise.all([
    aiReady().catch(() => false),
    db().select({ chat: schema.users.telegramChatId }).from(schema.users).where(eq(schema.users.id, s.userId)),
    db().select({ at: schema.userTotp.enabledAt }).from(schema.userTotp).where(and(eq(schema.userTotp.userId, s.userId), isNotNull(schema.userTotp.enabledAt))),
    db().select({ id: schema.socialConnections.id }).from(schema.socialConnections).where(and(eq(schema.socialConnections.channel, "instagram"), eq(schema.socialConnections.status, "active"))).limit(1),
    db().select({ provider: schema.integrationCredentials.provider, scopes: schema.integrationCredentials.scopes }).from(schema.integrationCredentials)
      .where(and(inArray(schema.integrationCredentials.provider, ["meta_ads", "google_ads"]), eq(schema.integrationCredentials.status, "active"))),
    adsTotals(adScope(s), "2000-01-01", ymd(now), "google").then((t) => t.spendCents > 0 || t.impressions > 0).catch(() => false),
    altegioConfigured(),
    anyMailboxReady(),
  ]);
  const e = env();
  const st = integrationStatus();
  const meta = creds.filter((c) => c.provider === "meta_ads");
  return {
    ai, telegram: !!u?.chat, twofa: !!totp,
    instagram: ig.length > 0 || !!(e.IG_USER_ID && e.IG_ACCESS_TOKEN),
    meta: metaState({ credential: meta.length > 0, write: meta.some((c) => c.scopes.includes("ads_management")), env: st.metaAds }),
    google: googleState({ api: creds.some((c) => c.provider === "google_ads"), data: googleData }),
    // почта: рабочий подключённый ящик (Gmail / Google Workspace) ИЛИ Postmark на сервере
    altegio, email: mailbox || st.email,
  };
}
