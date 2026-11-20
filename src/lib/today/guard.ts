import { HttpError, type Session } from "../auth";
import { BookingError } from "../crm/bookings";
import { t } from "@/i18n";

/** Администратор Polar (job «admin»), менеджер и владелец отмечают визиты и принимают оплату. Мастер и SMM — нет. */
export function assertFrontDesk(s: Session): void {
  const ok = s.role === "owner" || s.role === "manager" || (s.job === "admin" && s.businesses.includes("polar"));
  if (!ok) throw new HttpError(403, t("today.guard.otmechatVizityMozhetAdministrator"));
}

/** Ошибки сервиса записей → читаемый HTTP-ответ (у `BookingError` поле `status`, а не `httpStatus`). */
export async function asHttp<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof BookingError) throw new HttpError(e.status, e.message);
    throw e;
  }
}
