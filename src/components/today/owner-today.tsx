import Link from "next/link";
import type { ReactNode } from "react";
import type { OwnerLineModel } from "@/components/ui/owner-line";
import { OwnerLine } from "@/components/ui/owner-line";
import { EmptyState } from "@/components/ui/empty-state";
import { BizDot } from "@/components/ui";
import type { TodayFeed } from "@/lib/decisions/today-feed";
import type { AgendaItem } from "@/lib/overview";
import type { AiDay, Checked } from "@/lib/today/ai-day";
import type { SetupRow } from "@/lib/today/setup";
import { setupDone } from "@/lib/today/setup";
import { plural } from "@/lib/activity/format";
import type { FeedGroup } from "@/lib/decisions/groups";

/**
 * «ИИ за сутки» словами: у каждого числа своё существительное. Round 6: here no «N ждут вашего решения» — that number is
 * «Ждут вас» (groups.ts) and a second, different «ждут» beside it confused the client; this line counts what the AI DID:
 * «ИИ предложил за сутки: 5 · выполнено 3 действия · …».
 */
export function aiDayText(d: AiDay): string {
  const proposed = d.proposed ?? d.made + d.waiting + d.cancelled + d.expired;
  const parts = [t("today.ownerToday.iiPredlozhilZaSutki", { n: proposed }), t("today.ownerToday.vypolnenoDeystvie", { made: d.made })];
  if (d.cancelled > 0) parts.push(t("today.ownerToday.otmeneno", { cancelled: d.cancelled }));
  if (d.expired > 0) parts.push(t("today.ownerToday.predlozhenieIstekloBezOtveta", { expired: d.expired }));
  return parts.join(" · ");
}
import type { BurnItem } from "@/lib/today/burning";
import { BIZ } from "@/lib/scope";
import { hm } from "@/lib/time";
import { blockedLine } from "@/lib/decisions/blocked-line";

import { SetupBlock } from "./setup-block";
import { TodayFeed as Feed } from "./today-feed";
import { t } from "@/i18n";

export type AiNow = { kind: "ok" } | { kind: "paused"; since?: string } | { kind: "exhausted"; limit: string } | { kind: "off" };

export type OwnerTodayProps = {
  line: OwnerLineModel | null;
  feed: TodayFeed;
  setup: SetupRow[] | null;
  canBatch: boolean;
  burn: BurnItem[];
  agenda: AgendaItem[];
  aiDay: AiDay;
  checked: Checked;
  ai: AiNow;
  /** `?f=content` и т.п.: какой фильтр ленты открыт сразу. */
  initialChip?: FeedGroup;
  /** Время проверки для пустой ленты: «07:30». */
  now: Date;
  /** Round 4: «Ждут вас» — the one number of the header, the menu and /decisions, with its parts. */
  waiting?: { total: number; groups: Record<FeedGroup, number> };
};

/** Пустая лента (03-spec §4.5): честно, с причиной. «Правила ничего не нашли» запрещено. */
export function FeedEmpty({ ai, checked, feed, now }: { ai: AiNow; checked: Checked; feed: TodayFeed; now: Date }): ReactNode {
  if (feed.blocked.length === 0 && feed.cards.length === 0 && ai.kind === "paused") {
    return <EmptyState kind="proposal" title={t("today.ownerToday.predlozheniyNet")} text={t("today.ownerToday.iiNaPauzePravila")} action={<Link href="/autopilot/ai" className="btn-primary">{t("common.common.snyatPauzu")}</Link>} />;
  }
  if (ai.kind === "exhausted") {
    return <EmptyState kind="proposal" title={t("today.ownerToday.predlozheniyNet")} text={t("today.ownerToday.vEtomMesyaceZakonchilsya", { limit: ai.limit })} action={<Link href="/autopilot/ai" className="btn-primary">{t("today.ownerToday.podnyatLimit")}</Link>} />;
  }
  if (ai.kind === "off") {
    return <EmptyState kind="not_connected" title={t("common.common.iiNePodklyuchen")} text={t("today.ownerToday.bezNegoPredlozheniyDa")} action={<Link href="/autopilot/ai" className="btn-primary">{t("today.ownerToday.podklyuchitIi")}</Link>} />;
  }
  const at = checked.lastAt ? hm(checked.lastAt) : null;
  if (feed.blocked.length > 0) {
    // Pending items exist but none can be decided yet: «Всё решено» here would contradict the menu badge.
    return <EmptyState kind="done" title={t("today.ownerToday.seychasReshatNechego")} text={t("today.ownerToday.predlozhenieIiZhdetPoka", { length: feed.blocked.length })} />;
  }
  return (
    <EmptyState kind="done" title={t("common.common.vseResheno")}
      checkedAt={at ? t("today.ownerToday.segodnyaVIiProveril", { at, r: checked.rules.slice(0, 4).map((r) => r.title).join(", ") }) : t("today.ownerToday.segodnyaProverokEscheNe")}
      next={t("today.ownerToday.proverenoSleduyuschayaSvodkaZavtra", { now: hm(now) })}
      link={checked.rules.length > 0 ? <details className="text-left"><summary className="link cursor-pointer min-h-11">{t("common.common.chtoProvereno")}</summary><ul className="mt-1 space-y-0.5 text-small text-ink-2">{checked.rules.map((r) => <li key={r.key}>{r.title}: {r.n} {plural(r.n, "раз", "раза", "раз")}</li>)}</ul></details> : undefined} />
  );
}

/** «Сегодня» владельца за `ui.owner_v2` (03-spec §4.2): итог из четырёх чисел → настройка → лента решений → горит → в работе → ИИ за сутки. */
export function OwnerToday(p: OwnerTodayProps) {
  const feed = p.feed;
  const done = p.setup ? setupDone(p.setup) : 0;
  const aside = (
    <>
      <section aria-label={t("today.ownerToday.segodnyaVRabote")} className="hidden space-y-1 sm:block">
        <h2 className="h2">{t("today.ownerToday.segodnyaVRabote")}</h2>
        {p.agenda.length === 0 ? <p className="text-body text-muted">{t("today.ownerToday.naSegodnyaNetVizitov")}</p> : (
          <ul className="space-y-1">
            {p.agenda.slice(0, 3).map((it, i) => (
              <li key={i}><Link href={it.href} className="flex min-h-11 items-center gap-2 text-body"><span className="num w-12 shrink-0 font-semibold">{hm(it.at)}</span><BizDot biz={it.biz} /><span className="min-w-0 truncate">{it.title}{it.sub ? ` · ${it.sub}` : ""}{it.unmarked ? <span className="font-semibold text-warn-text"> · {t("today.ownerToday.neOtmecheno")}</span> : null}</span></Link></li>
            ))}
          </ul>
        )}
        {p.agenda.length > 3 && <Link href="/tasks" className="link min-h-11">{t("today.ownerToday.vse", { length: p.agenda.length })}</Link>}
      </section>
      <section aria-label={t("today.ownerToday.iiZaSutki")} className="hidden sm:block">
        <h2 className="h2">{t("today.ownerToday.iiZaSutki")}</h2>
        <p className="text-body text-ink-2">{aiDayText(p.aiDay)} <Link href="/autopilot" className="link">{t("common.common.zhurnal")}</Link></p>
      </section>
    </>
  );
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,880px)_320px]">
      <div className="min-w-0 space-y-6">
        {p.line && p.line.items.length > 0 && <OwnerLine line={p.line} />}
        <Feed feed={{ cards: feed.cards, counts: feed.counts, safe: feed.safe }} canBatch={p.canBatch} initialChip={p.initialChip} summary={p.waiting} empty={<FeedEmpty ai={p.ai} checked={p.checked} feed={feed} now={p.now} />} />
        {blockedLine(feed.blocked) && (
          <p className="text-body text-ink-2">{blockedLine(feed.blocked)!.text} — <Link href={blockedLine(feed.blocked)!.href} className="link">{t("today.ownerToday.otkryt")}</Link></p>
        )}
        {p.setup && done < p.setup.length && <SetupBlock rows={p.setup} done={done} />}
        {p.burn.length > 0 && (
          <p className="text-body"><span className="font-semibold">{t("today.ownerToday.gorit")}</span>{p.burn.map((b, i) => <span key={b.key}>{i > 0 ? " · " : ""}<Link href={b.href} className="link">{b.text} ▸</Link></span>)}</p>
        )}
        <nav aria-label={t("common.common.esche")} className="flex flex-wrap gap-x-4 sm:hidden">
          <Link href="/tasks?view=overdue" className="link min-h-11">{t("today.ownerToday.gorit2")}</Link><Link href="/tasks" className="link min-h-11">{t("today.ownerToday.vRabote")}</Link><Link href="/autopilot" className="link min-h-11">{t("today.ownerToday.iiZaSutki2")}</Link>
        </nav>
        <div className="space-y-4 xl:hidden">{aside}</div>
      </div>
      <aside className="hidden min-w-0 space-y-4 xl:block">{aside}</aside>
    </div>
  );
}
