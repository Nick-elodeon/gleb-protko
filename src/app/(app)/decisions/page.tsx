import Link from "next/link";
import { Icon } from "@/components/ui";
import { ComingSoon } from "@/components/ui/coming-soon";
import { getScope, scopeBiz } from "@/lib/scope";
import { navCounts } from "@/lib/nav-counts";

export const dynamic = "force-dynamic";

/** Заглушка «Решений» (волна 1C). Пока всё, что ждёт человека, лежит на старых местах, и отсюда на них есть прямые ссылки. */
export default async function Decisions() {
  const c = await navCounts(scopeBiz(await getScope()));
  const links = [
    { href: "/tasks?tab=outbox", label: "К отправке", text: "Сообщения и КП, которые нужно отправить вручную", n: c.outbox, icon: "send" },
    { href: "/content/approvals", label: "Контент на согласовании", text: "Посты и сторис, которые ждут вашего решения", n: c.approvals, icon: "image" },
  ];
  return (
    <ComingSoon title="Решения" wave={1} icon="decide"
      lead="Одна очередь всего, что ждёт вашего решения: отправить вручную, проверить задачу, ответить на упоминание, согласовать."
      points={["Отправить вручную: те же кнопки, что сейчас в «К отправке»", "Проверить задачу и принять или вернуть с комментарием", "Упоминания и назначения с ответом прямо из списка", "Согласования автопилота и сбои появятся в волне 2"]}>
      <h2 className="mb-1.5 px-1 text-xs font-medium text-muted">Пока здесь</h2>
      <div className="card divide-y divide-line">
        {links.map((l) => (
          <Link key={l.href} href={l.href} className="row-link min-h-[56px]">
            <Icon name={l.icon} className="h-5 w-5 text-muted" />
            <span className="min-w-0 flex-1"><span className="block font-medium">{l.label}</span><span className="block text-sm text-muted">{l.text}</span></span>
            {l.n > 0 && <span className="num rounded-full bg-ink px-1.5 text-[11px] font-semibold text-white">{l.n}</span>}
            <Icon name="chevron" className="h-4 w-4 text-muted" />
          </Link>
        ))}
      </div>
    </ComingSoon>
  );
}
