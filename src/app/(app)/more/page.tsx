import Link from "next/link";
import { Icon, BizDot, PageHeader, Avatar } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz } from "@/lib/scope";
import { navCounts } from "@/lib/nav-counts";
import { visibleNav, barKey } from "@/lib/nav-role";
import { can, type CanSession } from "@/lib/auth/can";
import { NAV_GROUPS, SETTINGS_ITEMS, visible, countFor, menuV2, allSections, allLabel, moreLabel } from "@/components/nav-config";
import { ScopeSwitch, BADGE_LABEL } from "@/components/nav";
import { t } from "@/i18n";
import { initLocale } from "@/i18n/server";

export const dynamic = "force-dynamic";

const JOB_LABEL: Record<string, string> = { get owner() { return t("common.more.vladelec"); }, get admin() { return t("common.more.administrator"); }, get manager() { return t("common.more.menedzher"); }, get master() { return t("common.more.master"); }, smm: "SMM" };

export default async function More() {
  await initLocale(); // язык пользователя для t(): при переходе между страницами раскладка не перерисовывается
  const [session, scope] = await Promise.all([getSession(), getScope()]);
  const counts = await navCounts(scopeBiz(scope));
  const allowed = visibleNav(session);
  // «Ещё» = все доступные пункты сайдбара с бейджами (SPEC §1.3), в тех же группах и порядке.
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((it) => allowed.includes(it.id) && visible(it, scope)) })).filter((g) => g.items.length);
  const settings = allowed.includes("settings") ? SETTINGS_ITEMS.filter((s) => visible(s, scope)) : [];
  const multi = (session?.businesses.length ?? 2) > 1;
  if (session?.features["ui.owner_v2"] === true) return <MoreV2 session={session} scope={scope} counts={counts} allowed={allowed} multi={multi} settings={settings} />;
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader title={t("common.common.esche")} sub={session ? `${session.name}${session.job ? ` · ${JOB_LABEL[session.job] ?? session.job}` : ""}` : undefined} />
      {multi && (
        <section aria-label={t("common.more.biznes")}>
          <h2 className="mb-1.5 px-1 text-xs font-medium text-muted">{t("common.more.biznes")}</h2>
          <ScopeSwitch scope={scope} />
        </section>
      )}
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title}>
          <h2 className="mb-1.5 px-1 text-xs font-medium text-muted">{g.title}</h2>
          <div className="card divide-y divide-line">
            {g.items.map((i) => {
              const n = countFor(counts, i.badge);
              return (
                <Link key={i.href} href={i.href} className="row-link min-h-[52px]">
                  <Icon name={i.icon} className="h-5 w-5 text-muted" />
                  <span className="flex-1 font-medium">{i.label}</span>
                  {i.only && scope === "all" && <BizDot biz={i.only} />}
                  {n > 0 && <span className={`num rounded-full px-1.5 text-micro font-semibold text-white ${i.badge === "overdue" ? "bg-bad" : "bg-ink"}`}>{n}<span className="sr-only"> {BADGE_LABEL[i.badge!]}</span></span>}
                  <Icon name="chevron" className="h-4 w-4 text-muted" />
                </Link>
              );
            })}
          </div>
        </section>
      ))}
      {settings.length > 0 && (
        <section aria-label={t("common.more.nastroyki")}>
          <h2 className="mb-1.5 px-1 text-xs font-medium text-muted">{t("common.more.nastroyki")}</h2>
          <div className="card divide-y divide-line">
            {settings.map((i) => (
              <Link key={i.href} href={i.href} className="row-link min-h-[52px]">
                <Icon name={i.icon} className="h-5 w-5 text-muted" /><span className="flex-1 font-medium">{i.label}</span>
                {i.only && scope === "all" && <BizDot biz={i.only} />}
                <Icon name="chevron" className="h-4 w-4 text-muted" />
              </Link>
            ))}
            <Link href="/settings/profile#telegram" className="row-link min-h-[52px]">
              <Icon name="telegram" className="h-5 w-5 text-muted" /><span className="flex-1 font-medium">{t("common.more.privyazatTelegram")}</span>
              <Icon name="chevron" className="h-4 w-4 text-muted" />
            </Link>
          </div>
        </section>
      )}
      <form action="/api/auth/logout" method="post">
        <button className="card flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left font-medium text-bad-text hover:bg-stone/70">
          <Avatar name={session?.name || "?"} size={28} /><span className="flex-1">{t("common.more.vyyti")}</span>
          {session?.name && <span className="max-w-[50%] truncate text-sm font-normal text-muted">{session.name}</span>}
        </button>
      </form>
    </div>
  );
}

/**
 * `ui.owner_v2` (D3): «Ещё» = пункты, которых нет в главном меню, и «Все разделы» — плоский список, который строится
 * из `nav-config` и `can()`. Собственных текстов и дизайна у списка нет: новая страница появляется здесь, когда её добавили в конфиг.
 */
function MoreV2({ session, scope, counts, allowed, multi, settings }: {
  session: NonNullable<Awaited<ReturnType<typeof getSession>>>; scope: Awaited<ReturnType<typeof getScope>>;
  counts: Awaited<ReturnType<typeof navCounts>>; allowed: ReturnType<typeof visibleNav>; multi: boolean; settings: (typeof SETTINGS_ITEMS);
}) {
  const more = menuV2(barKey(session), allowed, scope).more;
  const sections = allSections(allowed, scope, session.features, (a) => can(session as CanSession, a as Parameters<typeof can>[1]));
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader title={allLabel()} sub={`${session.name}${session.job ? ` · ${JOB_LABEL[session.job] ?? session.job}` : ""}`} />
      {multi && (
        <section aria-label={t("common.more.biznes")}>
          <h2 className="mb-1.5 px-1 text-small font-medium text-muted">{t("common.more.biznes")}</h2>
          <ScopeSwitch scope={scope} />
        </section>
      )}
      {more.length > 0 && (
        <section aria-label={moreLabel()}>
          <h2 className="mb-1.5 px-1 text-small font-medium text-muted">{moreLabel()}</h2>
          <div className="card divide-y divide-line">
            {more.map((i) => {
              const n = countFor(counts, i.badge);
              return (
                <Link key={i.id} href={i.href} className="row-link min-h-[52px]">
                  <Icon name={i.icon} className="h-5 w-5 text-muted" />
                  <span className="min-w-0 flex-1"><span className="block font-medium">{i.label}</span>{i.hint && <span className="block truncate text-small text-muted">{i.hint}</span>}</span>
                  {n > 0 && <span className={`num rounded-full px-1.5 text-micro font-semibold text-white ${i.badge === "overdue" ? "bg-bad" : "bg-ink"}`}>{n}<span className="sr-only"> {BADGE_LABEL[i.badge!]}</span></span>}
                  <Icon name="chevron" className="h-4 w-4 text-muted" />
                </Link>
              );
            })}
          </div>
        </section>
      )}
      <section aria-label={allLabel()} className="space-y-4">
        {sections.map((g) => (
          <div key={g.id} role="group" aria-label={g.title}>
            <h2 className="mb-1.5 px-1 text-small font-medium text-muted">{g.title}</h2>
            <div className="card divide-y divide-line">
              {g.rows.map((r) => (
                <Link key={r.href} href={r.href} className="row-link min-h-[48px]">
                  <span className="flex-1 font-medium">{r.label}</span>
                  {(r.only ?? g.only) && scope === "all" && <BizDot biz={(r.only ?? g.only)!} />}
                  <Icon name="chevron" className="h-4 w-4 text-muted" />
                </Link>
              ))}
            </div>
          </div>
        ))}
      </section>
      {allowed.includes("settings") && (
        <section aria-label={t("common.more.nastroyki")}>
          <h2 className="mb-1.5 px-1 text-small font-medium text-muted">{t("common.more.nastroyki")}</h2>
          <div className="card divide-y divide-line">
            {settings.map((i) => (
              <Link key={i.href} href={i.href} className="row-link min-h-[52px]">
                <Icon name={i.icon} className="h-5 w-5 text-muted" /><span className="flex-1 font-medium">{i.label}</span>
                {i.only && scope === "all" && <BizDot biz={i.only} />}
                <Icon name="chevron" className="h-4 w-4 text-muted" />
              </Link>
            ))}
            <Link href="/settings/profile#telegram" className="row-link min-h-[52px]">
              <Icon name="telegram" className="h-5 w-5 text-muted" /><span className="flex-1 font-medium">{t("common.more.privyazatTelegram")}</span>
              <Icon name="chevron" className="h-4 w-4 text-muted" />
            </Link>
          </div>
        </section>
      )}
      <form action="/api/auth/logout" method="post">
        <button className="card flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left font-medium text-bad-text hover:bg-stone/70 focus-visible:ring-2 focus-visible:ring-ink">
          <Avatar name={session.name || "?"} size={28} /><span className="flex-1">{t("common.more.vyyti")}</span>
          {session.name && <span className="max-w-[50%] truncate text-body font-normal text-muted">{session.name}</span>}
        </button>
      </form>
    </div>
  );
}
