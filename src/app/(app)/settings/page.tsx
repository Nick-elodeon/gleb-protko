import { desc } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import { env, integrationStatus } from "@/lib/env";
import { aiReady } from "@/lib/ai";
import { getBrand } from "@/lib/posts";
import { getSession } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { RulesForm } from "@/components/settings/rules-form";
import { BrandForm, InstagramForm, TelegramWebhook, PasswordForm } from "./forms";

export const dynamic = "force-dynamic";

export default async function Settings() {
  const [brand, hsBrand, session] = await Promise.all([getBrand(), getBrand("homestory"), getSession()]);
  const st = integrationStatus();
  const [ig] = await db().select().from(schema.igAccount).limit(1);
  const errors = await db().select().from(schema.postEvents).where(
    (await import("drizzle-orm")).inArray(schema.postEvents.type, ["publish_error", "error"]),
  ).orderBy(desc(schema.postEvents.createdAt)).limit(10);
  const tz = env().TZ_BUSINESS;
  const owner = session?.role === "owner";

  const rows: [string, boolean, string][] = [
    ["AI-тексты (Claude)", await aiReady(), "ключ вводится в «Автопилот» → «ИИ и бюджет» или ANTHROPIC_API_KEY"],
    ["Распознавание речи", st.stt, "STT_PROVIDER + ключ OpenAI или ElevenLabs"],
    ["Публичное хранилище", st.storagePublic, "S3_* + S3_PUBLIC_BASE_URL (Instagram скачивает медиа по ссылке)"],
    ["Telegram-бот", st.telegram, "TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, TELEGRAM_ALLOWED_CHAT_IDS"],
    ["Instagram", Boolean(ig) || st.instagram, ig ? `@${ig.username ?? ig.igUserId}${ig.tokenExpiresAt ? `, токен до ${formatInTimeZone(ig.tokenExpiresAt, tz, "dd.MM.yyyy")}` : ""}` : "форма ниже или IG_USER_ID + IG_ACCESS_TOKEN"],
    ["Meta Ads", st.metaAds, "META_ADS_ACCOUNT_ID + META_ADS_ACCESS_TOKEN (ads_read)"],
    ["Altegio", st.altegio, "ALTEGIO_PARTNER_TOKEN, ALTEGIO_USER_TOKEN, ALTEGIO_COMPANY_ID"],
    ["Голосовой агент", st.voiceAgent, "ASSISTANT_TOOL_SECRET (для ElevenLabs Agents)"],
    ["WhatsApp (клиенты)", st.whatsapp, "WHATSAPP_TOKEN, WHATSAPP_PHONE_ID_POLAR / _HOMESTORY"],
    ["Instagram Direct", st.igInbox, "IG_INBOX_TOKEN_* и IG_INBOX_ID_* для каждого аккаунта"],
    ["Telegram для клиентов", st.tgClients, "TG_CLIENT_BOT_POLAR / _HOMESTORY"],
    ["Почта", st.email, "POSTMARK_TOKEN, EMAIL_FROM_POLAR / _HOMESTORY"],
  ];
  const app = env().APP_URL.replace(/\/$/, "");
  const hooks: [string, string][] = [
    ["Meta: WhatsApp, Instagram Direct, лид-формы", `${app}/api/webhooks/meta`],
    ["Telegram-бот Polar", `${app}/api/webhooks/tg-polar`],
    ["Telegram-бот HomeStory", `${app}/api/webhooks/tg-homestory`],
    ["Входящая почта (Postmark)", `${app}/api/webhooks/email?key=WEBHOOK_KEY`],
    ["Altegio", `${app}/api/webhooks/altegio?key=WEBHOOK_KEY`],
  ];

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header><h1 className="h1">Настройки</h1></header>

      <section id="integrations" className="space-y-3">
        <h2 className="h2">Интеграции</h2>
        <div className="card divide-y divide-line">
          {rows.map(([name, ok, hint]) => (
            <div key={name} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3 text-sm sm:flex-nowrap sm:items-center">
              <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full sm:mt-0 ${ok ? "bg-ok" : "bg-stone-3"}`} />
              <span className="min-w-0 flex-1 font-semibold sm:w-48 sm:flex-none sm:shrink-0">{name}</span>
              <span className="min-w-0 basis-full pl-[22px] text-muted [overflow-wrap:anywhere] sm:basis-auto sm:flex-1 sm:pl-0">{ok ? "подключено" : "не подключено"}: {hint}</span>
            </div>
          ))}
        </div>
        <details className="card px-4 py-3 text-sm">
          <summary className="cursor-pointer font-semibold">Адреса вебхуков для подключения каналов</summary>
          <dl className="mt-3 space-y-2">{hooks.map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="font-mono text-[13px] break-all">{v}</dd></div>)}</dl>
          <p className="mt-3 text-muted">Meta проверяет адрес токеном META_WEBHOOK_VERIFY_TOKEN, подпись запросов сверяется с META_APP_SECRET. Для Telegram передайте WEBHOOK_KEY как secret_token при setWebhook.</p>
        </details>
        {owner && (
          <div className="grid gap-3 lg:grid-cols-2">
            <InstagramForm />
            <TelegramWebhook appUrl={env().APP_URL} />
          </div>
        )}
      </section>

      {owner && (
        <section className="space-y-3">
          <h2 className="h2">Бренд-кит</h2>
          <p className="text-sm text-muted">Тон, запреты и призывы попадают в каждый запрос к AI. Цвета — в шаблоны сторис и постов. Слоты — в календарь и кнопку «в ближайший слот».</p>
          <h3 className="text-sm font-semibold">Polar Recovery Club</h3>
          <BrandForm business="polar" brand={{
            name: brand.name, handle: brand.handle, bookingUrl: brand.bookingUrl, address: brand.address, tone: brand.tone, forbiddenClaims: brand.forbiddenClaims,
            colors: brand.colors, ctas: brand.ctas, hashtags: brand.hashtags, defaultLanguages: brand.defaultLanguages, postingSlots: brand.postingSlots, logoAssetId: brand.logoAssetId,
          }} />
          <h3 className="pt-2 text-sm font-semibold">HomeStory</h3>
          <BrandForm business="homestory" brand={{
            name: hsBrand.name, handle: hsBrand.handle, bookingUrl: hsBrand.bookingUrl, address: hsBrand.address, tone: hsBrand.tone, forbiddenClaims: hsBrand.forbiddenClaims,
            colors: hsBrand.colors, ctas: hsBrand.ctas, hashtags: hsBrand.hashtags, defaultLanguages: hsBrand.defaultLanguages, postingSlots: hsBrand.postingSlots, logoAssetId: hsBrand.logoAssetId,
          }} />
        </section>
      )}

      <section id="rules" className="space-y-3">
        <h2 className="h2">Автоматические задачи</h2>
        <p className="text-sm text-muted">Система сама создаёт задачи при событиях: новая заявка, замер, КП, неявка, долг. Здесь можно включить правило, поменять срок и текст. Команда и импорт: <a href="/settings/team" className="font-semibold text-primary">Команда</a>, <a href="/settings/data" className="font-semibold text-primary">Данные</a>.</p>
        <RulesForm initial={await getSetting("rules")} canEdit={owner} />
      </section>

      <section className="space-y-3">
        <h2 className="h2">Журнал ошибок</h2>
        <div className="card divide-y divide-line text-sm">
          {errors.length === 0 && <div className="p-4 text-muted">Ошибок нет.</div>}
          {errors.map((e) => (
            <a key={e.id} href={`/content/posts/${e.postId}`} className="flex gap-3 px-4 py-2.5 hover:bg-surface-sunken">
              <span className="num w-24 shrink-0 text-muted">{formatInTimeZone(e.createdAt, tz, "dd.MM HH:mm")}</span>
              <span className="text-bad">{e.message}</span>
            </a>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="h2">Мой пароль</h2>
        <PasswordForm />
      </section>
    </div>
  );
}
