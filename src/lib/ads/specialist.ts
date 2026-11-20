/**
 * Кто видит экраны специалиста в рекламе: второй ряд вкладок и тонкие настройки (03-spec §3.3, §10.3 П7).
 * Без `ui.owner_v2` всё как раньше. С флагом: владелец (Глеб) второго ряда не видит ни на одном рекламном экране;
 * видят роли специалиста (SMM, менеджер, администратор) и исполнитель (настройщик из `settings.executors`).
 * Это решение о показе, не о доступе: прямой адрес экрана по-прежнему закрыт правами (`can`).
 */
import type { Session } from "../auth";
import { isExecutor } from "../crm/executor";

export function ownerV2(s: Pick<Session, "features"> | null | undefined, features?: Record<string, boolean>): boolean {
  return (features ?? s?.features)?.["ui.owner_v2"] === true;
}

export async function showSpecialist(s: Pick<Session, "features" | "role" | "userId">, features?: Record<string, boolean>): Promise<boolean> {
  if (!ownerV2(s, features)) return true;
  if (s.role !== "owner") return true;
  return isExecutor(s);
}

/** Экран специалиста целиком (виды, тонкие настройки): владельцу с `ui.owner_v2` он не нужен, ведём на экран владельца. */
export async function redirectUnlessSpecialist(s: Pick<Session, "features" | "role" | "userId">, to: string): Promise<void> {
  if (await showSpecialist(s)) return;
  const { redirect } = await import("next/navigation");
  redirect(to);
}
