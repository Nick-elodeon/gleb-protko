import { and, eq, isNull, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getAiStatus } from "@/lib/ai/status";
import type { AiStatusModel } from "./ai-status";
import { issuesFrom } from "./issues";
import type { IntegrationIssue } from "./integration-banner";

/**
 * Данные для шапки. ИИ-статус: `getAiStatus()` (П5, `lib/ai/status`). Ошибка загрузки не должна ронять весь экран: возвращаем «неизвестно» (null), шапка тогда без статуса.
 */
export async function loadAiStatusModel(): Promise<AiStatusModel | null> {
  try {
    const s = await getAiStatus();
    return { connected: s.connected, paused: s.paused, monthlyCents: s.limitCents, spentMonthCents: s.spentCents, usedPercent: s.usedPercent, alertPercent: s.alertPercent };
  } catch { return null; }
}

/** Плашка сбоя интеграции: только активные подключения (отозванные и ожидающие — не сбой). */
export async function loadIntegrationIssues(): Promise<IntegrationIssue[]> {
  try {
    const [creds, social, accRows] = await Promise.all([
      db().select({ provider: schema.integrationCredentials.provider, status: schema.integrationCredentials.status, health: schema.integrationCredentials.health,
        checkedAt: schema.integrationCredentials.healthCheckedAt, expiresAt: schema.integrationCredentials.expiresAt, updatedAt: schema.integrationCredentials.updatedAt })
        .from(schema.integrationCredentials)
        .where(and(isNull(schema.integrationCredentials.revokedAt), or(eq(schema.integrationCredentials.status, "active"), eq(schema.integrationCredentials.status, "broken")))),
      db().select({ channel: schema.socialConnections.channel, health: schema.socialConnections.health, tokenExpiresAt: schema.socialConnections.tokenExpiresAt,
        checkedAt: schema.socialConnections.healthCheckedAt, updatedAt: schema.socialConnections.updatedAt })
        .from(schema.socialConnections)
        .where(and(isNull(schema.socialConnections.revokedAt), eq(schema.socialConnections.status, "active"))),
      db().select({ platform: schema.adAccounts.platform, syncEnabled: schema.adAccounts.syncEnabled, syncState: schema.adAccounts.syncState })
        .from(schema.adAccounts).where(eq(schema.adAccounts.status, "active")),
    ]);
    const accounts = accRows.map((a) => {
      const oks = Object.values(a.syncState ?? {}).filter((x) => x?.ok && x.at).map((x) => Date.parse(x!.at));
      return { platform: a.platform, syncEnabled: a.syncEnabled, lastOkAt: oks.length ? new Date(Math.max(...oks)) : null };
    });
    return issuesFrom(creds, social, new Date(), accounts);
  } catch { return []; }
}
