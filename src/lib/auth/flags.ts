import { sql } from "drizzle-orm";
import { db } from "../db";

/**
 * Feature flags (settings key `features`, global): screens that exist in code but are hidden until their wave ships.
 * Cached for 60 s per process. Unknown keys are off.
 */
export const FEATURE_DEFAULTS: Record<string, boolean> = {
  /** Пересборка панели (волна 1): меню 4 + «Ещё», новая шапка, «Все разделы». Выключен: всё как раньше. Включается для Глеба и исполнителя (откат одним тумблером). */
  "ui.owner_v2": false,
  // ---- wave 2 «ИИ-контур» (03-spec §7.4). Added by П9 (flag keeper); П5 reads them.
  /** ИИ записывает предложения и сверяет себя (тень: Глеб не видит, внешних действий нет). Можно включать. */
  "ai.loop": true,
  /** Уровень 4: ИИ сам делает внешнее в лимитах (с журналом и отменой). Выключен, пока владелец не включит. */
  "ai.autonomy": false,
  /** «Решения» in the menu (wave 1C turns it on). */
  "nav.decisions": true,
  /** «Автопилот» in the menu (wave 2C). */
  "nav.autopilot": true,
  // ---- wave 5 «Контент». Integrated packages (B, D, E, F, V) are ON: the owner wants to see everything in production. Safe without keys:
  // no Gemini/Claude key → manual twin of every AI step; no Meta/Threads connection → manual package «Опубликовать вручную».
  // Off: Q5 «shared lessons between brands».
  /** Studio v2: «Создать», carousel composition, versions, checks (B). */
  "content.carousel": true,
  /** Slide editor (layers v2), fonts, own photos modes, design lessons (C). */
  "content.editor": true,
  /** Content plan (D). */
  "content.plan": true,
  /** Library: favourites, tags (D). */
  "content.library": true,
  /** Trends, seasons, viral videos (D). */
  "content.trends": true,
  /** Brand knowledge and catalog (B/D). */
  "content.knowledge": true,
  /** Publication queue, deliveries, connections (E). */
  "content.queue": true,
  /** Video editor (V): works in the browser; speech to text only on explicit consent or pasted text. */
  "content.video": true,
  /** «Ремикс»: own pool video → 2–3 different draft video projects of the same business (src/lib/remix). Manual planner, no publishing. */
  "content.remix": true,
  /** SEO audit (F). */
  "content.seo": true,
  /**
   * «SEO → Позиции / Спрос / Конкуренты в поиске / Подключение Google» (port of Social Assist «по запросам и топам»). ON: without the Google
   * key file every screen says «не подключено» and shows what is stored; nothing calls Google until the owner puts the key on the server.
   */
  "content.seo_search": true,
  /** Ads: ad level, verdicts, analysis, history (F). */
  "ads.analysis": true,
  // ---- wave 5 (package E): «Данные клиента». ON by default: it is a legal duty (GDPR Art. 15/17/20), nothing runs without the owner.
  /** The wizard in the client card: export ZIP, erasure with dry run, consents. */
  "data.wizard": true,
  /** Daily retention report (dry run) → approval `data.retention`. Never deletes by itself. */
  "data.retention": true,
  /** «Лента Threads» → «Опубликовать»: only creates a normal post + approval card. OFF until the owner allows it. */
  "content.threads_publish": false,
  /** Lessons shared between Polar and HomeStory (Q5: off). */
  "content.shared_lessons": false,
  // ---- wave 5, package 5A «Агенты переписки и замера». ON by default: without a key every one of them goes to the manual path
  // (no model call), and nothing is ever sent by an agent.
  /** Inbound triage: language, topic, urgency, a draft reply in «Решения» and «Подставить ответ». */
  "ai.inbound_triage": true,
  /** Quote draft from a measurement and the catalog. */
  "ai.quote_drafter": true,
  /** Measurement note → table rows. */
  "ai.measure_parser": true,
  /** «Резюме» button on a dialog. */
  "ai.thread_summary": true,
  /** Chips «Понимание клиента». */
  "ai.profile_extractor": true,
  /** Текст клиентов Polar в ИИ-разбор переписки. Выключен: здоровье и анамнез Polar в ИИ не уходят (решение владельца). */
  "ai.polar_triage_text": false,
  // ---- wave 5C «Деньги-минимум»: ON by default; nothing needs a key (receipt photo → manual form, payment link → «отметить оплачено»).
  /** Invoices: from a quote / order, PDF, `/i/<token>`. */
  "money.invoices": true,
  /** Expenses with a receipt photo (+ `receipt_reader` when AI is connected). */
  "money.expenses": true,
  /** Payment link provider + webhook (no provider is connected: the button says so). */
  "money.paylink": true,
  // ---- wave 6A «Банковская выписка»: ON by default; works fully offline (camt.053 / CSV are parsed on the server, nothing goes to AI).
  /** «Деньги → Банк»: statement import (camt.053, CSV), matching with invoices / orders / expenses. */
  "money.bank": true,
  // ---- wave 6B: P&L report, month close, accountant package. ON by default; nothing needs a key, no AI is used.
  /** «Деньги → Отчёт» (P&L, cash/accrual), the accountant package. */
  "money.reports": true,
  /** «Деньги → Закрытие месяца»: checklist, approval, frozen periods, the worker reminder. Off: nothing is ever frozen by the screen. */
  "money.close": true,
  // ---- M0-3 «Маркетинг v2» (MARKETING-PLAN §2.1, §7). READ-ONLY analytics screens are ON by default (assistant, Meta / Google / keywords /
  // competitors / funnel / creatives screens, AI explanations, weekly report, chat, ad copy drafts): they only read and draft.
  // Everything that writes to an ad cabinet or collects tracking data stays OFF (ads.actions*, ads.protection, ads.site_hits,
  // tracking.*, conversions.*, ads.attribution).
  /** Marketing v2 frame: menu → /marketing, «Обзор», «Цели». */
  "marketing.v2": true,
  /** Material pool (`/content/pool`) and studio step 1. */
  "marketing.pool": true,
  /** «Ассистент»: cards, chat, decision journal. */
  "marketing.assistant": true,
  /** Ads → Meta cabinet screen. */
  "ads.meta": true,
  /** Ads → Google cabinet screen. */
  "ads.google": true,
  /** Keywords and search terms. */
  "ads.keywords": true,
  /** «Конкуренты». */
  "ads.competitors": true,
  /** «Защита» бюджета. */
  "ads.protection": false,
  /** Funnel (money path to payment). */
  "ads.funnel": true,
  /** SMM may see creative analytics (CTR, hook, frequency) without money. */
  "ads.smm_creative": true,
  // ---- M3 «Действия через Решения». ALL OFF: without them no request ever reaches an ad cabinet. On top of the flags each cabinet has
  // its own mode (off → test → live, the first live arming needs the owner's step-up with 2FA, src/lib/ads/actions/arming.ts).
  /** Prepare and execute cabinet actions (pause / resume / budget / negatives) through «Решения». */
  "ads.actions": false,
  /** Google Ads mutations (needs `ads.actions` too). */
  "ads.actions.google": false,
  /** AI explanation of cards (`ads_explainer`); without it — the rule template text. */
  "marketing.ai_explain": true,
  /** Weekly marketing report + Telegram type 9 (`marketing_weekly`; template text without an AI key). */
  "marketing.weekly": true,
  /** Creative analytics tab, creative tags, weekly brief (M3-8). */
  "ads.creatives": true,
  // ---- M4 «Защита бюджета». OFF: `ads.protection` (screen, hourly sync, sweep, alerts) above; the public click log endpoint separately.
  /** `POST /api/t/hit`: server log of landing visits (gclid/UTM/path/time; IP only after the signed LIA). */
  "ads.site_hits": false,
  // ---- M6 «Сквозная аналитика» (MARKETING-PLAN G, §7 M6). ALL OFF: nothing is collected on sites and nothing leaves for Meta / Google until
  // the owner (after the legal package, §6.6) switches it on. On top of the flags every site and every destination has its own switch / mode.
  /** /api/t/intent and /api/t/lead accept data from active `tracking_sites` (GP Track tag). */
  "tracking.sites": false,
  /** Conversions to Meta CAPI (destination mode test → live, owner + step-up). */
  "conversions.meta": false,
  /** Conversions to Google Data Manager `events:ingest` (validateOnly → live, owner + step-up). */
  "conversions.google": false,
  /** «Сквозная воронка» `/ads/funnel`: price of every step, «Без привязки», three numbers, reconciliation. */
  "ads.attribution": false,
  /** Marketing chat with read-only tools (`marketing_chat`). */
  "marketing.chat": true,
  /** Studio «для объявления»: ad copy drafts, never sent to a cabinet. */
  "content.ad_drafts": true,
};

/** Marketing v2 flags (M0-3) — for the owner's switch list and tests. `marketing.v2` is the only one ON by default. */
export const MARKETING_FLAGS = ["marketing.v2", "marketing.pool", "marketing.assistant"] as const;
export const ADS_FLAGS = ["ads.meta", "ads.google", "ads.keywords", "ads.competitors", "ads.protection", "ads.funnel", "ads.smm_creative", "ads.attribution"] as const;
/** M3 flags (all off by default). */
export const ADS_ACTION_FLAGS = ["ads.actions", "ads.actions.google", "marketing.ai_explain", "marketing.weekly", "ads.creatives"] as const;
/** M4 flags (all off by default). */
export const PROTECT_FLAGS = ["ads.protection", "ads.site_hits"] as const;
/** M6 flags (all off by default). */
export const TRACKING_FLAGS = ["tracking.sites", "conversions.meta", "conversions.google", "ads.attribution", "marketing.chat", "content.ad_drafts"] as const;

/** Wave 5 «messaging agents» flags — for the owner's switch list and tests. */
export const MESSAGING_FLAGS = ["ai.inbound_triage", "ai.quote_drafter", "ai.measure_parser", "ai.thread_summary", "ai.profile_extractor"] as const;

/** Wave 5C flags — for the owner's switch list and tests. */
export const MONEY_FLAGS = ["money.invoices", "money.expenses", "money.paylink", "money.bank", "money.reports", "money.close"] as const;

/** Wave 5 content flags — for the owner's switch list and tests. */
export const CONTENT_FLAGS = [
  "content.carousel", "content.editor", "content.plan", "content.library", "content.trends", "content.knowledge",
  "content.queue", "content.video", "content.remix", "content.seo", "content.seo_search", "ads.analysis", "content.shared_lessons",
] as const;

const TTL_MS = 60_000;
const g = globalThis as unknown as { __gpFeatures?: { at: number; value: Record<string, boolean> } };

export async function loadFeatureFlags(): Promise<Record<string, boolean>> {
  const hit = g.__gpFeatures;
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let stored: Record<string, unknown> = {};
  try {
    const rows = (await db().execute(sql`select value from settings where key = 'features' and business is null limit 1`)) as unknown as { value: unknown }[];
    if (rows[0]?.value && typeof rows[0].value === "object") stored = rows[0].value as Record<string, unknown>;
  } catch { /* table missing during first migration: defaults */ }
  const value = { ...FEATURE_DEFAULTS };
  for (const [k, v] of Object.entries(stored)) if (typeof v === "boolean") value[k] = v;
  g.__gpFeatures = { at: Date.now(), value };
  return value;
}

/** Flags that let the panel change an ad cabinet: they may not be turned on before the owner has set the ceilings (S5, 03-spec §8). */
export const CAPS_GUARDED_FLAGS = ["ads.actions", "ads.actions.google"] as const;

/**
 * Turn a feature on/off (owner settings, scripts, tests).
 * Turning on `ads.actions` / `ads.actions.google` goes through `assertCapsToEnable` (the daily ceiling and the monthly budget of every
 * business with a cabinet): without them the flag stays off and a clear error is thrown. Turning off is always allowed.
 */
export async function setFeatureFlag(key: string, on: boolean): Promise<void> {
  if (on && (CAPS_GUARDED_FLAGS as readonly string[]).includes(key)) {
    // imported here: caps.ts imports this file (setAdsActionsEnabled), a top-level import would be a cycle
    const caps = await import("../ads/actions/caps");
    const rows = (await db().execute(sql`select default_business as b from ad_accounts where sync_enabled = true`)) as unknown as { b: string | null }[];
    const set = new Set<"polar" | "homestory">();
    for (const r of rows) { if (r.b === "polar" || r.b === "homestory") set.add(r.b); else { set.add("polar"); set.add("homestory"); } }
    // no cabinet yet: both businesses must have their ceilings (the safe reading)
    await caps.assertCapsToEnable(set.size ? [...set] : ["polar", "homestory"]);
  }
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values ('features', null, ${JSON.stringify({ [key]: on })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = settings.value || excluded.value, updated_at = now()`);
  clearFeatureFlagCache();
}

export function clearFeatureFlagCache() {
  g.__gpFeatures = undefined;
}
