/**
 * Данные баннера «Включите двухфакторный вход» (S1/S2, волна 1; рисует П3 на «Сегодня»).
 * Показываем владельцу и менеджерам с флагами «Здоровье» или «Финансы», у кого 2FA выключена. Принудительный вход на мастер
 * настройки — волна 2 за флагом `auth.require_2fa_owner`.
 */
import type { Session } from "../auth";
import { twoFactorEnabled } from "./totp";

export type Needs2faBanner = {
  show: boolean;
  /** Почему именно этому человеку. */
  reason: "owner" | "health" | "finance" | null;
  title: string;
  text: string;
  cta: { label: string; href: string };
};

export const BANNER_2FA_HREF = "/settings/profile#2fa";
const HIDDEN: Needs2faBanner = { show: false, reason: null, title: "", text: "", cta: { label: "", href: BANNER_2FA_HREF } };

/** Pure part: who should have 2FA by role and flags. */
export function mustHave2fa(s: Pick<Session, "role" | "flags">): "owner" | "health" | "finance" | null {
  if (s.role === "owner") return "owner";
  if (s.role === "manager" && s.flags?.health) return "health";
  if (s.role === "manager" && s.flags?.finance) return "finance";
  return null;
}

export async function needs2faBanner(session: Pick<Session, "userId" | "role" | "flags">): Promise<Needs2faBanner> {
  // 2FA больше не обязателен (решение владельца 20.11.2026): баннер не показываем.
  void mustHave2fa; void session;
  return HIDDEN;
  const reason = mustHave2fa(session);
  if (!reason) return HIDDEN;
  if (await twoFactorEnabled(session.userId)) return HIDDEN;
  return {
    show: true, reason,
    title: "Включите вход с кодом",
    text: "Без него нельзя снять стоп, менять доступы и подтверждать опасные действия. Это займёт 2 минуты.",
    cta: { label: "Включить", href: BANNER_2FA_HREF },
  };
}
