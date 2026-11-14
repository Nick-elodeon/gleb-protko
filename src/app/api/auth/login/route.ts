import { z } from "zod";
import { verifyLogin, createSession, HttpError, passwordVersion } from "@/lib/auth";
import { route, json } from "@/lib/http";

const Body = z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1) });
const byEmail = new Map<string, { n: number; until: number }>();
const byIp = new Map<string, { n: number; until: number }>();
const WINDOW = 10 * 60_000;

function hit(m: Map<string, { n: number; until: number }>, key: string) {
  const now = Date.now();
  const cur = m.get(key);
  const next = !cur || cur.until < now ? { n: 1, until: now + WINDOW } : { n: cur.n + 1, until: cur.until };
  m.set(key, next);
  if (m.size > 5000) for (const [k, v] of m) if (v.until < now) m.delete(k);
}
const blocked = (m: Map<string, { n: number; until: number }>, key: string, max: number) => {
  const cur = m.get(key);
  return Boolean(cur && cur.until > Date.now() && cur.n >= max);
};

export const POST = route(async (req: Request) => {
  const { email, password } = Body.parse(await req.json());
  const key = email.toLowerCase();
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  if (blocked(byIp, ip, 20) || blocked(byEmail, `${key}|${ip}`, 5)) {
    throw new HttpError(429, "Слишком много попыток. Подожди 10 минут.");
  }
  const user = await verifyLogin(email, password);
  if (!user) {
    hit(byIp, ip);
    hit(byEmail, `${key}|${ip}`);
    throw new HttpError(401, "Неверный email или пароль");
  }
  byEmail.delete(`${key}|${ip}`);
  await createSession({ userId: user.id, role: user.role, name: user.name, pv: passwordVersion(user.passwordHash) });
  return json({ ok: true });
});
