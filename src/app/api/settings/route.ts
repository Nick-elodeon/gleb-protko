import { z } from "zod";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { requireSession, hashPassword, HttpError, createSession, passwordVersion } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { saveConnection, graph } from "@/lib/instagram";
import { setWebhook } from "@/lib/telegram";
import { getBrand } from "@/lib/posts";
import { requireStepUp } from "@/lib/auth/totp";
import { setExecutorUserId } from "@/lib/crm/executor";
import { setSetting } from "@/lib/settings";

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const Brand = z.object({
  section: z.literal("brand"),
  /** which brand kit is edited; default polar (id 1), homestory is id 2 */
  business: z.enum(["polar", "homestory"]).default("polar"),
  name: z.string().min(1).max(80), handle: z.string().max(60), bookingUrl: z.string().url(), address: z.string().max(120),
  tone: z.string().max(3000), forbiddenClaims: z.string().max(3000),
  colors: z.object({ bg: hex, ink: hex, ice: hex, accent: hex, muted: hex }),
  ctas: z.object({ lv: z.string().max(30), ru: z.string().max(30), en: z.string().max(30) }),
  hashtags: z.array(z.string().max(60)).max(30),
  defaultLanguages: z.array(z.enum(["lv", "ru", "en"])).min(1),
  postingSlots: z.array(z.object({ weekday: z.number().int().min(0).max(6), time: z.string().regex(/^\d{2}:\d{2}$/), format: z.enum(["story", "post", "carousel", "reel"]) })).max(60),
  logoAssetId: z.string().uuid().nullish(),
});
const Instagram = z.object({ section: z.literal("instagram"), igUserId: z.string().min(3), token: z.string().min(20), mode: z.enum(["instagram", "facebook"]) });
const Webhook = z.object({ section: z.literal("telegram-webhook") });
const Password = z.object({ section: z.literal("password"), current: z.string().min(1), password: z.string().min(10) });
const Executor = z.object({ section: z.literal("executor"), userId: z.string().uuid().nullable() });
const MoneySettings = z.object({ section: z.literal("money"), adsVatRefundable: z.boolean() });
const Palette = z.object({ section: z.literal("palette"), palette: z.enum(["current", "proposal"]) });
const Body = z.discriminatedUnion("section", [Brand, Instagram, Webhook, Password, Executor, MoneySettings, Palette]);

export const POST = route(async (req: Request) => {
  const b = Body.parse(await req.json());
  if (b.section === "password") {
    const s = await requireSession("viewer");
    // Wave 4: with 2FA on, changing the password needs a fresh code (step-up, 5 min).
    await requireStepUp(s, { require2fa: false });
    const [u] = await db().select().from(schema.users).where(eq(schema.users.id, s.userId));
    if (!u || !(await bcrypt.compare(b.current, u.passwordHash))) throw new HttpError(400, "Текущий пароль неверный");
    const passwordHash = await hashPassword(b.password);
    await db().update(schema.users).set({ passwordHash }).where(eq(schema.users.id, s.userId));
    // Other sessions are invalidated by the password fingerprint; keep this one signed in.
    await createSession({ userId: u.id, role: u.role, name: u.name, pv: passwordVersion(passwordHash), sv: u.sessionVersion });
    return json({ ok: true });
  }
  await requireSession("owner");
  if (b.section === "money") {
    await setSetting("finance.ads_vat_refundable", b.adsVatRefundable);
    return json({ ok: true });
  }
  if (b.section === "palette") {
    await setSetting("brand.palette", b.palette);
    return json({ ok: true });
  }
  if (b.section === "executor") {
    await setExecutorUserId(b.userId);
    return json({ ok: true });
  }
  if (b.section === "brand") {
    await getBrand(b.business);
    const { section: _s, business, ...rest } = b;
    await db().update(schema.brand).set({ ...rest, logoAssetId: rest.logoAssetId ?? null, updatedAt: new Date() }).where(eq(schema.brand.id, business === "homestory" ? 2 : 1));
    return json({ ok: true });
  }
  if (b.section === "instagram") {
    // Validate the token before saving.
    const conn = { igUserId: b.igUserId, token: b.token, mode: b.mode } as const;
    const me = await graph<{ username?: string; id: string }>(conn, "GET", b.igUserId, { fields: "id,username" }).catch((e) => {
      throw new HttpError(400, `Instagram отклонил токен: ${(e as Error).message}`);
    });
    await saveConnection({ ...conn, username: me.username, expiresAt: b.mode === "instagram" ? new Date(Date.now() + 60 * 86_400_000) : null });
    return json({ ok: true, username: me.username });
  }
  const e = env();
  if (!e.TELEGRAM_BOT_TOKEN || !e.TELEGRAM_WEBHOOK_SECRET) throw new HttpError(400, "Задай TELEGRAM_BOT_TOKEN и TELEGRAM_WEBHOOK_SECRET");
  await setWebhook(`${e.APP_URL}/api/telegram/webhook`, e.TELEGRAM_WEBHOOK_SECRET);
  return json({ ok: true });
});
