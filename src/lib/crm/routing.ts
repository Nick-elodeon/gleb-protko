/**
 * Распределение входящих (16.12): какой бизнес у номера / аккаунта, рабочие часы и минуты первого ответа бизнеса.
 *
 * `resolveBusinessForAccount(channel, accountId)` — единственное место, где номер WhatsApp / id Instagram / страница превращается
 * в бизнес. Сначала таблица `channel_accounts` (её строит агент «media»; пока её нет — шаг пропускается), затем прежняя
 * привязка из переменных окружения. null — «Не распределено»: сообщение не теряется, оно ждёт владельца в очереди.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, InboxRouting, WeekHours } from "../db/schema";
import { env } from "../env";

export type RoutingChannel = "whatsapp" | "instagram" | "messenger" | "facebook" | "email" | "telegram" | (string & {});

/** Таблица каналов агента «media»: `channel_accounts(channel, account_id, business)`. Пока её нет — null без ошибки. */
let tableSeen: { at: number; ok: boolean } | null = null;
async function hasChannelAccounts(): Promise<boolean> {
  if (tableSeen && Date.now() - tableSeen.at < 60_000) return tableSeen.ok;
  const rows = (await db().execute(sql`select to_regclass('public.channel_accounts') is not null as ok`)) as unknown as { ok: boolean }[];
  tableSeen = { at: Date.now(), ok: Boolean(rows[0]?.ok) };
  return tableSeen.ok;
}

async function fromChannelAccounts(channel: string, accountId: string): Promise<Business | null | undefined> {
  if (!accountId || !(await hasChannelAccounts())) return undefined;
  try {
    const rows = (await db().execute(sql`select business::text as business from channel_accounts
      where channel::text = ${channel} and account_id = ${accountId} limit 1`)) as unknown as { business: string | null }[];
    const b = rows[0]?.business;
    return b === "polar" || b === "homestory" ? b : rows.length ? null : undefined;
  } catch {
    return undefined; // таблицы ещё нет (или другая схема): прежняя привязка из окружения
  }
}

function fromEnv(channel: string, accountId: string): Business | null {
  const e = env();
  if (!accountId) return null;
  if (channel === "whatsapp") return accountId === e.WHATSAPP_PHONE_ID_HOMESTORY ? "homestory" : accountId === e.WHATSAPP_PHONE_ID_POLAR ? "polar" : null;
  if (channel === "instagram") return accountId === e.IG_INBOX_ID_HOMESTORY ? "homestory" : accountId === e.IG_INBOX_ID_POLAR ? "polar" : null;
  if (channel === "messenger" || channel === "facebook") return accountId === e.META_PAGE_ID_HOMESTORY ? "homestory" : accountId === e.META_PAGE_ID_POLAR ? "polar" : null;
  return null;
}

/** Бизнес номера / аккаунта канала или null («Не распределено»). */
export async function resolveBusinessForAccount(channel: RoutingChannel, accountId: string): Promise<Business | null> {
  const t = await fromChannelAccounts(channel, accountId);
  if (t !== undefined) return t;
  return fromEnv(channel, accountId);
}

// ------------------------------------------------------------------ настройки распределения

export const DEFAULT_HOURS: Record<Business, WeekHours> = {
  homestory: {
    "1": { from: "09:00", to: "18:00" }, "2": { from: "09:00", to: "18:00" }, "3": { from: "09:00", to: "18:00" }, "4": { from: "09:00", to: "18:00" },
    "5": { from: "09:00", to: "18:00" }, "6": { from: "10:00", to: "14:00" }, "7": null,
  },
  polar: Object.fromEntries(["1", "2", "3", "4", "5", "6", "7"].map((d) => [d, { from: "08:00", to: "22:00" }])) as WeekHours,
};

export type RoutingSettings = Omit<InboxRouting, "updatedAt" | "updatedBy">;

export function defaultRouting(business: Business): RoutingSettings {
  return {
    business, hours: DEFAULT_HOURS[business], reminderMin: 15, escalationMin: 30, autoReplyOn: true, autoReply: { ru: "", lv: "" },
    autoLead: true, skipOffShift: true, autoAccept: false,
  };
}

const cache = new Map<Business, { at: number; v: RoutingSettings }>();
export const clearRoutingCache = () => cache.clear();

/** Настройки бизнеса (кэш 30 с). Нет строки — значения по умолчанию из решения владельца. */
export async function routingSettings(business: Business): Promise<RoutingSettings> {
  const hit = cache.get(business);
  if (hit && Date.now() - hit.at < 30_000) return hit.v;
  const [row] = await db().select().from(schema.inboxRouting).where(eq(schema.inboxRouting.business, business));
  const v: RoutingSettings = row ? { ...defaultRouting(business), ...row } : defaultRouting(business);
  cache.set(business, { at: Date.now(), v });
  return v;
}

export async function saveRoutingSettings(business: Business, patch: Partial<Omit<RoutingSettings, "business">>, userId: string | null): Promise<RoutingSettings> {
  const cur = await routingSettings(business);
  const next = { ...cur, ...patch, business };
  await db().insert(schema.inboxRouting).values({ ...next, updatedBy: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.inboxRouting.business, set: { ...patch, updatedBy: userId, updatedAt: new Date() } });
  cache.delete(business);
  return routingSettings(business);
}
