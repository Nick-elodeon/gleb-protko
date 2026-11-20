/** Проверки «это моё предприятие» для записывающих маршрутов: роль даёт право на действие, а предприятие записи должно входить в доступные человеку. */
import { HttpError, type Session } from "@/lib/auth";
import { can } from "./can";

type Biz = "polar" | "homestory";
const DENY = "Эта запись относится к предприятию, которое вам недоступно.";

/** Запись принадлежит предприятию из списка человека (владелец имеет оба). */
export function assertBiz(s: Pick<Session, "businesses">, business: Biz | null | undefined, message = DENY): void {
  if (business && !s.businesses.includes(business)) throw new HttpError(403, message);
}
/** Клиент может быть в обоих предприятиях: достаточно пересечения. */
export function assertAnyBiz(s: Pick<Session, "businesses">, businesses: readonly string[], message = DENY): void {
  if (businesses.length && !businesses.some((b) => s.businesses.includes(b as Biz))) throw new HttpError(403, message);
}
/** Экран записей Polar: админ Polar и владелец; мастер, SMM и менеджер HomeStory — нет. */
export function assertBookings(s: Session): void {
  if (!can(s, "nav.bookings")) throw new HttpError(403, "Записи Polar вам недоступны.");
}
/** Заказы HomeStory: мастер — только свои, SMM — никаких. */
export function assertOrder(s: Session, o: { assigneeId: string | null }): void {
  if (!can(s, "nav.orders")) throw new HttpError(403, "Заказы HomeStory вам недоступны.");
  if (s.role === "staff" && o.assigneeId !== s.userId) throw new HttpError(403, "Это не ваш заказ.");
}
