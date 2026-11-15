import Link from "next/link";
import { Icon, BizDot, PageHeader, Avatar } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz } from "@/lib/scope";
import { navCounts } from "@/lib/nav-counts";
import { visibleNav } from "@/lib/nav-role";
import { NAV_GROUPS, SETTINGS_ITEMS, visible, countFor } from "@/components/nav-config";
import { ScopeSwitch, BADGE_LABEL } from "@/components/nav";

export const dynamic = "force-dynamic";

const JOB_LABEL: Record<string, string> = { owner: "Владелец", admin: "Администратор", manager: "Менеджер", master: "Мастер", smm: "SMM" };

export default async function More() {
  const [session, scope] = await Promise.all([getSession(), getScope()]);
  const counts = await navCounts(scopeBiz(scope));
  const allowed = visibleNav(session);
  // «Ещё» = все доступные пункты сайдбара с бейджами (SPEC §1.3), в тех же группах и порядке.
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((it) => allowed.includes(it.id) && visible(it, scope)) })).filter((g) => g.items.length);
  const settings = allowed.includes("settings") ? SETTINGS_ITEMS.filter((s) => visible(s, scope)) : [];
  const multi = (session?.businesses.length ?? 2) > 1;
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader title="Ещё" sub={session ? `${session.name}${session.job ? ` · ${JOB_LABEL[session.job] ?? session.job}` : ""}` : undefined} />
      {multi && (
        <section aria-label="Бизнес">
          <h2 className="mb-1.5 px-1 text-xs font-medium text-muted">Бизнес</h2>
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
                  {n > 0 && <span className={`num rounded-full px-1.5 text-[11px] font-semibold text-white ${i.badge === "overdue" ? "bg-bad" : "bg-ink"}`}>{n}<span className="sr-only"> {BADGE_LABEL[i.badge!]}</span></span>}
                  <Icon name="chevron" className="h-4 w-4 text-muted" />
                </Link>
              );
            })}
          </div>
        </section>
      ))}
      {settings.length > 0 && (
        <section aria-label="Настройки">
          <h2 className="mb-1.5 px-1 text-xs font-medium text-muted">Настройки</h2>
          <div className="card divide-y divide-line">
            {settings.map((i) => (
              <Link key={i.href} href={i.href} className="row-link min-h-[52px]">
                <Icon name={i.icon} className="h-5 w-5 text-muted" /><span className="flex-1 font-medium">{i.label}</span>
                {i.only && scope === "all" && <BizDot biz={i.only} />}
                <Icon name="chevron" className="h-4 w-4 text-muted" />
              </Link>
            ))}
            {/* TODO(1C.3): ведёт в /settings/profile, где будет «Привязать Telegram» с кодом */}
            <Link href="/settings#integrations" className="row-link min-h-[52px]">
              <Icon name="telegram" className="h-5 w-5 text-muted" /><span className="flex-1 font-medium">Привязать Telegram</span>
              <Icon name="chevron" className="h-4 w-4 text-muted" />
            </Link>
          </div>
        </section>
      )}
      <form action="/api/auth/logout" method="post">
        <button className="card flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left font-medium text-bad hover:bg-stone/70">
          <Avatar name={session?.name || "?"} size={28} /><span className="flex-1">Выйти</span>
          {session?.name && <span className="max-w-[50%] truncate text-sm font-normal text-muted">{session.name}</span>}
        </button>
      </form>
    </div>
  );
}
