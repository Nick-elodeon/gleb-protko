/**
 * Баннер 2FA на «Сегодня». TODO(П6): когда `needs2faBanner` из `@/lib/auth/step-up` появится в ветке — заменить тело на его вызов
 * (запрос записан в audit/05-requests.md). Пока простая проверка: у владельца нет подтверждённого `user_totp`.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";

export type Banner2fa = { show: boolean; title: string; text: string; cta: { label: string; href: string } };

export async function twoFaBanner(s: Session): Promise<Banner2fa> {
  const none: Banner2fa = { show: false, title: "", text: "", cta: { label: "", href: "" } };
  if (s.role !== "owner") return none;
  const [t] = await db().select({ at: schema.userTotp.enabledAt }).from(schema.userTotp).where(and(eq(schema.userTotp.userId, s.userId), isNotNull(schema.userTotp.enabledAt)));
  if (t) return none;
  return {
    show: true, title: "Включите вход с кодом (2FA)",
    text: "Без кода нельзя снять «Стоп всё», закрыть месяц и удалять данные клиентов. Это занимает 2 минуты.",
    cta: { label: "Включить", href: "/settings#security" },
  };
}
