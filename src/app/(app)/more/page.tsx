import Link from "next/link";
import { Icon, BizDot, PageHeader } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz } from "@/lib/scope";
import { navCounts } from "@/lib/nav-counts";
import { NAV_GROUPS, SETTINGS_ITEMS, visible, type Counts } from "@/components/nav-config";

export const dynamic = "force-dynamic";

const LABEL: Record<keyof Counts, string> = { inbox: "непрочитанных", tasks: "задач", overdue: "просроченных", approvals: "на согласовании", orders: "новых", outbox: "к отправке" };

export default async function More() {
  const [session, scope] = await Promise.all([getSession(), getScope()]);
  const counts = await navCounts(scopeBiz(scope));
  // Нижняя панель уже даёт Обзор, Инбокс, Контакты и «Заказы/Записи/Задачи» — здесь остальное, но полный список полезнее, чем угадывать.
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((it) => visible(it, scope)) })).filter((g) => g.items.length);
  const settings = SETTINGS_ITEMS.filter((s) => visible(s, scope));
  return (
    <div className="mx-auto max-w-lg space-y-5">
      <PageHeader title="Разделы" sub={scope === "all" ? "Все направления" : scope === "polar" ? "Polar Recovery Club" : "HomeStory"} />
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title}>
          <h2 className="mb-1.5 px-1 text-xs font-medium text-muted">{g.title}</h2>
          <div className="card divide-y divide-line">
            {g.items.map((i) => {
              const n = i.badge ? counts[i.badge] : 0;
              return (
                <Link key={i.href} href={i.href} className="row-link min-h-[52px]">
                  <Icon name={i.icon} className="h-5 w-5 text-muted" />
                  <span className="flex-1 font-medium">{i.label}</span>
                  {i.only && scope === "all" && <BizDot biz={i.only} />}
                  {n > 0 && <span className={`num rounded-full px-1.5 text-[11px] font-semibold text-white ${i.badge === "overdue" ? "bg-bad" : "bg-ink"}`}>{n}<span className="sr-only"> {LABEL[i.badge!]}</span></span>}
                  <Icon name="chevron" className="h-4 w-4 text-muted" />
                </Link>
              );
            })}
          </div>
        </section>
      ))}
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
        </div>
      </section>
      <form action="/api/auth/logout" method="post">
        <button className="card flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left font-medium text-bad hover:bg-stone/70">
          <Icon name="logout" className="h-5 w-5" /><span className="flex-1">Выйти</span>
          {session?.name && <span className="max-w-[50%] truncate text-sm font-normal text-muted">{session.name}</span>}
        </button>
      </form>
    </div>
  );
}
