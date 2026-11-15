/**
 * Адаптер навигации (пакет 0B ↔ 0A.6). Единственное место, где меню узнаёт о правах и должности.
 * Только сервер: читает сессию и `can()`. Клиентским компонентам (Sidebar, MobileNav, /more) отдаём готовый
 * результат — список видимых id и ключ нижней панели, — поэтому проверка прав не уезжает в браузер.
 *
 * Контракт с 0A (src/lib/auth.ts, src/lib/auth/can.ts): `session.job`, `session.role`, `session.features`, `can(session, "nav.<id>")`.
 * Если сессия без должности (старый токен, тест) — «owner»: меню целиком, как до волны 0.
 */
import { can, NAV_ITEMS, type CanSession, type NavItem as NavId } from "@/lib/auth/can";
import type { Session } from "@/lib/auth";

export type NavItemId = NavId;
/** Ключ нижней панели телефона: должность, а для наблюдателя — роль прав. */
export type BarKey = "owner" | "admin" | "manager" | "master" | "smm" | "viewer";

export function barKey(session: Pick<Session, "role" | "job"> | null | undefined): BarKey {
  if (!session) return "owner";
  if (session.role === "viewer") return "viewer";
  const j = session.job as string | undefined;
  return j === "owner" || j === "admin" || j === "manager" || j === "master" || j === "smm" ? j : session.role === "owner" ? "owner" : "manager";
}

/** Какие пункты меню видит пользователь. Пункт без прав не рисуется вообще (ни серым, ни с замком). */
export function visibleNav(session: Session | null | undefined): NavItemId[] {
  if (!session) return [];
  return NAV_ITEMS.filter((id) => can(session as CanSession, `nav.${id}`));
}
