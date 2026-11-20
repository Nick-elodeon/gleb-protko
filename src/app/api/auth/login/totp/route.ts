import { z } from "zod";
import { eq } from "drizzle-orm";
import { createSession, markLogin, HttpError, passwordVersion } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { enforceRate, ipHash } from "@/lib/links/rate-limit";
import { checkCodeLimited, clearLoginChallenge, readLoginChallenge, rememberDevice } from "@/lib/auth/totp";

const Body = z.object({ code: z.string().trim().min(6).max(20), remember: z.boolean().optional() });

/** Second sign-in step: code from the authenticator app (or a backup code) after the password. */
export const POST = route(async (req: Request) => {
  const { code, remember } = await parseBody(req, Body);
  await enforceRate(`login:totp:ip:${ipHash(req)}`, { max: 30, windowMs: 10 * 60_000 });
  const ch = await readLoginChallenge();
  if (!ch) throw new HttpError(401, "Время на ввод кода вышло. Введите email и пароль ещё раз.");
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, ch.userId));
  if (!u || !u.active || passwordVersion(u.passwordHash) !== ch.pv) {
    await clearLoginChallenge();
    throw new HttpError(401, "Время на ввод кода вышло. Введите email и пароль ещё раз.");
  }
  if (!(await checkCodeLimited(u.id, code))) throw new HttpError(401, "Код не подошёл. Введите новый код из приложения или резервный код.");
  await clearLoginChallenge();
  if (remember) await rememberDevice(u.id);
  await createSession({ userId: u.id, role: u.role, name: u.name, pv: ch.pv, sv: u.sessionVersion }, u.locale);
  await markLogin(u.id);
  return json({ ok: true });
});
