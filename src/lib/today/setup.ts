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
import { altegioConfigured } from "@/lib/altegio/creds";
import { t as tl } from "@/i18n";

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
    { key: "ai", title: tl("today.setup.iiPodklyuchen"), gives: tl("today.setup.predlozheniyaDaNetVmesto"), status: f.ai ? "done" : "todo", ...(f.ai ? {} : { action: { label: tl("today.setup.podklyuchit"), href: "/autopilot/ai" } }) },
    { key: "telegram", title: tl("today.setup.telegramPrivyazan"), gives: tl("today.setup.resheniyaIFotoS"), status: f.telegram ? "done" : "todo", ...(f.telegram ? {} : { action: { label: tl("today.setup.privyazat"), href: "/settings#telegram" } }) },
    { key: "instagram", title: tl("today.setup.instagramPublikaciya"), gives: tl("today.setup.postyVyhodyatSami"), status: f.instagram ? "done" : "todo", ...(f.instagram ? {} : { action: { label: tl("today.setup.podklyuchit"), href: SETTINGS } }) },
    {
      key: "meta", title: tl("common.common.reklamaMeta"), gives: tl("today.setup.rashodIZayavkiKazhdyy"),
      status: f.metaActive && f.metaWrite ? "done" : f.metaActive ? "partial" : "todo",
      ...(f.metaActive && !f.metaWrite ? { note: tl("today.setup.chtenieRabotaetIzmenyatReklamu"), action: { label: tl("common.common.peredatIspolnitelyu"), href: SETTINGS } } : {}),
      ...(!f.metaActive ? { action: { label: tl("today.setup.podklyuchit"), href: SETTINGS } } : {}),
    },
    {
      key: "google", title: tl("common.common.reklamaGoogle"), gives: tl("today.setup.rashodIZayavki"),
      status: f.googleApi ? "done" : f.googleData ? "partial" : "todo",
      ...(f.googleData && !f.googleApi ? { note: tl("today.setup.dannyeIzOtchetaApi") } : {}),
      ...(!f.googleData && !f.googleApi ? { action: { label: tl("today.setup.podklyuchit"), href: SETTINGS } } : {}),
    },
    { key: "altegio", title: tl("today.setup.zapisiPolarAltegio"), gives: tl("today.setup.vizityIOplaty"), status: f.altegio ? "done" : "todo", ...(f.altegio ? {} : { action: { label: tl("today.setup.podklyuchit"), href: SETTINGS } }) },
    // No channel with a sending API exists yet: the replies are sent by hand until WhatsApp Business is connected.
    { key: "whatsapp", title: tl("today.setup.kanalOtvetovKlientamWhatsapp"), gives: tl("today.setup.otvetyUhodyatIzPaneli"), status: f.whatsapp ? "done" : "todo", ...(f.whatsapp ? {} : { note: tl("today.setup.pokaOtpravlyaeteVy"), action: { label: tl("today.setup.uznatChtoNuzhno"), href: SETTINGS } }) },
  ];
}

export const setupDone = (rows: SetupRow[]) => rows.filter((r) => r.status === "done").length;

export async function loadSetup(s: Session, now = new Date()): Promise<SetupRow[]> {
  const [ai, [u], [totp], ig, creds, google, caps, altegio] = await Promise.all([
    aiReady().catch(() => false),
    db().select({ chat: schema.users.telegramChatId }).from(schema.users).where(eq(schema.users.id, s.userId)),
    db().select({ at: schema.userTotp.enabledAt }).from(schema.userTotp).where(and(eq(schema.userTotp.userId, s.userId), isNotNull(schema.userTotp.enabledAt))),
    db().select({ id: schema.socialConnections.id }).from(schema.socialConnections).where(and(eq(schema.socialConnections.channel, "instagram"), eq(schema.socialConnections.status, "active"))).limit(1),
    db().select({ provider: schema.integrationCredentials.provider, scopes: schema.integrationCredentials.scopes }).from(schema.integrationCredentials)
      .where(and(inArray(schema.integrationCredentials.provider, ["meta_ads", "google_ads"]), eq(schema.integrationCredentials.status, "active"))),
    adsTotals(adScope(s), "2000-01-01", ymd(now), "google").then((t) => t.spendCents > 0 || t.impressions > 0).catch(() => false),
    loadCapabilities().catch(() => null),
    altegioConfigured(),
  ]);
  const e = env();
  const meta = creds.filter((c) => c.provider === "meta_ads");
  return setupRows({
    ai, telegram: !!u?.chat, twofa: !!totp, instagram: ig.length > 0 || !!(e.IG_USER_ID && e.IG_ACCESS_TOKEN),
    metaActive: meta.length > 0, metaWrite: meta.some((c) => c.scopes.includes("ads_management")),
    googleApi: creds.some((c) => c.provider === "google_ads"), googleData: google,
    altegio, whatsapp: !!caps?.messageChannel,
  });
}
