import { z } from "zod";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { setSetting } from "@/lib/settings";
import { rateLimit } from "@/lib/content/editor/guard";
import { clearUserPin, moneyLimitCents, pinFormatError, setUserPin } from "@/lib/tgpult/pin";
import { eur } from "@/lib/tgpult/money";
import { pinApiError, type PinApiError } from "@/lib/tgpult/pin-errors";
import { normalizeLocale } from "@/lib/locale";

/**
 * PIN для денег в Telegram (S13, D11). Задаётся и снимается только с паролем от панели (чужой открытый экран PIN не поменяет).
 * Лимит денег в чате (300 € по умолчанию) меняет только владелец. Это не 2FA панели.
 */
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set"), pin: z.string().trim().max(16), password: z.string().min(1).max(200) }),
  z.object({ op: z.literal("remove"), password: z.string().min(1).max(200) }),
  z.object({ op: z.literal("limit"), euros: z.number().min(0).max(100_000) }),
]);

const state = async (userId: string) => {
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  return { pinSet: !!u?.tgPinHash, setAt: u?.tgPinSetAt ?? null, limitCents: await moneyLimitCents() };
};

export const GET = route(async () => {
  const s = await requireSession("viewer");
  return json(await state(s.userId));
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, Body);
  const [me] = await db().select().from(schema.users).where(eq(schema.users.id, s.userId));
  const L = normalizeLocale(me?.locale);
  const fail = (code: PinApiError, status = 400) => json({ error: pinApiError(L, code) }, status);

  if (b.op === "limit") {
    if (s.role !== "owner") return fail("owner", 403);
    const cents = Math.round(b.euros * 100);
    await withTx(async (tx) => {
      await setSetting("telegram.money_limit_cents", cents);
      await mutate(tx, { entityType: "settings", entityId: "telegram.money_limit_cents", actor: userActor(s.userId), changes: { limit: [null, eur(cents)] } });
    });
    return json(await state(s.userId));
  }

  try { rateLimit(`tg-pin:${s.userId}`, 10, 10 * 60_000); } catch { return fail("many", 429); }
  if (!me || !(await bcrypt.compare(b.password, me.passwordHash))) return fail("password", 403);

  if (b.op === "remove") {
    await clearUserPin(s.userId);
    await withTx((tx) => mutate(tx, { entityType: "user", entityId: s.userId, actor: userActor(s.userId), changes: { telegramPin: ["set", null] } }));
    return json(await state(s.userId));
  }
  const bad = pinFormatError(b.pin);
  if (bad) return fail(bad);
  const had = !!me.tgPinHash;
  await setUserPin(s.userId, b.pin);
  await withTx((tx) => mutate(tx, { entityType: "user", entityId: s.userId, actor: userActor(s.userId), changes: { telegramPin: [had ? "set" : null, "set"] } }));
  return json(await state(s.userId));
});
