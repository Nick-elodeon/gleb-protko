import Link from "next/link";
import type { ReactNode } from "react";
import type { OwnerLineModel } from "@/components/ui/owner-line";
import { OwnerLine } from "@/components/ui/owner-line";
import { EmptyState } from "@/components/ui/empty-state";
import { BizDot } from "@/components/ui";
import type { TodayFeed } from "@/lib/decisions/today-feed";
import type { AgendaItem } from "@/lib/overview";
import type { AiDay, Checked } from "@/lib/today/ai-day";
import type { Banner2fa } from "@/lib/today/banner";
import type { SetupRow } from "@/lib/today/setup";
import { setupDone } from "@/lib/today/setup";
import { plural } from "@/lib/activity/format";

/** «ИИ за сутки» словами: у каждого числа своё существительное. */
function aiDayText(d: AiDay, waiting: number, blocked: number): string {
  const parts = [
    `выполнено ${d.made} ${plural(d.made, "действие", "действия", "действий")}`,
    `${waiting} ${plural(waiting, "предложение ждёт", "предложения ждут", "предложений ждут")} вашего решения${blocked > 0 ? ` (ещё ${blocked} готовятся)` : ""}`,
  ];
  if (d.cancelled > 0) parts.push(`отменено: ${d.cancelled}`);
  if (d.expired > 0) parts.push(`${d.expired} ${plural(d.expired, "предложение истекло", "предложения истекли", "предложений истекли")} без ответа`);
  return parts.join(" · ");
}
import type { BurnItem } from "@/lib/today/burning";
import { BIZ } from "@/lib/scope";
import { hm } from "@/lib/time";
import { blockedLine } from "@/lib/decisions/blocked-line";

import { SetupBlock } from "./setup-block";
import { TodayFeed as Feed } from "./today-feed";

export type AiNow = { kind: "ok" } | { kind: "paused"; since?: string } | { kind: "exhausted"; limit: string } | { kind: "off" };

export type OwnerTodayProps = {
  line: OwnerLineModel | null;
  feed: TodayFeed;
  setup: SetupRow[] | null;
  banner: Banner2fa | null;
  canBatch: boolean;
  burn: BurnItem[];
  agenda: AgendaItem[];
  aiDay: AiDay;
  checked: Checked;
  ai: AiNow;
  /** `?f=content` и т.п.: какой фильтр ленты открыт сразу. */
  initialChip?: "money" | "clients" | "content" | "ads";
  /** Время проверки для пустой ленты: «07:30». */
  now: Date;
};

/** Пустая лента (03-spec §4.5): честно, с причиной. «Правила ничего не нашли» запрещено. */
export function FeedEmpty({ ai, checked, feed, now }: { ai: AiNow; checked: Checked; feed: TodayFeed; now: Date }): ReactNode {
  if (feed.blocked.length === 0 && feed.cards.length === 0 && ai.kind === "paused") {
    return <EmptyState kind="proposal" title="Предложений нет" text="ИИ на паузе. Правила продолжают работать." action={<Link href="/autopilot/ai" className="btn-primary">Снять паузу</Link>} />;
  }
  if (ai.kind === "exhausted") {
    return <EmptyState kind="proposal" title="Предложений нет" text={`В этом месяце закончился лимит ИИ (${ai.limit}). Правила продолжают работать.`} action={<Link href="/autopilot/ai" className="btn-primary">Поднять лимит</Link>} />;
  }
  if (ai.kind === "off") {
    return <EmptyState kind="not_connected" title="ИИ не подключён" text="Без него предложений «Да/Нет» не будет: останутся цифры и ручная работа." action={<Link href="/autopilot/ai" className="btn-primary">Подключить ИИ</Link>} />;
  }
  const at = checked.lastAt ? hm(checked.lastAt) : null;
  if (feed.blocked.length > 0) {
    // Pending items exist but none can be decided yet: «Всё решено» here would contradict the menu badge.
    return <EmptyState kind="done" title="Сейчас решать нечего" text={`${feed.blocked.length} ${plural(feed.blocked.length, "предложение ИИ ждёт", "предложения ИИ ждут", "предложений ИИ ждут")}, пока будут готовы: строка ниже.`} />;
  }
  return (
    <EmptyState kind="done" title="Всё решено ✓"
      checkedAt={at ? `Сегодня в ${at} ИИ проверил: ${checked.rules.slice(0, 4).map((r) => r.title).join(", ")}. Ничего не требует вас.` : "Сегодня проверок ещё не было."}
      next={`Проверено ${hm(now)}. Следующая сводка завтра в 08:00.`}
      link={checked.rules.length > 0 ? <details className="text-left"><summary className="link cursor-pointer min-h-11">Что проверено</summary><ul className="mt-1 space-y-0.5 text-small text-ink-2">{checked.rules.map((r) => <li key={r.key}>{r.title}: {r.n} {plural(r.n, "раз", "раза", "раз")}</li>)}</ul></details> : undefined} />
  );
}

/** «Сегодня» владельца за `ui.owner_v2` (03-spec §4.2): итог из четырёх чисел → настройка → лента решений → горит → в работе → ИИ за сутки. */
export function OwnerToday(p: OwnerTodayProps) {
  const feed = p.feed;
  const done = p.setup ? setupDone(p.setup) : 0;
  const aside = (
    <>
      <section aria-label="Сегодня в работе" className="hidden space-y-1 sm:block">
        <h2 className="h2">Сегодня в работе</h2>
        {p.agenda.length === 0 ? <p className="text-body text-muted">На сегодня нет визитов, выездов и задач.</p> : (
          <ul className="space-y-1">
            {p.agenda.slice(0, 3).map((it, i) => (
              <li key={i}><Link href={it.href} className="flex min-h-11 items-center gap-2 text-body"><span className="num w-12 shrink-0 font-semibold">{hm(it.at)}</span><BizDot biz={it.biz} /><span className="min-w-0 truncate">{it.title}{it.sub ? ` · ${it.sub}` : ""}</span></Link></li>
            ))}
          </ul>
        )}
        {p.agenda.length > 3 && <Link href="/tasks" className="link min-h-11">Все ({p.agenda.length}) ▸</Link>}
      </section>
      <section aria-label="ИИ за сутки" className="hidden sm:block">
        <h2 className="h2">ИИ за сутки</h2>
        <p className="text-body text-ink-2">{aiDayText(p.aiDay, feed.cards.length, feed.blocked.length)} <Link href="/autopilot" className="link">Журнал</Link></p>
      </section>
    </>
  );
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,880px)_320px]">
      <div className="min-w-0 space-y-6">
        {p.line && p.line.items.length > 0 && <OwnerLine line={p.line} />}
        <Feed feed={{ cards: feed.cards, counts: feed.counts, safe: feed.safe }} canBatch={p.canBatch} initialChip={p.initialChip} empty={<FeedEmpty ai={p.ai} checked={p.checked} feed={feed} now={p.now} />} />
        {blockedLine(feed.blocked) && (
          <p className="text-body text-ink-2">{blockedLine(feed.blocked)!.text} — <Link href={blockedLine(feed.blocked)!.href} className="link">открыть</Link></p>
        )}
        {p.setup && done < p.setup.length && <SetupBlock rows={p.setup} done={done} />}
        {p.banner?.show && (
          <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-warn/40 bg-warn/10 px-4 py-2">
            <span className="min-w-0 flex-1 basis-56 truncate text-body text-ink" title={p.banner.text}>{p.banner.title}</span>
            <Link href={p.banner.cta.href} className="link min-h-11">{p.banner.cta.label}</Link>
          </div>
        )}
        {p.burn.length > 0 && (
          <p className="text-body"><span className="font-semibold">Горит: </span>{p.burn.map((b, i) => <span key={b.key}>{i > 0 ? " · " : ""}<Link href={b.href} className="link">{b.text} ▸</Link></span>)}</p>
        )}
        <nav aria-label="Ещё" className="flex flex-wrap gap-x-4 sm:hidden">
          <Link href="/tasks?view=overdue" className="link min-h-11">Горит ▸</Link><Link href="/tasks" className="link min-h-11">В работе ▸</Link><Link href="/autopilot" className="link min-h-11">ИИ за сутки ▸</Link>
        </nav>
        <div className="space-y-4 xl:hidden">{aside}</div>
      </div>
      <aside className="hidden min-w-0 space-y-4 xl:block">{aside}</aside>
    </div>
  );
}
