import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { telegramConfigured } from "@/lib/notify/telegram";
import { PageHeader } from "@/components/ui";
import { PasswordForm } from "../forms";
import { ProfileForm, TelegramLink } from "./_components/profile-form";

export const dynamic = "force-dynamic";

/** Профиль (SPEC §3.19, 1C.3 + 1C.6): имя, язык, «Привязать Telegram», режим уведомлений, тихие часы, пароль. */
export default async function Profile() {
  const s = await getSession();
  if (!s) redirect("/login");
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, s.userId));
  return (
    <div className="page-form space-y-6">
      <PageHeader title="Профиль" back={{ href: "/settings", label: "Настройки" }} sub={u.email} />
      <section id="telegram" className="space-y-2">
        <h2 className="h2">Telegram</h2>
        <TelegramLink linked={!!u.telegramChatId} configured={telegramConfigured()} />
      </section>
      <ProfileForm me={{ name: u.name, locale: u.locale, notifyMode: u.notifyMode, quietHours: u.quietHours }} />
      <section className="space-y-2">
        <h2 className="h2">Пароль</h2>
        <PasswordForm />
      </section>
    </div>
  );
}
