/**
 * PIN для денег в Telegram (S13, D11). Это НЕ вход в панель и не 2FA: просто подтверждение денег в чате, чтобы потерянный
 * телефон не мог одобрить платёж. PIN задаётся в «Настройки → Профиль», хранится хэшем (scrypt), вводится в чате сообщением
 * (бот сразу его удаляет). Раз в 7 дней: если с последнего верного ввода прошло больше, бот спросит снова.
 * Ошибки копятся (верный ввод их обнуляет): каждые 5 ошибок — блокировка, и она растёт: 15 мин → 1 ч → 24 ч, уведомление в панели.
 * Следующие 5 ошибок после третьей блокировки — PIN снимается, владелец получает «PIN сброшен из-за подбора».
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { User } from "../db/schema";
import { getSetting } from "../settings";
import { withTx } from "../mutate";
import { DEFAULT_MONEY_LIMIT_CENTS } from "./money";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };

export const PIN_VALID_DAYS = 7;
export const PIN_MAX_FAILS = 5;
/** Длительность 1-й, 2-й и 3-й блокировки, минуты. Первая — прежние 15 минут. */
export const PIN_LOCK_STEPS_MIN = [15, 60, 24 * 60] as const;
export const PIN_LOCK_MINUTES = PIN_LOCK_STEPS_MIN[0];
/** Сколько блокировок подряд терпим; следующая серия ошибок снимает PIN. */
export const PIN_MAX_LOCKS = PIN_LOCK_STEPS_MIN.length;
/** Сколько бот ждёт PIN после нажатия «Да». */
export const PIN_PROMPT_MS = 5 * 60_000;
export const PIN_RE = /^\d{4,8}$/;

export type PinFormatError = "format" | "weak";
/** 4–8 цифр; одинаковые цифры и простые ряды (1234, 4321) не принимаем. */
export function pinFormatError(pin: string): PinFormatError | null {
  if (!PIN_RE.test(pin)) return "format";
  if (/^(\d)\1+$/.test(pin)) return "weak";
  const d = [...pin].map(Number);
  const step = d[1] - d[0];
  if ((step === 1 || step === -1) && d.every((x, i) => i === 0 || x - d[i - 1] === step)) return "weak";
  return null;
}

export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(pin, salt, 32, SCRYPT);
  return `${salt.toString("hex")}:${h.toString("hex")}`;
}
export async function checkPinHash(pin: string, stored: string | null | undefined): Promise<boolean> {
  const [saltHex, hashHex] = (stored ?? "").split(":");
  if (!saltHex || !hashHex) return false;
  const h = await scrypt(pin, Buffer.from(saltHex, "hex"), 32, SCRYPT);
  const want = Buffer.from(hashHex, "hex");
  return h.length === want.length && timingSafeEqual(h, want);
}

export type PinState =
  | { state: "none" }
  | { state: "locked"; until: Date }
  | { state: "fresh"; verifiedAt: Date }
  | { state: "needed" };

type PinFields = Pick<User, "tgPinHash" | "tgPinVerifiedAt" | "tgPinLockedUntil">;
export function pinStateOf(u: PinFields, now = new Date()): PinState {
  if (!u.tgPinHash) return { state: "none" };
  if (u.tgPinLockedUntil && u.tgPinLockedUntil.getTime() > now.getTime()) return { state: "locked", until: u.tgPinLockedUntil };
  if (u.tgPinVerifiedAt && now.getTime() - u.tgPinVerifiedAt.getTime() <= PIN_VALID_DAYS * 86_400_000) return { state: "fresh", verifiedAt: u.tgPinVerifiedAt };
  return { state: "needed" };
}

/** Лимит денег в чате: `settings["telegram.money_limit_cents"]`, по умолчанию 300 €. */
export async function moneyLimitCents(): Promise<number> {
  const v = Number(await getSetting("telegram.money_limit_cents").catch(() => DEFAULT_MONEY_LIMIT_CENTS));
  return Number.isFinite(v) && v >= 0 ? Math.round(v) : DEFAULT_MONEY_LIMIT_CENTS;
}

/** Задать (или сменить) PIN. Следующее подтверждение денег в чате спросит его заново. */
export async function setUserPin(userId: string, pin: string): Promise<void> {
  const err = pinFormatError(pin);
  if (err) throw new Error(err);
  const hash = await hashPin(pin);
  await db().update(schema.users).set({ tgPinHash: hash, tgPinSetAt: new Date(), tgPinVerifiedAt: null, tgPinFails: 0, tgPinLockedUntil: null }).where(eq(schema.users.id, userId));
}
export async function clearUserPin(userId: string): Promise<void> {
  await db().update(schema.users).set({ tgPinHash: null, tgPinSetAt: null, tgPinVerifiedAt: null, tgPinFails: 0, tgPinLockedUntil: null }).where(eq(schema.users.id, userId));
}
/** Привязали другой чат или вышли из Telegram: PIN придётся ввести заново. */
export async function resetPinVerified(userId: string): Promise<void> {
  await db().update(schema.users).set({ tgPinVerifiedAt: null }).where(eq(schema.users.id, userId));
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; code: "none" }
  | { ok: false; code: "wrong"; left: number }
  | { ok: false; code: "locked"; until: Date; justLocked: boolean; minutes: number; lockNo: number }
  /** Подбор: после `PIN_MAX_LOCKS` блокировок PIN снят, денежные решения — только в панели, пока человек не задаст новый. */
  | { ok: false; code: "reset" };

/** Проверить PIN из чата. Счётчик ошибок и блок — в одной транзакции (две параллельные попытки не обходят лимит). */
export async function verifyUserPin(userId: string, pin: string, now = new Date()): Promise<VerifyResult> {
  const U = schema.users;
  // Хэш считаем до транзакции, чтобы не держать блокировку строки на время scrypt.
  const [cur] = await db().select({ hash: U.tgPinHash }).from(U).where(eq(U.id, userId));
  if (!cur?.hash) return { ok: false, code: "none" };
  const good = await checkPinHash(pin, cur.hash);
  return withTx(async (tx): Promise<VerifyResult> => {
    const [u] = await tx.select().from(U).where(eq(U.id, userId)).for("update");
    if (!u?.tgPinHash) return { ok: false, code: "none" };
    const lockNo = Math.floor(u.tgPinFails / PIN_MAX_FAILS);
    if (u.tgPinLockedUntil && u.tgPinLockedUntil.getTime() > now.getTime()) return { ok: false, code: "locked", until: u.tgPinLockedUntil, justLocked: false, minutes: PIN_LOCK_STEPS_MIN[Math.max(0, Math.min(lockNo, PIN_MAX_LOCKS) - 1)], lockNo };
    if (good && u.tgPinHash === cur.hash) {
      await tx.update(U).set({ tgPinVerifiedAt: now, tgPinFails: 0, tgPinLockedUntil: null }).where(eq(U.id, userId));
      return { ok: true };
    }
    // Ошибки копятся и после блокировки: следующая серия даёт блок длиннее.
    const fails = u.tgPinFails + 1;
    if (fails % PIN_MAX_FAILS === 0) {
      const n = fails / PIN_MAX_FAILS;
      if (n > PIN_MAX_LOCKS) {
        await tx.update(U).set({ tgPinHash: null, tgPinSetAt: null, tgPinVerifiedAt: null, tgPinFails: 0, tgPinLockedUntil: null }).where(eq(U.id, userId));
        return { ok: false, code: "reset" };
      }
      const minutes = PIN_LOCK_STEPS_MIN[n - 1];
      const until = new Date(now.getTime() + minutes * 60_000);
      await tx.update(U).set({ tgPinFails: fails, tgPinLockedUntil: until }).where(eq(U.id, userId));
      return { ok: false, code: "locked", until, justLocked: true, minutes, lockNo: n };
    }
    await tx.update(U).set({ tgPinFails: fails }).where(eq(U.id, userId));
    return { ok: false, code: "wrong", left: PIN_MAX_FAILS - (fails % PIN_MAX_FAILS) };
  });
}

// ------------------------------------------------------------------ ожидание PIN в чате

/** После «Да» на денежной карточке: что подтверждаем и какое сообщение карточки закрыть. Живёт 5 минут, одно на чат. */
export type PinPrompt = { approvalId: string; action: "ok" | "okc"; cardMessageId: number | null; at: number };
const key = (chatId: string) => `tg.pin:${chatId}`;

export async function setPinPrompt(chatId: string, p: Omit<PinPrompt, "at">): Promise<void> {
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${key(chatId)}, null, ${JSON.stringify({ ...p, at: Date.now() })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
}
export async function getPinPrompt(chatId: string, now = Date.now()): Promise<PinPrompt | null> {
  const r = await db().execute(sql`select value from settings where key = ${key(chatId)} and coalesce(business, '') = '' limit 1`);
  const v = (r as unknown as { value: PinPrompt }[])[0]?.value;
  return v && now - v.at <= PIN_PROMPT_MS ? v : null;
}
export async function clearPinPrompt(chatId: string): Promise<void> {
  await db().execute(sql`delete from settings where key = ${key(chatId)} and coalesce(business, '') = ''`);
}
