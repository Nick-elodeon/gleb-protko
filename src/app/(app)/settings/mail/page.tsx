import { redirect } from "next/navigation";
import { formatInTimeZone } from "date-fns-tz";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { env } from "@/lib/env";
import { PageHeader } from "@/components/ui";
import { MailPanel } from "@/components/settings/mail-panel";
import { listMailboxes } from "@/lib/mail/creds";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** «Настройки → Почта»: ящики Gmail / Google Workspace для писем клиентам (адрес + пароль приложения). Только владелец. */
export default async function MailSettings() {
  const s = await getSession();
  if (!s) redirect("/login");
  const head = <PageHeader title={t("mail.page.title")} back={{ href: "/settings", label: t("mail.page.back") }} />;
  if (!can(s, "integration.manage", {})) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("mail.page.ownerOnly")}</div></div>;
  const tz = env().TZ_BUSINESS;
  const at = (v: string | null) => (v ? formatInTimeZone(new Date(v), tz, "dd.MM.yyyy HH:mm") : null);
  const boxes = (await listMailboxes()).map((b) => ({ ...b, lastPollAt: at(b.lastPollAt), checkedAt: at(b.checkedAt) }));
  return (
    <div className="page-form space-y-5">
      {head}
      <MailPanel mailboxes={boxes} postmark={Boolean(env().POSTMARK_TOKEN)} />
    </div>
  );
}
