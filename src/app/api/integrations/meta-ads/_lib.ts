import { requireSession, type Session } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { requireStepUp } from "@/lib/auth/totp";
import { BindingError } from "@/lib/ads/binding";
import { ConnectError } from "@/lib/integrations/meta/connect";
import { HttpError } from "@/lib/auth";

/** Connections of the ad cabinet: the owner only (`integration.manage`, a global right). */
export async function ownerSession(): Promise<Session> {
  const s = await requireSession("viewer");
  assertCan(s, "integration.manage", {}, "Подключения рекламы меняет только владелец.");
  return s;
}

/** Tokens and binding are dangerous: a fresh step-up (code of the authenticator when 2FA is on), then the matrix check `ads.binding`. */
export async function ownerStepUp(code?: string | null): Promise<Session> {
  const s = await ownerSession();
  await requireStepUp(s, { code });
  assertCan({ ...s, stepUpUntil: Date.now() + 60_000 }, "ads.binding", {}, "Привязку и токены меняет только владелец после подтверждения кодом.");
  return s;
}

/** Service errors keep their readable text and status; everything else falls through to `route()`. */
export function asHttp(e: unknown): never {
  if (e instanceof BindingError || e instanceof ConnectError) throw new HttpError(e.status, e.message);
  throw e;
}
