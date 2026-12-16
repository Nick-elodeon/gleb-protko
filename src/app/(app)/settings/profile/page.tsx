import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { telegramConfigured } from "@/lib/notify/telegram";
import { PageHeader } from "@/components/ui";
import { PasswordForm } from "../forms";
import { ProfileForm, TelegramLink } from "./_components/profile-form";
import { TelegramPin } from "./_components/telegram-pin";
import { PushCard } from "./_components/push-card";
import { moneyLimitCents } from "@/lib/tgpult/pin";
import { twoFactorState } from "@/lib/auth/totp";
import { TwoFactorSettings } from "@/components/security/two-factor";

export const dynamic = "force-dynamic";

/** Профиль (SPEC §3.19, 1C.3 + 1C.6, 4-0): имя, язык, «Привязать Telegram», режим уведомлений, тихие часы, пароль. */
export default async function Profile() {
  const s = await getSession();
  if (!s) redirect("/login");
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, s.userId));
  // Решение владельца 20.11: двухфакторный вход не предлагаем и не требуем. Раздел виден только тому, кто включил его раньше (чтобы мог выключить).
  const tf0 = s.role === "owner" ? await twoFactorState(s.userId) : null;
  const tf = tf0?.enabled ? tf0 : null;
  return (
    <div className="page-form space-y-6">
      <PageHeader title="Профиль" back={{ href: "/settings", label: "Настройки" }} sub={u.email} />
      <section id="telegram" className="space-y-2">
        <h2 className="h2">Telegram</h2>
        <TelegramLink linked={!!u.telegramChatId} configured={telegramConfigured()} />
      </section>
      <section id="telegram-pin" className="space-y-2">
        <TelegramPin pinSet={!!u.tgPinHash} setAt={u.tgPinSetAt?.toISOString() ?? null} limitEuros={Math.round((await moneyLimitCents()) / 100)} isOwner={s.role === "owner"} />
      </section>
      <section id="push" className="space-y-2">
        <h2 className="h2">Телефон и браузер</h2>
        <PushCard />
      </section>
      <ProfileForm me={{ name: u.name, locale: u.locale, notifyMode: u.notifyMode, quietHours: u.quietHours }} />
      {can(s, "ads.read") && (
        <p className="text-sm"><a className="text-primary underline" href="/settings/profile/notifications">Уведомления маркетинга по типам</a></p>
      )}
      <section className="space-y-2">
        <h2 className="h2">Пароль</h2>
        <PasswordForm />
      </section>
      {tf && (
        <section id="2fa" className="space-y-2">
          <h2 className="h2">Двухфакторный вход</h2>
          <TwoFactorSettings state={{ ...tf, enabledAt: tf.enabledAt?.toISOString() ?? null }} />
        </section>
      )}
    </div>
  );
}
