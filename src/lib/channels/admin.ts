/**
 * «Настройки → Каналы» (owner): connect a WhatsApp number (the owner pastes the provider key himself — no Embedded Signup yet), pick
 * pages / Instagram accounts found by «Войти через Meta», «Тест» (read calls only: token, number, webhook subscription — nothing is
 * sent to anybody), default service, «Пока в Битриксе», off. Every secret goes only into `integration_credentials` (encrypted).
 */
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { env } from "../env";
import type { Business } from "../db/schema";
import type { ChannelAccount, ChannelAccountStatus, ChannelKind, WaProvider } from "../db/schema/channels";
import { UserError, NotFound } from "../crm/errors";
import type { Actor } from "../mutate";
import { accountToken, getAccountById, setAccountHealth, syncAccountsFromEnv, listAccounts, SERVICES } from "./accounts";
import { D360_BASE, waCheck, waConnOf } from "./whatsapp";
import { callJson, ProviderError } from "./http";

const A = () => schema.channelAccounts;
/** A 360dialog number whose Phone number ID is not known yet: `pending:<digits of the number>` until its first webhook. */
export const PENDING_PREFIX = "pending:";
const graph = () => `https://graph.facebook.com/${env().META_GRAPH_VERSION}`;
const app = () => env().APP_URL.replace(/\/$/, "");

/** Where each provider must deliver webhooks (shown to the owner, checked by «Тест»). */
export const webhookUrl = (kind: "meta" | "wa360") => `${app()}/api/webhooks/${kind}`;

export type ConnectWhatsAppInput = { business: Business; provider: WaProvider; phoneId: string; wabaId?: string | null; key: string; display?: string | null; actor: Actor };

/**
 * Save a WhatsApp number: the key encrypted in `integration_credentials` (provider `whatsapp`), the number in `channel_accounts`, then
 * «Тест» at once. 360dialog: the webhook of the key is pointed to the panel (a configuration call of the provider, not a message).
 */
export async function connectWhatsApp(i: ConnectWhatsAppInput): Promise<{ account: ChannelAccount; test: TestResult }> {
  const key = i.key.trim();
  const digits = (i.display ?? "").replace(/\D/g, "");
  // 360dialog: the Phone number ID may be unknown to the owner — the number is enough, the id is learnt from the first webhook
  const phoneId = i.phoneId.trim() || (i.provider === "360dialog" && digits.length >= 8 ? `${PENDING_PREFIX}${digits}` : "");
  if (!phoneId || (!phoneId.startsWith(PENDING_PREFIX) && !/^\d{6,20}$/.test(phoneId))) throw new UserError(i.provider === "360dialog" ? "Укажите номер телефона (с кодом страны) или Phone number ID." : "Phone number ID — это только цифры (WhatsApp Manager → номер → Phone number ID).", 422);
  if (i.provider === "meta" && i.wabaId && !/^\d{6,20}$/.test(i.wabaId.trim())) throw new UserError("WhatsApp Business Account ID — только цифры.", 422);
  if (key.length < 16 || /\s/.test(key)) throw new UserError("Ключ слишком короткий или с пробелами: скопируйте его целиком.", 422);
  const { saveCredential, revokeCredential } = await import("../integrations/credentials");
  const [existing] = await db().select().from(A()).where(and(eq(A().channel, "whatsapp"), eq(A().externalId, phoneId)));
  if (existing && existing.business !== i.business) throw new UserError("Этот номер уже подключён к другому предприятию: сначала отключите его там.", 409);
  const cred = await saveCredential({
    provider: "whatsapp", business: i.business, label: `WhatsApp ${i.display ?? phoneId}`, authMode: i.provider === "meta" ? "system_user_token" : "api_login",
    secret: key, meta: { provider: i.provider, phoneId }, status: "active", actor: i.actor,
  });
  const values = {
    channel: "whatsapp" as const, business: i.business, externalId: phoneId, display: i.display?.trim() || existing?.display || "", provider: i.provider,
    credentialId: cred.id, connectionId: null, status: "attention" as const, inBitrix: false, source: "panel",
    meta: { ...(existing?.meta ?? {}), wabaId: i.wabaId?.trim() || null }, lastError: null, updatedAt: new Date(),
  };
  const [row] = existing
    ? await db().update(A()).set(values).where(eq(A().id, existing.id)).returning()
    : await db().insert(A()).values(values).returning();
  if (existing?.credentialId && existing.credentialId !== cred.id) await revokeCredential(existing.credentialId, i.actor).catch(() => undefined);
  if (i.provider === "360dialog") await point360Webhook(key).catch((e) => setAccountHealth(row.id, { lastError: `Вебхук 360dialog не настроен: ${(e as Error).message}` }));
  const test = await testAccount(row.id);
  return { account: (await getAccountById(row.id))!, test };
}

/** 360dialog: deliver this key's webhooks to the panel (`/api/webhooks/wa360?key=…`). */
async function point360Webhook(key: string) {
  const k = env().WEBHOOK_KEY;
  if (!k) throw new Error("на сервере не задан WEBHOOK_KEY");
  await callJson(`${D360_BASE}/v1/configs/webhook`, {
    method: "POST", headers: { "D360-API-KEY": key, "Content-Type": "application/json" }, secrets: [key, k],
    body: JSON.stringify({ url: `${webhookUrl("wa360")}?key=${encodeURIComponent(k)}` }),
  });
}

export type TestResult = { ok: boolean; status: ChannelAccountStatus; message: string };

/** «Тест»: read calls only. Updates the status of the card (connected / attention) and the last error. */
export async function testAccount(id: string): Promise<TestResult> {
  const a = await getAccountById(id);
  if (!a) throw new NotFound("Канал не найден");
  let ok = false, message = "";
  try {
    switch (a.channel) {
      case "whatsapp": {
        const c = await waConnOf({ ...a, status: a.status === "off" ? "attention" : a.status });
        if (!c) { message = "Нет ключа: подключите номер (вставьте ключ провайдера)."; break; }
        const r = await waCheck(c, webhookUrl(c.provider === "360dialog" ? "wa360" : "meta"));
        ok = r.ok;
        if (r.ok) message = `Номер отвечает${r.display ? `: ${r.display}` : ""}${r.verifiedName ? ` · ${r.verifiedName}` : ""}${r.webhookOk === null ? ". Подписку вебхуков проверим, когда укажете WhatsApp Business Account ID." : ", вебхуки подписаны."}`;
        else message = r.problem === "token" ? "Ключ не подошёл: вставьте его заново." : r.problem === "webhook" ? (c.provider === "360dialog" ? "Вебхук 360dialog смотрит не на панель: нажмите «Подключить» ещё раз." : "Приложение не подписано на вебхуки этого WhatsApp-аккаунта (subscribed_apps).") : `Провайдер ответил ошибкой: ${r.problem}`;
        await setAccountHealth(a.id, { meta: { verifiedName: r.verifiedName ?? a.meta.verifiedName ?? null, qualityRating: r.qualityRating ?? null, webhookOk: r.webhookOk }, ...(r.display && !a.display ? {} : {}) });
        if (r.display && !a.display) await db().update(A()).set({ display: r.display }).where(eq(A().id, a.id));
        break;
      }
      case "messenger":
      case "instagram": {
        const token = await accountToken(a).catch(() => null);
        if (!token) { message = a.channel === "messenger" ? "Нет доступа к странице: войдите через Meta." : "Нет доступа к Instagram: войдите через Meta."; break; }
        if (a.connectionId) {
          const s = await callJson<{ data?: { subscribed_fields?: string[] }[] }>(`${graph()}/me/subscribed_apps`, { headers: { Authorization: `Bearer ${token}` }, secrets: [token] });
          const fields = s.data?.flatMap((x) => x.subscribed_fields ?? []) ?? [];
          ok = fields.includes("messages");
          message = ok ? "Страница подписана на сообщения: всё приходит сюда." : "Страница не подписана на сообщения: выберите её в «Каналах» ещё раз.";
        } else {
          const me = await callJson<{ username?: string }>(`https://graph.instagram.com/${env().META_GRAPH_VERSION}/me?fields=user_id,username`, { headers: { Authorization: `Bearer ${token}` }, secrets: [token] });
          ok = true;
          message = `Доступ к Instagram есть${me.username ? `: @${me.username}` : ""}.`;
        }
        break;
      }
      case "telegram": {
        const token = await accountToken(a);
        if (!token) { message = "Бот не задан на сервере."; break; }
        const d = await callJson<{ result?: { url?: string; last_error_message?: string } }>(`https://api.telegram.org/bot${token}/getWebhookInfo`, { secrets: [token] });
        const want = `${app()}/api/webhooks/tg-${a.business}`;
        ok = d.result?.url === want;
        message = ok ? "Бот на связи, сообщения приходят сюда." : `Бот присылает сообщения не сюда${d.result?.last_error_message ? ` (${d.result.last_error_message})` : ""}.`;
        break;
      }
      case "email": {
        const { activeMailboxRows, checkMailbox } = await import("../mail/creds");
        const box = (await activeMailboxRows(a.business)).find((b) => (b.meta as { address?: string }).address === a.externalId);
        if (box) { const r = await checkMailbox(box.id); ok = r.ok; message = r.message; }
        else { ok = Boolean(env().POSTMARK_TOKEN); message = ok ? "Письма приходят через Postmark." : "Почта не подключена."; }
        break;
      }
      default:
        ok = a.status !== "off";
        message = ok ? "Подключено." : "Отключено.";
    }
  } catch (e) {
    ok = false;
    message = e instanceof ProviderError && (e.status === 401 || e.code === 190) ? "Доступ отозван или истёк: подключите заново." : `Проверка не прошла: ${(e as Error).message.slice(0, 200)}`;
  }
  const status: ChannelAccountStatus = a.status === "off" ? "off" : ok ? "connected" : "attention";
  await setAccountHealth(a.id, { status, lastError: ok ? null : message });
  return { ok, status, message };
}

// ------------------------------------------------------------------ Meta pages / Instagram accounts (after «Войти через Meta»)

export type MetaCandidate = { connectionId: string; channel: "messenger" | "instagram"; business: Business; name: string; externalId: string; canMessage: boolean; usedBy: string | null };

/** Pages (Messenger) and Instagram accounts the owner's Meta login found, with whether they may answer messages. */
export async function metaCandidates(): Promise<MetaCandidate[]> {
  const S = schema.socialConnections;
  const rows = await db().select().from(S).where(and(inArray(S.channel, ["facebook", "instagram"]), ne(S.status, "revoked"), isNull(S.revokedAt)));
  const used = await db().select({ id: A().id, connectionId: A().connectionId, channel: A().channel }).from(A()).where(sql`${A().connectionId} is not null`);
  return rows.filter((r) => r.tokenCipher).map((r) => {
    const channel = r.channel === "facebook" ? "messenger" as const : "instagram" as const;
    const need = channel === "messenger" ? "pages_messaging" : "instagram_manage_messages";
    return {
      connectionId: r.id, channel, business: r.business, name: r.username ?? r.externalId, externalId: r.externalId,
      canMessage: r.scopes.includes(need), usedBy: used.find((u) => u.connectionId === r.id && u.channel === channel)?.id ?? null,
    };
  });
}

/** Use a found page / Instagram account for the inbox of a business. Messenger pages are subscribed to the message webhooks. */
export async function useMetaAccount(p: { connectionId: string; channel: "messenger" | "instagram"; business: Business }): Promise<{ account: ChannelAccount; test: TestResult }> {
  const [c] = await db().select().from(schema.socialConnections).where(eq(schema.socialConnections.id, p.connectionId));
  if (!c || c.status === "revoked" || !c.tokenCipher) throw new NotFound("Подключение Meta не найдено: войдите через Meta ещё раз.");
  if ((p.channel === "messenger") !== (c.channel === "facebook")) throw new UserError("Это не тот вид аккаунта.", 422);
  const [existing] = await db().select().from(A()).where(and(eq(A().channel, p.channel), eq(A().externalId, c.externalId)));
  const values = {
    channel: p.channel as ChannelKind, business: p.business, externalId: c.externalId, display: p.channel === "instagram" && c.username ? `@${c.username.replace(/^@/, "")}` : c.username ?? c.externalId,
    connectionId: c.id, credentialId: null, status: "attention" as const, inBitrix: false, source: "panel", lastError: null, updatedAt: new Date(),
  };
  const [row] = existing ? await db().update(A()).set(values).where(eq(A().id, existing.id)).returning() : await db().insert(A()).values(values).returning();
  // subscribe the page to the message webhooks (configuration of the page; nobody gets a message)
  try {
    const { tokenOf } = await import("../content/publish/connections");
    const token = tokenOf(c);
    await callJson(`${graph()}/me/subscribed_apps?subscribed_fields=${encodeURIComponent("messages,messaging_postbacks,message_echoes,leadgen")}`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, secrets: [token] });
  } catch (e) {
    await setAccountHealth(row.id, { lastError: `Подписка страницы не удалась: ${(e as Error).message.slice(0, 200)}` });
  }
  const test = await testAccount(row.id);
  return { account: (await getAccountById(row.id))!, test };
}

// ------------------------------------------------------------------ small changes of a card

export async function updateAccount(id: string, patch: { defaultService?: string | null; inBitrix?: boolean; off?: boolean; humanAgent?: boolean }): Promise<ChannelAccount> {
  const a = await getAccountById(id);
  if (!a) throw new NotFound("Канал не найден");
  if (patch.defaultService && !SERVICES[a.business].includes(patch.defaultService)) throw new UserError("Такого сервиса нет у этого предприятия.", 422);
  const [row] = await db().update(A()).set({
    ...(patch.defaultService !== undefined ? { defaultService: patch.defaultService } : {}),
    ...(patch.inBitrix !== undefined ? { inBitrix: patch.inBitrix } : {}),
    ...(patch.off !== undefined ? { status: patch.off ? "off" as const : "attention" as const } : {}),
    ...(patch.humanAgent !== undefined ? { meta: { ...a.meta, humanAgent: patch.humanAgent } } : {}),
    updatedAt: new Date(),
  }).where(eq(A().id, id)).returning();
  return row;
}

// ------------------------------------------------------------------ cards of the page (Channels artboard)

export type ChannelCard = {
  key: string; channel: ChannelKind; businesses: Business[]; accountId: string | null; display: string;
  status: ChannelAccountStatus | "bitrix"; inBitrix: boolean; defaultService: string | null; services: string[];
  lastAt: string | null; note: string | null; error: string | null; provider: WaProvider | null;
  connect: "whatsapp" | "meta" | "mail" | null; canTest: boolean; humanAgent?: boolean;
};

/** Every card of «Каналы»: WhatsApp per business, Gmail per business, Instagram per business, Messenger, Telegram, forms, lead forms. */
export async function channelCards(): Promise<ChannelCard[]> {
  await syncAccountsFromEnv().catch((e) => console.error("[channels] env sync", (e as Error).message));
  const rows = await listAccounts();
  const bitrixLive = await db().select({ n: sql<number>`count(*)::int` }).from(schema.externalRefs).where(eq(schema.externalRefs.system, "bitrix")).then((r) => (r[0]?.n ?? 0) > 0).catch(() => false);
  const last = await lastInbound();
  const out: ChannelCard[] = [];
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  const fromRow = (r: ChannelAccount, connect: ChannelCard["connect"]): ChannelCard => ({
    key: r.id, channel: r.channel, businesses: [r.business], accountId: r.id, display: r.display || r.externalId,
    status: r.inBitrix ? "bitrix" : r.status, inBitrix: r.inBitrix, defaultService: r.defaultService, services: SERVICES[r.business],
    lastAt: iso(r.lastInboundAt) ?? last[`${r.channel === "lead_ads" ? "meta_lead" : r.channel}:${r.business}`] ?? null,
    note: null, error: r.lastError, provider: r.provider, connect, canTest: r.status !== "off", humanAgent: r.meta?.humanAgent,
  });
  const empty = (channel: ChannelKind, business: Business[], connect: ChannelCard["connect"], messaging: boolean): ChannelCard => ({
    key: `${channel}:${business.join(",")}`, channel, businesses: business, accountId: null, display: "",
    status: messaging && bitrixLive ? "bitrix" : "off", inBitrix: messaging && bitrixLive, defaultService: null, services: business.length === 1 ? SERVICES[business[0]] : [],
    lastAt: null, note: null, error: null, provider: null, connect, canTest: false,
  });
  for (const b of ["homestory", "polar"] as const) {
    const wa = rows.filter((r) => r.channel === "whatsapp" && r.business === b);
    out.push(...(wa.length ? wa.map((r) => fromRow(r, "whatsapp")) : [empty("whatsapp", [b], "whatsapp", true)]));
  }
  // Gmail: the connected boxes (Settings → Почта); a business without a box gets a «Подключить» card
  const { listMailboxes } = await import("../mail/creds");
  const boxes = await listMailboxes().catch(() => []);
  for (const b of ["homestory", "polar"] as const) {
    const mine = boxes.filter((x) => x.business === b);
    if (mine.length) for (const x of mine) out.push({ ...empty("email", [b], "mail", false), key: `mail:${x.id}`, display: x.address, status: x.status === "active" && x.health !== "broken" ? "connected" : "attention", lastAt: x.lastPollAt ?? last[`email:${b}`] ?? null, error: x.lastError ?? null, services: SERVICES[b] });
    else out.push(empty("email", [b], "mail", false));
  }
  for (const b of ["homestory", "polar"] as const) {
    const ig = rows.filter((r) => r.channel === "instagram" && r.business === b);
    out.push(...(ig.length ? ig.map((r) => fromRow(r, "meta")) : [empty("instagram", [b], "meta", true)]));
  }
  const msgr = rows.filter((r) => r.channel === "messenger");
  out.push(...(msgr.length ? msgr.map((r) => fromRow(r, "meta")) : [empty("messenger", ["homestory", "polar"], "meta", true)]));
  out.push(...rows.filter((r) => r.channel === "telegram").map((r) => fromRow(r, null)));
  const sites = await db().select({ business: schema.trackingSites.business, domain: schema.trackingSites.domain }).from(schema.trackingSites).catch(() => []);
  out.push({ ...empty("form", [...new Set(sites.map((s) => s.business))] as Business[], null, false), display: sites.map((s) => s.domain).join(" · "), status: sites.length ? "connected" : "off", lastAt: last["web:homestory"] ?? last["web:polar"] ?? null });
  const leads = rows.filter((r) => r.channel === "lead_ads");
  out.push({ ...empty("lead_ads", [...new Set(leads.map((r) => r.business))], null, false), display: "", status: leads.length ? "connected" : "off", lastAt: last["meta_lead:homestory"] ?? last["meta_lead:polar"] ?? null, accountId: leads[0]?.id ?? null, canTest: false });
  return out;
}

/** The last inbound message per channel and business (cards of env accounts and channels without rows). */
async function lastInbound(): Promise<Record<string, string>> {
  const cv = schema.conversations;
  const rows = await db().select({ channel: cv.channel, business: cv.business, at: sql<Date>`max(${cv.lastMessageAt})` }).from(cv).groupBy(cv.channel, cv.business).orderBy(desc(sql`max(${cv.lastMessageAt})`));
  const out: Record<string, string> = {};
  for (const r of rows) if (r.at) out[`${r.channel}:${r.business}`] = new Date(r.at).toISOString();
  return out;
}
