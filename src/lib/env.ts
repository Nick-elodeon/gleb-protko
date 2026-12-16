import { z } from "zod";
import { sttCached } from "./stt-cache";

/**
 * All runtime configuration. Every integration is optional so the app boots
 * with only DATABASE_URL + AUTH_SECRET; missing integrations show up as
 * "not connected" in Settings → Integrations instead of crashing.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1).default("postgres://polar:polar@localhost:5432/polar"),
  AUTH_SECRET: z.string().min(16).default("dev-secret-change-me-please-32chars"),
  /** 32-byte key (hex or base64) used to encrypt third-party tokens at rest. */
  ENCRYPTION_KEY: z.string().optional(),
  /** Keyring (M0-2): "k2:<base64 32 bytes>,k3:<base64>"; the current kid writes, all kids (and the legacy key) read. */
  ENCRYPTION_KEYS: z.string().optional(),
  /** Kid from ENCRYPTION_KEYS that encrypts new secrets (default: the last one). */
  ENCRYPTION_KEY_CURRENT: z.string().optional(),
  TZ_BUSINESS: z.string().default("Europe/Riga"),

  // AI
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Fallback for the Gemini key (wave 5); the owner normally enters it on «ИИ и бюджет» (stored encrypted). */
  GEMINI_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default("claude-sonnet-5-5"),
  ANTHROPIC_MODEL_FAST: z.string().default("claude-haiku-5-5"),
  // Speech-to-text for voice notes / video (OpenAI-compatible or ElevenLabs)
  STT_PROVIDER: z.enum(["openai", "elevenlabs", "none"]).default("none"),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_STT_MODEL: z.string().default("whisper-1"),
  ELEVENLABS_API_KEY: z.string().optional(),
  ELEVENLABS_STT_MODEL: z.string().default("scribe_v1"),

  // Storage: S3-compatible (Cloudflare R2, Supabase, MinIO, AWS) or local disk
  STORAGE_DRIVER: z.enum(["s3", "local"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default("./storage"),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default("auto"),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  /** Public base URL of the bucket (Instagram must download media from a public URL). */
  S3_PUBLIC_BASE_URL: z.string().optional(),

  /** Upload from the device into the pool (studio step 1, /content/pool): the size limits by kind, in MB. Photos are processed in memory (≤ 50). */
  POOL_UPLOAD_MAX_VIDEO_MB: z.coerce.number().int().min(1).max(5000).default(2048),
  POOL_UPLOAD_MAX_PHOTO_MB: z.coerce.number().int().min(1).max(50).default(50),
  POOL_UPLOAD_MAX_AUDIO_MB: z.coerce.number().int().min(1).max(500).default(200),

  // Telegram
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),
  /** Bot name for t.me/<bot>?start=<code> links; without it the name is read once via getMe. */
  TELEGRAM_BOT_USERNAME: z.string().optional(),
  /** Comma-separated chat ids allowed to use the bot (owner, SMM). */
  TELEGRAM_ALLOWED_CHAT_IDS: z.string().default(""),
  /**
   * M1-7: own Telegram Bot API server (`--local`, files up to 2 GB). Empty = the cloud API (20 MB download limit). Example on Railway:
   * `http://bot-api.railway.internal:8081` (internal network only). The bot's `getFile` then returns a path on the SERVER's disk.
   */
  TELEGRAM_API_BASE_URL: z.string().optional(),
  /** Same disk mounted into this process (docker-compose single server): read and delete the server's files directly. */
  TELEGRAM_LOCAL_FILES_DIR: z.string().optional(),
  /** Railway: the volume belongs to the bot-api service only, so a tiny internal file service lives next to it (GET/DELETE by path, token). */
  TELEGRAM_FILE_SERVICE_URL: z.string().optional(),
  TELEGRAM_FILE_SERVICE_TOKEN: z.string().optional(),

  // Meta / Instagram
  META_GRAPH_VERSION: z.string().default("v25.0"),
  IG_LOGIN_MODE: z.enum(["instagram", "facebook"]).default("instagram"),
  IG_USER_ID: z.string().optional(),
  IG_ACCESS_TOKEN: z.string().optional(),
  META_APP_ID: z.string().optional(),
  META_APP_SECRET: z.string().optional(),
  META_ADS_ACCOUNT_ID: z.string().optional(),
  META_ADS_ACCESS_TOKEN: z.string().optional(),

  // Google Ads (M2): the credentials are NOT here (they are entered by the owner in the panel and stored encrypted); only the API version.
  GOOGLE_ADS_API_VERSION: z.string().default("v26"),
  /** Shared secret of the token-less Google Ads Script feed (POST /api/ads/google/ingest): `openssl rand -hex 32`. Unset = the endpoint answers 404. */
  GOOGLE_SCRIPT_INGEST_KEY: z.string().optional(),
  /**
   * Search demand and Search Console (port of Social Assist): PATH to the JSON key of the Google service account on the server
   * (e.g. /run/secrets/google-sa.json, mounted read-only into the containers). The key itself is never in env, code or the database.
   * Unset = Search Console and the service-account path of Keyword Planner show «не подключено».
   */
  GOOGLE_SERVICE_ACCOUNT_FILE: z.string().optional(),
  /** Keyword Planner through the service account when no cabinet is bound in the panel: the Google Ads account (10 digits) the SA was added to. */
  GOOGLE_ADS_CUSTOMER_ID: z.string().optional(),
  /** Manager (MCC) account above it, if any. */
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: z.string().optional(),
  /** Optional developer token of the advertiser (Google ties the access level to the Cloud project since 09.09.2026). */
  GOOGLE_ADS_DEVELOPER_TOKEN: z.string().optional(),
  /** Daily caps of the keyword sources (calls per UTC day): a run stops gracefully at the cap. */
  KEYWORD_GOOGLE_DAILY_OPS: z.coerce.number().int().min(0).max(15000).default(300),
  KEYWORD_BING_DAILY_OPS: z.coerce.number().int().min(0).max(10000).default(200),
  /** Optional Bing Webmaster API key (Settings → API access): Bing impressions of a phrase as a second, separate number. */
  BING_WEBMASTER_API_KEY: z.string().optional(),

  // Altegio (bookings)
  ALTEGIO_PARTNER_TOKEN: z.string().optional(),
  ALTEGIO_USER_TOKEN: z.string().optional(),
  ALTEGIO_COMPANY_ID: z.string().optional(),
  ALTEGIO_BASE_URL: z.string().default("https://api.alteg.io/api/v1"),

  // Client messaging (unified inbox). Per business: *_POLAR / *_HOMESTORY.
  WHATSAPP_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_ID_POLAR: z.string().optional(),
  WHATSAPP_PHONE_ID_HOMESTORY: z.string().optional(),
  /** Webhook verify token you set in the Meta app (GET hub.verify_token). */
  META_WEBHOOK_VERIFY_TOKEN: z.string().optional(),
  IG_INBOX_TOKEN_POLAR: z.string().optional(),
  IG_INBOX_TOKEN_HOMESTORY: z.string().optional(),
  IG_INBOX_ID_POLAR: z.string().optional(),
  IG_INBOX_ID_HOMESTORY: z.string().optional(),
  TG_CLIENT_BOT_POLAR: z.string().optional(),
  TG_CLIENT_BOT_HOMESTORY: z.string().optional(),
  POSTMARK_TOKEN: z.string().optional(),
  EMAIL_FROM_POLAR: z.string().optional(),
  EMAIL_FROM_HOMESTORY: z.string().optional(),
  /** Secret path segment for inbound email + Altegio webhooks (/api/webhooks/<provider>?key=...). */
  WEBHOOK_KEY: z.string().optional(),
  /** M6-2: the `Authorization: Bearer` token Altegio sends with its webhooks (when set it is checked in addition to `?key=`). */
  ALTEGIO_WEBHOOK_TOKEN: z.string().optional(),
  /** M6-1 (critic P1-19): Cloudflare Turnstile secret for /api/t/lead; without it — honeypot + fill time + rate limits only. */
  TURNSTILE_SECRET_KEY: z.string().optional(),
  META_ADS_ACCOUNT_ID_HOMESTORY: z.string().optional(),
  /** Facebook page id of HomeStory: lead-form leads from this page go to HomeStory, others to Polar. */
  META_PAGE_ID_HOMESTORY: z.string().optional(),
  /** Critic P1-6: the Polar page id. A lead from a page that is neither → «Не распределено» (owner only), never Polar by default. */
  META_PAGE_ID_POLAR: z.string().optional(),

  // Voice agent (ElevenLabs Agents server tools call our API with this secret)
  ASSISTANT_TOOL_SECRET: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;
export function env(): Env {
  if (!cached) {
    cached = schema.parse(process.env);
    if (cached.NODE_ENV === "production" && cached.AUTH_SECRET.startsWith("dev-secret")) {
      throw new Error("AUTH_SECRET must be set in production (openssl rand -hex 32)");
    }
  }
  return cached;
}

/** For tests: reset after mutating process.env. */
export function resetEnvCache() {
  cached = null;
}

export function integrationStatus() {
  const e = env();
  return {
    // the key saved by the owner in the panel (stt-config.ts, cached) first, the server env as the fallback; async callers `await warmStt()` first
    stt: sttCached() !== null || (e.STT_PROVIDER !== "none" && Boolean(e.STT_PROVIDER === "openai" ? e.OPENAI_API_KEY : e.ELEVENLABS_API_KEY)),
    storagePublic: e.STORAGE_DRIVER === "s3" && Boolean(e.S3_PUBLIC_BASE_URL),
    telegram: Boolean(e.TELEGRAM_BOT_TOKEN),
    instagram: Boolean(e.IG_USER_ID && e.IG_ACCESS_TOKEN),
    metaAds: Boolean(e.META_ADS_ACCOUNT_ID && (e.META_ADS_ACCESS_TOKEN || e.IG_ACCESS_TOKEN)),
    voiceAgent: Boolean(e.ASSISTANT_TOOL_SECRET),
    whatsapp: Boolean(e.WHATSAPP_TOKEN && (e.WHATSAPP_PHONE_ID_POLAR || e.WHATSAPP_PHONE_ID_HOMESTORY)),
    igInbox: Boolean(e.IG_INBOX_TOKEN_POLAR || e.IG_INBOX_TOKEN_HOMESTORY),
    tgClients: Boolean(e.TG_CLIENT_BOT_POLAR || e.TG_CLIENT_BOT_HOMESTORY),
    email: Boolean(e.POSTMARK_TOKEN),
  };
}
