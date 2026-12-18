import type { Metadata } from "next";
import { previewInvite } from "@/lib/team/invites";
import { initLocale, withLocale } from "@/i18n/server";
import { t } from "@/i18n";
import { JOBS } from "@/lib/db/schema";
import { InviteForm } from "./form";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Gleb Protko", robots: { index: false, follow: false }, referrer: "no-referrer" };

const JOB_KEY = (j: string) => {
  switch (j) {
    case "admin": return t("team.job.admin");
    case "manager": return t("team.job.manager");
    case "master": return t("team.job.master");
    case "smm": return t("team.job.smm");
    default: return t("team.job.owner");
  }
};

function Frame({ children, lang }: { children: React.ReactNode; lang: string }) {
  return (
    <div lang={lang} className="relative flex min-h-screen items-center justify-center px-4">
      <div aria-hidden className="absolute inset-0 grid grid-cols-2">
        <div className="bg-[linear-gradient(160deg,#E6F0FC,#C9DEF7)]" />
        <div className="bg-[linear-gradient(200deg,#E6EFE9,#C8D8CD)]" />
      </div>
      <div className="relative w-full max-w-sm rounded-2xl border border-line bg-white p-7 shadow-pop">
        <div className="mb-5">
          <div className="text-title text-ink">Gleb Protko</div>
          <div className="mt-2 flex h-[3px] w-24 overflow-hidden rounded-full"><span className="flex-1 bg-polar" /><span className="flex-1 bg-home" /></div>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Страница приглашения: человек задаёт имя и пароль и сразу попадает в своё меню. Закрытая ссылка и неизвестная выглядят одинаково. */
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const pre = await previewInvite(token);
  if (pre.status !== "pending") {
    const lang = await initLocale();
    return <Frame lang={lang}><h1 className="h2">{t("team.accept.deadTitle")}</h1><p className="mt-2 text-body text-muted">{t("team.accept.deadText")}</p></Frame>;
  }
  const inv = pre.invite;
  const known = (JOBS as readonly string[]).includes(inv.job);
  // a password reset: show the login it is for, so the browser saves the password under the right email
  const login = inv.kind === "reset" && inv.userId ? (await db().select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, inv.userId)))[0]?.email ?? null : null;
  return withLocale(pre.locale, () => (
    <Frame lang={pre.locale}>
      <h1 className="h2">{inv.kind === "reset" ? t("team.accept.resetTitle") : t("team.accept.title")}</h1>
      <p className="mt-1 text-body text-muted">{inv.kind === "reset" ? t("team.accept.resetLead", { name: inv.nameHint }) : t("team.accept.lead", { job: known ? JOB_KEY(inv.job) : "" })}</p>
      <InviteForm token={token} kind={inv.kind} nameHint={inv.nameHint} login={login} s={{
        login: t("team.accept.login"), loginHint: t("team.accept.loginHint"),
        name: t("team.accept.name"), email: t("team.accept.email"), emailHint: t("team.accept.emailHint"), password: t("team.accept.password"), repeat: t("team.accept.repeat"),
        passwordHint: t("team.accept.passwordHint"), mismatch: t("team.accept.mismatch"), submit: inv.kind === "reset" ? t("team.accept.submitReset") : t("team.accept.submit"),
        network: t("team.err.network"), short: t("team.err.shortPassword", { n: 10 }), needName: t("team.err.needName"),
      }} />
    </Frame>
  ));
}
