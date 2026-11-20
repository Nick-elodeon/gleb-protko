import { z } from "zod";
import { createSession, markLogin, HttpError, passwordVersion } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { hitRate, ipHash, peekRate, RateLimited } from "@/lib/links/rate-limit";
import { acceptInvite, previewInvite } from "@/lib/team/invites";
import { withLocale } from "@/i18n/server";
import { t } from "@/i18n";

const Body = z.object({
  name: z.string().trim().max(80).optional(),
  password: z.string().min(1).max(200),
  email: z.union([z.literal(""), z.string().trim().max(120)]).optional().nullable(),
});
/** Промахи по ссылке и попытки приёма на один адрес: 20 за 10 минут. Токен в 32 байта не подобрать, но каждый промах — запрос в базу. */
const RATE = { max: 20, windowMs: 10 * 60_000 };

type Ctx = { params: Promise<{ token: string }> };

/** Приём приглашения: имя и пароль → человек создан → сразу вход в его меню. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { token } = await params;
  const key = `invite:ip:${ipHash(req)}`;
  const lim = await peekRate(key, RATE);
  if (!lim.ok) throw new RateLimited(lim.retryAfterSec);
  const pre = await previewInvite(token);
  if (pre.status !== "pending") {
    await hitRate(key, RATE);
    throw new HttpError(410, t("team.err.linkDead"));
  }
  const b = await parseBody(req, Body);
  // Ошибки приёма на языке приглашения (человек ещё не вошёл, его cookie-язык мог быть другим).
  const r = await withLocale(pre.locale, async () => {
    return acceptInvite(token, { name: b.name, password: b.password, email: b.email || null });
  }).catch(async (e) => { await hitRate(key, RATE); throw e; });
  await createSession({ userId: r.user.id, role: r.user.role, name: r.user.name, pv: passwordVersion(r.user.passwordHash), sv: r.user.sessionVersion }, r.locale);
  await markLogin(r.user.id);
  return json({ ok: true, kind: r.kind, login: r.user.email });
});
