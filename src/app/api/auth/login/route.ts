import { z } from "zod";
import { verifyLogin, createSession, markLogin, HttpError, passwordVersion } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { clearRate, hitRate, ipHash, peekRate, RateLimited } from "@/lib/links/rate-limit";
import { deviceRemembered, issueLoginChallenge, twoFactorEnabled } from "@/lib/auth/totp";

const Body = z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1) });
const WINDOW = 10 * 60_000;
/** Failed attempts only (as before wave 4, but in `rate_limits`: survives restarts, shared by all web processes). */
const LOGIN_IP_RATE = { max: 20, windowMs: WINDOW };
const LOGIN_ACCOUNT_RATE = { max: 5, windowMs: WINDOW };

export const POST = route(async (req: Request) => {
  const { email, password } = Body.parse(await req.json());
  const ip = ipHash(req);
  const ipKey = `login:ip:${ip}`;
  const acctKey = `login:acct:${email.toLowerCase()}|${ip}`;
  const [a, b] = await Promise.all([peekRate(ipKey, LOGIN_IP_RATE), peekRate(acctKey, LOGIN_ACCOUNT_RATE)]);
  if (!a.ok || !b.ok) throw new RateLimited(Math.max(a.retryAfterSec, b.retryAfterSec));
  const user = await verifyLogin(email, password);
  if (!user) {
    await Promise.all([hitRate(ipKey, LOGIN_IP_RATE), hitRate(acctKey, LOGIN_ACCOUNT_RATE)]);
    throw new HttpError(401, "Неверный email или пароль");
  }
  await clearRate(acctKey);
  const pv = passwordVersion(user.passwordHash);
  // 2FA (wave 4): the session starts only after the code, unless this device was remembered.
  if ((await twoFactorEnabled(user.id)) && !(await deviceRemembered(user.id))) {
    await issueLoginChallenge(user.id, pv);
    return json({ ok: true, twoFactor: true });
  }
  await createSession({ userId: user.id, role: user.role, name: user.name, pv, sv: user.sessionVersion }, user.locale);
  await markLogin(user.id);
  return json({ ok: true });
});
