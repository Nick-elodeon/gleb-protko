/** Баннер 2FA на «Сегодня»: данные даёт `needs2faBanner` (S1, `lib/auth/step-up`). */
import type { Session } from "@/lib/auth";
import { needs2faBanner } from "@/lib/auth/step-up";

export type Banner2fa = { show: boolean; title: string; text: string; cta: { label: string; href: string } };

export async function twoFaBanner(s: Session): Promise<Banner2fa> {
  const b = await needs2faBanner(s);
  return { show: b.show, title: b.title, text: b.text, cta: b.cta };
}
