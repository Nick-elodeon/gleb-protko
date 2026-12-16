import Link from "next/link";
import { and, desc, eq, isNull } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import { env, integrationStatus } from "@/lib/env";
import { warmStt } from "@/lib/stt-config";
import { aiReady } from "@/lib/ai";
import { getBrand } from "@/lib/posts";
import { getSession } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { RulesForm } from "@/components/settings/rules-form";
import { PaletteForm } from "@/components/settings/palette-form";
import { normalizePalette } from "@/lib/brand-palette";
import { MoneyForm } from "@/components/settings/money-form";
import { ConnectionCards, TechPanel, connectionCards } from "@/components/settings/connections";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { instagramPath, type InstagramPath } from "@/lib/content/publish/connections";
import { loadConnectionFacts, isLinked } from "@/lib/integrations/status";
import { handleOf } from "@/lib/content/publish/deliveries";
import { isExecutor } from "@/lib/crm/executor";
import { altegioConfigured } from "@/lib/altegio/creds";
import { BrandForm, InstagramForm, TelegramWebhook, PasswordForm } from "./forms";
import { t as tl } from "@/i18n";

export const dynamic = "force-dynamic";

export default async function Settings() {
  const [brand, hsBrand, session] = await Promise.all([getBrand(), getBrand("homestory"), getSession()]);
  await warmStt();
  const st = integrationStatus();
  const altegioOn = await altegioConfigured();
  const [ig] = await db().select().from(schema.igAccount).limit(1);
  const errors = await db().select().from(schema.postEvents).where(
    (await import("drizzle-orm")).inArray(schema.postEvents.type, ["publish_error", "error"]),
  ).orderBy(desc(schema.postEvents.createdAt)).limit(10);
  const tz = env().TZ_BUSINESS;
  const owner = session?.role === "owner";
  // `ui.owner_v2` (03-spec §10.2 П9): карточки «Подключено ✓ / Подключить»; имена переменных, адреса и формы токенов — в «Для настройщика».
  const v2 = (await loadFeatureFlags())["ui.owner_v2"] === true;
  const vatRefundable = (await getSetting("finance.ads_vat_refundable")) === true;
  const palette = normalizePalette(await getSetting("brand.palette"));

  const rows: [string, boolean, string][] = [
    ["ИИ-тексты", await aiReady(), "ключ вводится в «Автопилот» → «ИИ и бюджет» или ANTHROPIC_API_KEY"],
    ["Распознавание речи", st.stt, "ключ вводится в «Автопилот» → «ИИ и бюджет» → «Распознавание речи» (или STT_PROVIDER + ключ на сервере)"],
    ["Публичное хранилище", st.storagePublic, "S3_* + S3_PUBLIC_BASE_URL (Instagram скачивает медиа по ссылке)"],
    ["Telegram-бот", st.telegram, "TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, TELEGRAM_ALLOWED_CHAT_IDS"],
    ["Instagram", Boolean(ig) || st.instagram, ig ? `@${ig.username ?? ig.igUserId}${ig.tokenExpiresAt ? `, токен до ${formatInTimeZone(ig.tokenExpiresAt, tz, "dd.MM.yyyy")}` : ""}` : "форма ниже или IG_USER_ID + IG_ACCESS_TOKEN"],
    ["Meta Ads", st.metaAds, "META_ADS_ACCOUNT_ID + META_ADS_ACCESS_TOKEN (ads_read)"],
    ["Altegio", altegioOn, "ALTEGIO_PARTNER_TOKEN, ALTEGIO_USER_TOKEN, ALTEGIO_COMPANY_ID"],
    ["Голосовой агент", st.voiceAgent, "ASSISTANT_TOOL_SECRET (для ElevenLabs Agents)"],
    ["WhatsApp (клиенты)", st.whatsapp, "WHATSAPP_TOKEN, WHATSAPP_PHONE_ID_POLAR / _HOMESTORY"],
    ["Instagram Direct", st.igInbox, "IG_INBOX_TOKEN_* и IG_INBOX_ID_* для каждого аккаунта"],
    ["Telegram для клиентов", st.tgClients, "TG_CLIENT_BOT_POLAR / _HOMESTORY"],
    ["Почта", st.email, "POSTMARK_TOKEN, EMAIL_FROM_POLAR / _HOMESTORY"],
  ];
  const app = env().APP_URL.replace(/\/$/, "");
  const hooks: [string, string][] = [
    ["Meta: WhatsApp, Instagram Direct, формы заявок", `${app}/api/webhooks/meta`],
    ["Telegram-бот Polar", `${app}/api/webhooks/tg-polar`],
    ["Telegram-бот HomeStory", `${app}/api/webhooks/tg-homestory`],
    ["Входящая почта (Postmark)", `${app}/api/webhooks/email?key=WEBHOOK_KEY`],
    ["Altegio", `${app}/api/webhooks/altegio?key=WEBHOOK_KEY`],
  ];

  if (v2) {
    // Один источник статуса «подключено» (как на «Сегодня» и в «Подключениях маркетинга»): lib/integrations/status.
    const [facts, executor] = await Promise.all([session ? loadConnectionFacts(session) : null, isExecutor(session)]);
    // Instagram/Facebook подключаются по бизнесам (social_connections); старый одиночный ig_account и env — запасной путь.
    const social = await db().select({ channel: schema.socialConnections.channel, username: schema.socialConnections.username })
      .from(schema.socialConnections).where(and(eq(schema.socialConnections.status, "active"), isNull(schema.socialConnections.revokedAt)));
    const igHandles = social.filter((x) => x.channel === "instagram" && x.username).map((x) => x.username as string);
    // метка честная по каждому бизнесу: своё подключение, либо старый ключ только его владельцу, иначе «публикуете сами»
    const byBusiness = await Promise.all((["polar", "homestory"] as const).map(async (business) => {
      const path = await instagramPath(business).catch((): InstagramPath => ({ kind: "manual" }));
      const handle = path.kind === "connection" ? handleOf(path.connection.username) : path.kind === "legacy" ? handleOf(path.username) : null;
      return { business, connected: path.kind !== "manual", handle };
    }));
    const cards = connectionCards({
      ai: facts?.ai ?? rows[0][1], telegram: facts?.telegram ?? st.telegram,
      metaAds: isLinked(facts?.meta ?? "off"), googleAds: isLinked(facts?.google ?? "off"), metaState: facts?.meta ?? "off", googleState: facts?.google ?? "off",
      altegio: facts?.altegio ?? altegioOn, email: facts?.email ?? st.email,
      instagram: { connected: facts?.instagram || byBusiness.some((b) => b.connected), byBusiness, handle: igHandles.length ? igHandles.join(", @") : ig ? ig.username ?? ig.igUserId : null, until: ig?.tokenExpiresAt ? formatInTimeZone(ig.tokenExpiresAt, tz, "dd.MM.yyyy") : null },
    });
    return (
      <div className="mx-auto max-w-5xl space-y-6">
        <header><h1 className="h1">Настройки</h1></header>
        <section id="integrations" className="space-y-3">
          <h2 className="h2">Подключения</h2>
          <ConnectionCards cards={cards} />
        </section>
        <section className="grid gap-3 sm:grid-cols-2">
          <Link href="/settings/team" className="card block p-4"><span className="font-semibold">Команда</span><span className="block text-small text-muted">Кто чем занимается и что видит.</span></Link>
          <Link href="/settings/data" className="card block p-4"><span className="font-semibold">Данные</span><span className="block text-small text-muted">Импорт клиентов и выгрузки.</span></Link>
          {owner && <Link href="/settings/channels" className="card block p-4"><span className="font-semibold">{tl("channels.page.title")}</span><span className="block text-small text-muted">{tl("channels.page.cardHint")}</span></Link>}
          {owner && <Link href="/settings/migration" className="card block p-4"><span className="font-semibold">{tl("migration.page.title")}</span><span className="block text-small text-muted">{tl("migration.page.cardHint")}</span></Link>}
          {owner && <Link href="/settings/suppliers" className="card block p-4"><span className="font-semibold">{tl("suppliers.page.title")}</span><span className="block text-small text-muted">{tl("suppliers.page.link")}</span></Link>}
        </section>
        {owner && <MoneyForm vatRefundable={vatRefundable} canEdit />}
        {owner && <PaletteForm palette={palette} canEdit />}
        {owner && (
          <details className="card px-4 py-3">
            <summary className="min-h-[44px] cursor-pointer py-2 font-semibold">Бренд-кит: тон, цвета, время публикаций</summary>
            <div className="space-y-3 pt-2">
              <p className="text-sm text-muted">Тон и запреты попадают в каждый запрос к ИИ. Цвета идут в шаблоны постов.</p>
              <h3 className="text-sm font-semibold">Polar Recovery Club</h3>
              <BrandForm business="polar" brand={{ name: brand.name, handle: brand.handle, bookingUrl: brand.bookingUrl, address: brand.address, tone: brand.tone, forbiddenClaims: brand.forbiddenClaims, colors: brand.colors, ctas: brand.ctas, hashtags: brand.hashtags, defaultLanguages: brand.defaultLanguages, postingSlots: brand.postingSlots, logoAssetId: brand.logoAssetId }} />
              <h3 className="pt-2 text-sm font-semibold">HomeStory</h3>
              <BrandForm business="homestory" brand={{ name: hsBrand.name, handle: hsBrand.handle, bookingUrl: hsBrand.bookingUrl, address: hsBrand.address, tone: hsBrand.tone, forbiddenClaims: hsBrand.forbiddenClaims, colors: hsBrand.colors, ctas: hsBrand.ctas, hashtags: hsBrand.hashtags, defaultLanguages: hsBrand.defaultLanguages, postingSlots: hsBrand.postingSlots, logoAssetId: hsBrand.logoAssetId }} />
            </div>
          </details>
        )}
        <section id="rules" className="space-y-3">
          <h2 className="h2">Автоматические задачи</h2>
          <p className="text-sm text-muted">Задачи создаются сами: заявка, замер, КП, неявка, долг. Срок и текст можно менять.</p>
          <RulesForm initial={await getSetting("rules")} canEdit={owner} />
        </section>
        <section className="space-y-3">
          <h2 className="h2">Мой пароль</h2>
          <PasswordForm />
        </section>
        {executor && (
          <TechPanel rows={rows.map(([name, ok, hint]) => ({ name, ok, hint }))} hooks={hooks.map(([name, url]) => ({ name, url }))}>
            {/* lint-copy-off */}<p className="text-muted">Для Telegram передайте ключ из WEBHOOK_KEY как secret_token при setWebhook. Meta проверяет адрес ключом META_WEBHOOK_VERIFY_TOKEN, подпись сверяется с META_APP_SECRET.</p>{/* lint-copy-on */}
            <div className="grid gap-3 lg:grid-cols-2"><InstagramForm /><TelegramWebhook appUrl={env().APP_URL} /></div>
            <div>
              <h3 className="mb-2 font-semibold">Журнал ошибок</h3>
              <div className="card divide-y divide-line text-sm">
                {errors.length === 0 && <div className="p-4 text-muted">Ошибок нет.</div>}
                {errors.map((e) => (
                  <a key={e.id} href={`/content/posts/${e.postId}`} className="flex gap-3 px-4 py-2.5 hover:bg-surface-sunken">
                    <span className="num w-24 shrink-0 text-muted">{formatInTimeZone(e.createdAt, tz, "dd.MM HH:mm")}</span>
                    <span className="text-bad-text">{e.message}</span>
                  </a>
                ))}
              </div>
            </div>
          </TechPanel>
        )}
      </div>
    );
  }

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
          <summary className="cursor-pointer font-semibold">Адреса для подключения каналов (для настройщика)</summary>
          <dl className="mt-3 space-y-2">{hooks.map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="font-mono text-small break-all">{v}</dd></div>)}</dl>
          <p className="mt-3 text-muted">Адреса и ключи лежат на сервере. Владельцу вводить ничего не нужно.</p>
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
          <p className="text-sm text-muted">Тон и запреты попадают в каждый запрос к ИИ. Цвета идут в шаблоны постов.</p>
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

      {owner && <MoneyForm vatRefundable={vatRefundable} canEdit />}
      {owner && <PaletteForm palette={palette} canEdit />}

      <section id="rules" className="space-y-3">
        <h2 className="h2">Автоматические задачи</h2>
        <p className="text-sm text-muted">Задачи создаются сами: заявка, замер, КП, неявка, долг. Команда и импорт: <a href="/settings/team" className="font-semibold text-primary">Команда</a>, <a href="/settings/data" className="font-semibold text-primary">Данные</a>{owner && <>, <a href="/settings/import/bitrix" className="font-semibold text-primary">{tl("orders.bitrix.page.title")}</a>, <a href="/settings/suppliers" className="font-semibold text-primary">{tl("suppliers.page.title")}</a></>}.</p>
        <RulesForm initial={await getSetting("rules")} canEdit={owner} />
      </section>

      <section className="space-y-3">
        <h2 className="h2">Журнал ошибок</h2>
        <div className="card divide-y divide-line text-sm">
          {errors.length === 0 && <div className="p-4 text-muted">Ошибок нет.</div>}
          {errors.map((e) => (
            <a key={e.id} href={`/content/posts/${e.postId}`} className="flex gap-3 px-4 py-2.5 hover:bg-surface-sunken">
              <span className="num w-24 shrink-0 text-muted">{formatInTimeZone(e.createdAt, tz, "dd.MM HH:mm")}</span>
              <span className="text-bad-text">{e.message}</span>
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
