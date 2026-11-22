import { and, eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { t } from "@/i18n";

/**
 * Открыть зашифрованное значение из переноса (персональный код, паспорт, банковский счёт). Только владелец; каждое открытие —
 * строка аудита `read_c3`. `type=company&field=account` — номер счёта компании.
 */
export const GET = route(async (req: Request) => {
  const s = await requireSession("owner");
  const u = new URL(req.url);
  const type = u.searchParams.get("type");
  if (type !== "deal" && type !== "company" && type !== "contact") throw new HttpError(400, t("orders.bitrix.api.badType"));
  const id = uuidParam(u.searchParams.get("id"));
  const field = (u.searchParams.get("field") ?? "").slice(0, 120);
  let cipher: string | null = null;
  if (type === "company" && field === "account") {
    const [c] = await db().select({ v: schema.companies.accountEnc }).from(schema.companies).where(eq(schema.companies.id, id));
    cipher = c?.v ?? null;
  } else {
    const V = schema.sensitiveValues;
    const [r] = await db().select({ v: V.cipher }).from(V).where(and(eq(V.entityType, type), eq(V.entityId, id), eq(V.field, field)));
    cipher = r?.v ?? null;
  }
  if (!cipher) throw new HttpError(404, t("orders.bitrix.api.noValue"));
  await withTx((tx) => mutate(tx, { entityType: type, entityId: id, actor: userActor(s.userId), action: "read_c3", changes: { [field]: [null, "revealed"] } }));
  return json({ value: decrypt(cipher) });
});
