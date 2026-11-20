/**
 * Блок «Настройка · K из 8» (03-spec §4.6): состояние восьми подключений для владельца. Только чтение, секретов не читает.
 * Шаги в консолях Meta/Google делает исполнитель; здесь владелец видит, что дальше и какая кнопка.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { env } from "@/lib/env";
import { aiReady } from "@/lib/ai";
import { adScope, adsTotals } from "@/lib/ads/repo";
import { loadCapabilities } from "@/lib/decisions/access";
import { ymd } from "@/lib/time";

export type SetupStatus = "done" | "todo" | "partial" | "check";
export type SetupRow = {
  key: "ai" | "telegram" | "twofa" | "instagram" | "meta" | "google" | "altegio" | "whatsapp";
  title: string;
  gives: string;
  status: SetupStatus;
  note?: string;
  action?: { label: string; href: string };
};

const SETTINGS = "/settings#integrations";

/** Pure: rows from facts (tested without a database). */
export function setupRows(f: {
  ai: boolean; telegram: boolean; twofa: boolean; instagram: boolean;
  metaActive: boolean; metaWrite: boolean; googleApi: boolean; googleData: boolean; altegio: boolean; whatsapp: boolean;
}): SetupRow[] {
  return [
    { key: "ai", title: "ИИ подключён", gives: "предложения «Да/Нет» вместо цифр", status: f.ai ? "done" : "todo", ...(f.ai ? {} : { action: { label: "Подключить", href: "/autopilot/ai" } }) },
    { key: "telegram", title: "Telegram привязан", gives: "решения и фото с телефона", status: f.telegram ? "done" : "todo", ...(f.telegram ? {} : { action: { label: "Привязать", href: "/settings#telegram" } }) },
    { key: "twofa", title: "Вход с кодом (2FA)", gives: "защита денег и анкет", status: f.twofa ? "done" : "todo", ...(f.twofa ? {} : { action: { label: "Включить: 2 минуты", href: "/settings#security" } }) },
    { key: "instagram", title: "Instagram: публикация", gives: "посты выходят сами", status: f.instagram ? "done" : "todo", ...(f.instagram ? {} : { action: { label: "Подключить", href: SETTINGS } }) },
    {
      key: "meta", title: "Реклама Meta", gives: "расход и заявки каждый день",
      status: f.metaActive && f.metaWrite ? "done" : f.metaActive ? "partial" : "todo",
      ...(f.metaActive && !f.metaWrite ? { note: "чтение работает; изменять рекламу: нужно право ads_management", action: { label: "Передать исполнителю", href: SETTINGS } } : {}),
      ...(!f.metaActive ? { action: { label: "Подключить", href: SETTINGS } } : {}),
    },
    {
      key: "google", title: "Реклама Google", gives: "расход и заявки",
      status: f.googleApi ? "done" : f.googleData ? "partial" : "todo",
      ...(f.googleData && !f.googleApi ? { note: "данные из отчёта; API ждёт одобрения Google" } : {}),
      ...(!f.googleData && !f.googleApi ? { action: { label: "Подключить", href: SETTINGS } } : {}),
    },
    { key: "altegio", title: "Записи Polar (Altegio)", gives: "визиты и оплаты", status: f.altegio ? "done" : "todo", ...(f.altegio ? {} : { action: { label: "Подключить", href: SETTINGS } }) },
    // No channel with a sending API exists yet: the replies are sent by hand until WhatsApp Business is connected.
    { key: "whatsapp", title: "Канал ответов клиентам (WhatsApp Business)", gives: "ответы уходят из панели", status: f.whatsapp ? "done" : "todo", ...(f.whatsapp ? {} : { note: "пока отправляете вы", action: { label: "Узнать, что нужно", href: SETTINGS } }) },
  ];
}

export const setupDone = (rows: SetupRow[]) => rows.filter((r) => r.status === "done").length;

export async function loadSetup(s: Session, now = new Date()): Promise<SetupRow[]> {
  const [ai, [u], [totp], ig, creds, google, caps] = await Promise.all([
    aiReady().catch(() => false),
    db().select({ chat: schema.users.telegramChatId }).from(schema.users).where(eq(schema.users.id, s.userId)),
    db().select({ at: schema.userTotp.enabledAt }).from(schema.userTotp).where(and(eq(schema.userTotp.userId, s.userId), isNotNull(schema.userTotp.enabledAt))),
    db().select({ id: schema.socialConnections.id }).from(schema.socialConnections).where(and(eq(schema.socialConnections.channel, "instagram"), eq(schema.socialConnections.status, "active"))).limit(1),
    db().select({ provider: schema.integrationCredentials.provider, scopes: schema.integrationCredentials.scopes }).from(schema.integrationCredentials)
      .where(and(inArray(schema.integrationCredentials.provider, ["meta_ads", "google_ads"]), eq(schema.integrationCredentials.status, "active"))),
    adsTotals(adScope(s), "2000-01-01", ymd(now), "google").then((t) => t.spendCents > 0 || t.impressions > 0).catch(() => false),
    loadCapabilities().catch(() => null),
  ]);
  const e = env();
  const meta = creds.filter((c) => c.provider === "meta_ads");
  return setupRows({
    ai, telegram: !!u?.chat, twofa: !!totp, instagram: ig.length > 0 || !!(e.IG_USER_ID && e.IG_ACCESS_TOKEN),
    metaActive: meta.length > 0, metaWrite: meta.some((c) => c.scopes.includes("ads_management")),
    googleApi: creds.some((c) => c.provider === "google_ads"), googleData: google,
    altegio: !!(e.ALTEGIO_USER_TOKEN && e.ALTEGIO_PARTNER_TOKEN), whatsapp: !!caps?.messageChannel,
  });
}
