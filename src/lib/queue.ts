import { PgBoss } from "pg-boss";
import { env } from "./env";

/** Job names and payloads — single source of truth for app + worker. */
export const Q = {
  ingestAsset: "ingest-asset",        // { assetId } describe image / transcribe audio+video
  transcribeAsset: "transcribe-asset", // { assetId } cloud STT of a pool video/voice once its business allows it (lib/pool/transcribe.ts)
  proxyAsset: "proxy-asset",          // { assetId } the 1080×1920 proxy of a big pool video, at upload, low priority (video-editor/proxy-prewarm.ts)
  generatePost: "generate-post",      // { postId, instruction? }
  renderPost: "render-post",          // { postId }
  processVideo: "process-video",      // { postId }
  publishPost: "publish-post",        // { postId }
  syncInsights: "sync-insights",
  syncAds: "sync-ads",
  syncBookings: "sync-bookings",
  refreshToken: "refresh-ig-token",
  weeklyReport: "weekly-report",
  notify: "notify",                   // { text, chatId? }
  sendCampaign: "send-campaign",      // { campaignId }
  runAutomations: "run-automations",
  metaLeadsPull: "meta-leads-pull",  // every 15 min: new Lead Ads leads of the bound Pages (works without the app being published)
  flushNotifications: "flush-notifications", // every 15 min: Telegram messages held back by quiet hours / hourly mode
  processWebhook: "process-webhook",  // { eventId }
  botTick: "bot-tick",                // every 10 min: 08:00/19:00/weekly digests, «Закрыть день» (tgpult)
  sweepApprovals: "sweep-approvals",  // every minute: expire approvals, settle batches after the undo window
  generateCarousel: "generate-carousel", // { postId, instruction?, slide?, actorId, forceManual? } (package B)
  crawlCatalog: "crawl-catalog",      // { sourceId } (package B)
  learnStyle: "learn-style",          // { business, actorId?, mode? } «Изучить стиль по Instagram»; { mode: "weekly" } = every brand (Monday 05:20)
  // wave 5, package F
  adsAnalysis: "ads-analysis",        // { runId, forceManual? } ads_analysis_runs
  seoAudit: "seo-audit",              // { runId } seo_audit_runs
  // wave 5, package E
  dataRetention: "data-retention",    // daily 03:20: reminders for client requests, leftover files, retention DRY RUN (never deletes)
  // wave 6, package 6B
  monthCloseReminder: "month-close-reminder", // daily 09:05: from the 3rd, a task for the owner «Закройте прошлый месяц» (never closes by itself)
  // M0-2
  // M1-6/M1-7
  tgFetch: "tg-fetch",                // { sourceFileId } | { collectionId }: a Telegram file to fetch (large) / the summary of a quiet batch
  tgBotApiHealth: "tg-bot-api-health", // every 15 min: volume of the own Bot API server, reachability
  cryptoRewrap: "crypto-rewrap",      // daily 03:40: re-encrypt stored secrets with the current kid (ENCRYPTION_KEY_CURRENT)
  // M1-2
  adsSyncMeta: "ads-sync-meta",       // { job: structure|today|backfill|breakdowns|activities|fx, accountId? } Meta read-only sync (keyed schedules)
  // M2
  adsSyncGoogle: "ads-sync-google",   // { job: structure|today|backfill|search_terms|change_event|recommendations, accountId? } Google read-only sync (keyed schedules)
  kwPlannerMonthly: "kw-planner-monthly", // { business? }: 5th of the month — Keyword Planner volumes of the active core
  // M3: cabinet actions housekeeping — { job: reconcile|returns|verify|chain|weekly }. NEVER retried by pg-boss (retryLimit 0, M0-8): every
  // job is idempotent by itself and a money action is never repeated automatically.
  adsActions: "ads-actions",
  // M5 competitors (E.5)
  serpDaily: "serp-daily",                  // { slot: morning|noon|evening }: SERP snapshots of the watched keywords (limit checked before every call)
  serpEvents: "serp-events",                // { business? }: recompute K1/K2 events from the snapshots
  adlibraryWeekly: "adlibrary-weekly",      // Monday 06:30: Meta Ad Library of the competitors' pages (API; without a token nothing happens)
  auctionReminder: "auction-reminder",      // Monday 08:00: a task «Загрузить Auction Insights»
  competitorDigest: "competitor-digest",    // Monday 08:45: weekly digest of the events (AI or plain list)
  competitorsRetention: "competitors-retention", // daily 03:50: 12 months metadata / 90 days thumbnails and raw answers
  transparencyMonthly: "transparency-monthly",   // 1st of the month 09:30: a task «проверить домены в Ads Transparency Center»
  // M6 end-to-end attribution (G.8). Every job is idempotent by itself; deliveries are NEVER retried by pg-boss (an `unknown` send is the owner's call).
  convEnqueue: "conv-enqueue",               // every 10 min: CRM stages → conversion_events / deliveries (nothing without an active destination)
  convDeliverMeta: "conv-deliver-meta",      // every 5 min: Meta CAPI batches (flag conversions.meta, destination test|live, no outbound pause)
  convDeliverGoogle: "conv-deliver-google",  // hourly at :20 + 03:35: Data Manager events:ingest (and the «click not processed» retries)
  trackingLinkAltegio: "tracking-link-altegio", // after the Altegio sync (every 30 min at :05 / :35): bookings → leads by contact
  altegioReconcileDeep: "altegio-reconcile-deep", // Sunday 04:10: 90-day Altegio reconcile + links
  // 0029 Polar ← Altegio. Both write rows only (no notifications, no conversions, no AI); a run continues from its cursor.
  altegioImport: "altegio-import",           // { runId }: «Загрузить всё из Altegio» — works ~10 min, then re-queues itself
  altegioNightly: "altegio-nightly",         // daily 03:25 Riga: clients / memberships / gift cards / money of the last 7 days
  // 0059 «Переезд из Битрикса»: выгрузка по вебхуку. Читает Bitrix24 и пишет строки (без событий, уведомлений, ИИ); прогон продолжается с курсора.
  bitrixExport: "bitrix-export",             // { runId }: работает ≤10 мин и ставит себя в очередь снова, пока не закончит
  adsReconDaily: "ads-recon-daily",          // daily 06:40: spend reconciliation R1 / R2 / R6 of yesterday
  trackingPrune: "tracking-prune",           // daily 03:55: ip 7 days, touches 13 months, journal 24 months
  trackingHealth: "tracking-health",         // daily 09:10: tracking health, Telegram type 6 to the owner when red / unknown deliveries
  metaLeadEnrich: "meta-lead-enrich",        // hourly at :45: ids of Lead Ads leads that came without a token
  // M7 AI analysis of marketing (read-only: stores text, never touches a cabinet)
  marketingInsights: "marketing-insights",   // daily 05:20 Riga: summary + ideas + hypotheses per brand and for both (rules without a key)
  // Wave 2 П5: AI loop — { job: outbox|sync|feedback|cards|outcomes|shadow|pool } (keyed schedules, src/lib/ai/loop/jobs.ts)
  aiLoop: "ai-loop",
  // W3-fx: тяжёлые задачи контура вынесены из `ai-loop`, чтобы не держать автоотправку и синхронизацию (раскладка — AI_LOOP_QUEUES в ai/loop/jobs.ts)
  aiLoopFast: "ai-loop-fast",                // outbox (каждую минуту) и sync (каждые 5 минут): только они
  aiLoopMontage: "ai-loop-montage",          // montage: сборка ролика ИИ
  aiLoopHeavy: "ai-loop-heavy",              // adsbt и finance (порциями): много вызовов ИИ и тяжёлые выборки
  // S14 + ИИ: серый случай отписки HomeStory — модель вне приёма вебхука. { contactId, business, channel, messageId }; singletonKey по messageId
  unsubGray: "unsub-gray",
  // Почта напрямую (Gmail / Google Workspace по IMAP): каждые 2 минуты новые письма INBOX каждого подключённого ящика → «Переписка». Ничего не отправляет.
  mailPoll: "mail-poll",
  // Content machine: planned ideas of the next 72 h without a post → written posts (content/d/idea-drafts.ts). Idempotent (claims).
  contentIdeaDrafts: "content-idea-drafts",
  /** Idea engine IE3: measure published posts at their windows, weekly leaders (read-only, from media_insights). */
  ideaOutcomes: "idea-outcomes",
  /** A6: «Разобрать идею» / «Оценить неделю» — { ids, actorId, batch } analysis + three scores + drafts for stored ideas. Never retried. */
  ideaAnalyse: "idea-analyse",
  contentDigest: "content-digest",
  contentReminders: "content-reminders",
  // «Ремикс»: { runId } one own pool video → 2–3 draft video projects of the same business (src/lib/remix/run.ts). Never retried
  // automatically (a run is claimed once; a cut-off run shows «прервалась» and the person starts it again).
  remixRun: "remix-run",
  // «Офис маркетологов» (Google Ads): { id } one ads_office_reports row — experts → devil's advocate → chief. Claimed once, never retried.
  adsOffice: "ads-office",
  // SEO «по запросам и топам»: { siteId? } Search Console rows of the connected sites (hourly at :50 — only due sites run: 22 h since the last
  // sync or an unfinished 16-month backfill). Without GOOGLE_SERVICE_ACCOUNT_FILE / the flag nothing is called.
  gscSync: "gsc-sync",
  // Stage 2 «Повторять»: daily 04:35 Riga — every live series makes its posts of the next 60 days (each approved through approvePost when the series is)
  seriesExtend: "series-extend",
  // HomeStory blinds: daily 03:20 Riga — supplier catalogs (ZALUZI.LV, Dextera) + the price watch; one summary to the owner (src/lib/suppliers/watch.ts)
  suppliersNightly: "suppliers-nightly",
  // 0057: nightly «возможные дубли» of clients (identities sync, pair scoring, merge log cleanup). Idempotent.
  contactDuplicates: "contact-duplicates",
  // Estimates learn from the owner's corrections: { estimateId? } learns every estimate whose edits are due (2 min after the last edit;
  // also every 5 min as a sweep). Claimed once, never retried (a model call; the next session learns what was missed).
  estimateLearn: "estimate-learn",
} as const;

/** M6 queues (critic P1-2 / M0-8): no automatic retry, short expiry. */
export const TRACKING_QUEUE_OPTS = { retryLimit: 0, expireInSeconds: 15 * 60 } as const;

/** Explicit limits of the M3 queue (critic P1-2 / M0-8): no automatic retry, short expiry. */
export const ADS_ACTIONS_QUEUE_OPTS = { retryLimit: 0, expireInSeconds: 10 * 60 } as const;
export type QueueName = (typeof Q)[keyof typeof Q];
const TRACKING_QUEUES = new Set<string>([Q.convEnqueue, Q.convDeliverMeta, Q.convDeliverGoogle, Q.trackingLinkAltegio, Q.altegioReconcileDeep, Q.adsReconDaily, Q.trackingPrune, Q.trackingHealth, Q.metaLeadEnrich]);

const g = globalThis as unknown as { __boss?: PgBoss; __bossStarted?: Promise<PgBoss>; __bossRole?: "web" | "worker" };

/**
 * Call once before the first boss() in the worker and in scripts/migrate.ts. Only that process maintains pg-boss:
 * schema migrations, cron schedules, supervision (expire/retention). The web process only sends jobs (0A.9).
 */
export function useWorkerBoss() {
  g.__bossRole = "worker";
}

export async function boss(): Promise<PgBoss> {
  if (!g.__bossStarted) {
    const worker = g.__bossRole === "worker";
    g.__boss = new PgBoss({
      connectionString: env().DATABASE_URL, schema: "pgboss",
      ...(worker ? {} : { supervise: false, schedule: false, migrate: false }),
    });
    g.__boss.on("error", (e) => console.error("[pg-boss]", e));
    g.__bossStarted = g.__boss.start().then(async (b) => {
      for (const name of Object.values(Q)) await b.createQueue(name).catch(() => undefined);
      return g.__boss!;
    });
  }
  return g.__bossStarted;
}

export async function enqueue(name: QueueName, data: object = {}, opts: { startAfter?: Date; singletonKey?: string; singletonSeconds?: number } = {}) {
  const b = await boss();
  if (name === Q.adsActions) return b.send(name, data, { ...ADS_ACTIONS_QUEUE_OPTS, ...opts });
  if (TRACKING_QUEUES.has(name)) return b.send(name, data, { ...TRACKING_QUEUE_OPTS, ...opts });
  // the Bitrix export slice works ≤10 min and re-queues itself from its cursor: no blind retry, a life long enough for a slow page
  if (name === Q.bitrixExport) return b.send(name, data, { retryLimit: 0, expireInSeconds: 40 * 60, ...opts });
  // reading the mailboxes is repeated every 2 minutes anyway: no retry, a short life
  if (name === Q.mailPoll) return b.send(name, data, { retryLimit: 0, expireInSeconds: 10 * 60, ...opts });
  // ffmpeg work of minutes: no retry (the run is claimed once), long enough life for three renders
  if (name === Q.remixRun) return b.send(name, data, { retryLimit: 0, expireInSeconds: 60 * 60, ...opts });
  // background pre-recognition of materials (own whisper.cpp): one job per asset (the caller's singletonKey). It may wait for the whisper slot
  // behind montages without limit and then recognise a long .MOV (up to 20 min per whisper run): a short expiry would cut it mid-work
  if (name === Q.transcribeAsset) return b.send(name, data, { retryLimit: 1, retryDelay: 120, expireInSeconds: 4 * 3600, ...opts });
  // the proxy of a big video at low priority: it waits and pauses for every montage / caption job, so it may take hours on a busy day
  if (name === Q.proxyAsset) return b.send(name, data, { retryLimit: 1, retryDelay: 300, expireInSeconds: 4 * 3600, ...opts });
  if (name === Q.estimateLearn) return b.send(name, data, { retryLimit: 0, expireInSeconds: 10 * 60, ...opts });
  if (name === Q.adsOffice) return b.send(name, data, { retryLimit: 0, expireInSeconds: 30 * 60, ...opts });
  // AI calls per idea: a cut-off job leaves the «разбираем» mark to expire (30 min), the person presses again; no paid retry
  if (name === Q.ideaAnalyse) return b.send(name, data, { retryLimit: 0, expireInSeconds: 30 * 60, ...opts });
  return b.send(name, data, {
    retryLimit: name === Q.publishPost ? 4 : 2,
    retryDelay: 60,
    retryBackoff: true,
    // Reels/carousels can wait 15+ min for Instagram processing; never let the job expire mid-publish.
    expireInSeconds: name === Q.publishPost || name === Q.renderPost || name === Q.generatePost ? 60 * 60 : name === Q.adsSyncMeta || name === Q.adsSyncGoogle ? 30 * 60 : 15 * 60,
    ...opts,
  });
}

export async function stopBoss() {
  if (g.__boss) await g.__boss.stop({ graceful: true, timeout: 10_000 }).catch(() => undefined);
  g.__boss = undefined;
  g.__bossStarted = undefined;
}
