import Link from "next/link";
import clsx from "clsx";
import type { ReactNode } from "react";
import { META_PERIODS, PERIOD_LABEL, type MetaPeriod } from "@/lib/ads/meta-view";
import { scriptFreshness, STALE_HOURS } from "@/lib/ads/google-script/payload";
import { GOOGLE_VIEWS, GOOGLE_VIEW_LABEL, type GoogleConnection, type GoogleView } from "@/lib/ads/google-view";
import { num } from "../meta/fmt";

export type GQ = { biz?: string; p?: string; cmp?: string; v?: string; f?: string; q?: string; lang?: string; i?: string };
const DEFAULTS: Record<string, string> = { p: "14d", v: "campaigns", cmp: "prev", f: "all" };
export function ghref(path: string, base: GQ, patch: Partial<GQ>, defaults: Record<string, string> = DEFAULTS): string {
  const m: Record<string, string | undefined> = { ...base, ...patch };
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(m)) if (v && v !== defaults[k]) sp.set(k, v);
  const s = sp.toString();
  return `${path}${s ? `?${s}` : ""}`;
}
export const chip = (on: boolean) => clsx("inline-flex min-h-[44px] shrink-0 items-center rounded-xl px-3 text-sm font-semibold", on ? "bg-ink text-white" : "bg-stone-2 text-ink-2 hover:bg-stone-3");

export type GoogleSection = "overview" | "campaigns" | "keywords" | "queries" | "breakdowns" | "office";
/**
 * Обзор · Кампании · Ключевые слова · Поисковые запросы · Разрезы · Офис маркетологов (MARKETING-PLAN Р-2 + порт раздела Meta).
 * `specialist = false` (владелец с `ui.owner_v2`): без экранов специалиста (ключи и запросы видны внутри кампании).
 */
export function GoogleSubNav({ q, on, specialist = true }: { q: GQ; on: GoogleSection; specialist?: boolean }) {
  const keep = { biz: q.biz, p: q.p };
  const items: [GoogleSection, string, string, boolean][] = [
    ["overview", "Обзор", "/ads/google/overview", true], ["campaigns", "Кампании", "/ads/google", true],
    ["keywords", "Ключевые слова", "/ads/google/keywords", specialist], ["queries", "Поисковые запросы", "/ads/google/queries", specialist],
    ["breakdowns", "Дни, часы, устройства", "/ads/google/breakdowns", true], ["office", "Офис маркетологов", "/ads/google/office", true],
  ];
  return (
    <nav aria-label="Разделы Google" className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0">
      {items.filter((i) => i[3]).map(([k, label, to]) => <Link key={k} href={ghref(to, k === "keywords" ? { biz: q.biz } : keep, {})} aria-current={on === k ? "page" : undefined} className={chip(on === k)}>{label}</Link>)}
    </nav>
  );
}

export function GoogleViewTabs({ q, view }: { q: GQ; view: GoogleView }) {
  return (
    <nav aria-label="Виды кабинета Google" className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0">
      {GOOGLE_VIEWS.map((v) => <Link key={v} href={ghref("/ads/google", q, { v })} aria-current={view === v ? "page" : undefined} className={clsx(chip(view === v), "text-xs sm:text-sm")}>{GOOGLE_VIEW_LABEL[v]}</Link>)}
    </nav>
  );
}

export function GooglePeriodBar({ q, path = "/ads/google", period, compare, defaults }: { q: GQ; path?: string; period: MetaPeriod; compare?: boolean; defaults?: Record<string, string> }) {
  return (
    <div className="-mx-4 mb-4 flex items-center gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0" role="group" aria-label="Период">
      {(META_PERIODS as readonly MetaPeriod[]).map((p) => <Link key={p} href={ghref(path, q, { p }, defaults)} aria-current={period === p ? "true" : undefined} className={chip(period === p)}>{PERIOD_LABEL[p]}</Link>)}
      {compare !== undefined && <Link href={ghref(path, q, { cmp: compare ? "off" : "prev" }, defaults)} aria-pressed={compare} className={clsx(chip(false), "border", compare ? "border-primary text-ink" : "border-line")}>{compare ? "Сравнение: вкл" : "Сравнение: выкл"}</Link>}
    </div>
  );
}

const TIER: Record<string, string> = { explorer: "Explorer", basic: "Basic" };

/** Item 1: access level of the project, operations of the day, accounts, sync, Auto-Apply warning (A7). Never a key. */
export function GoogleConnectionStrip({ c, isOwner, now }: { c: GoogleConnection; isOwner: boolean; now: Date }) {
  const ago = (d: Date | null) => {
    if (!d) return "ещё не было";
    const m = Math.max(0, Math.round((now.getTime() - new Date(d).getTime()) / 60_000));
    return m < 1 ? "только что" : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : `${Math.round(m / 1440)} дн. назад`;
  };
  const link = (to: string, label: string) => <Link href={to} className="font-semibold text-primary hover:underline">{label}</Link>;
  let body: ReactNode;
  let tone = "border-line";
  if (c.state === "none" && c.lastDay) body = <>Данные Google загружены из отчёта или скрипта (последний день {c.lastDay.slice(5).split("-").reverse().join(".")}). Кабинет напрямую не подключён: цифры обновляются, когда вы загружаете отчёт. {isOwner ? link("/marketing/connections", "Настройка") : null}</>;
  else if (c.state === "none") body = <>Google Ads не подключён. {isOwner ? <>{link("/marketing/connections", "Подключить")} · расход можно ввести вручную на «Обзоре».</> : "Подключает владелец; пока расход вводится вручную на «Обзоре»."}</>;
  else if (c.state === "broken") { tone = "border-bad/40 bg-bad/[0.05]"; body = <>Google Ads: доступ не работает, цифры не обновляются. {isOwner ? link("/marketing/connections", "Переподключить") : "Сообщите владельцу: нужно переподключить."}</>; }
  else if (c.state === "script") {
    const accs = c.accounts.map((a) => `${a.name} (${a.externalId}, ${a.currency}, ${a.timezone})`).join("; ");
    const last = c.accounts.map((a) => a.scriptAt).filter((d): d is Date => !!d).sort((a, b) => +new Date(b) - +new Date(a))[0] ?? null;
    const f = scriptFreshness(last, now);
    if (f.state !== "fresh") tone = "border-warn/40 bg-warn/[0.07]";
    body = <>Google Ads через скрипт{accs ? ` · ${accs}` : ""} · получено {ago(last)}.{" "}
      {f.state === "never" ? "Данных от скрипта ещё не было." : f.state === "stale" ? `Данные не приходили больше ${STALE_HOURS} ч: проверьте, что скрипт включён и расписание «каждый час» работает.` : "Данные за сегодня предварительные: Google уточняет их задним числом."}{" "}
      {isOwner && link("/marketing/connections", "Настройка")}</>;
  } else {
    const accs = c.accounts.map((a) => `${a.name} (${a.externalId}, ${a.currency}, ${a.timezone})`).join("; ");
    const syncedAt = c.accounts.map((a) => a.syncedAt).filter((d): d is Date => !!d).sort((a, b) => +new Date(b) - +new Date(a))[0] ?? null;
    body = <>Google Ads: подключено{accs ? ` · ${accs}` : ""} · обновлено {ago(syncedAt)}. Данные за сегодня предварительные: Google уточняет их задним числом.</>;
  }
  const slow = c.ops.level !== "ok";
  return (
    <div className="mb-3 space-y-2">
      <p role="status" className={clsx("rounded-xl border px-3 py-2.5 text-sm text-ink-2", tone)}>{body}</p>
      {c.state !== "none" && c.state !== "script" && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line px-3 py-2 text-xs text-ink-2">
          <span>Уровень доступа: <b>{c.accessLevel === "test" ? "тестовый (боевых данных нет)" : `рабочий, ${TIER[c.tier] ?? c.tier}`}</b></span>
          <span className="num">Операций за сутки: <b>{num(c.ops.used)} / {num(c.ops.limit)}</b> ({String(c.ops.pct).replace(".", ",")} %)</span>
          {slow && <span className="font-semibold text-warn-text">{c.ops.level === "stop" ? "Лимит исчерпан до завтра." : c.ops.level === "essential" ? "Лимит близко: обновляется только главное." : "Лимит близко: обновление реже до завтра."}</span>}
        </p>
      )}
      {c.accessLevel === "test" && <p role="alert" className="rounded-xl border border-bad/40 bg-bad/[0.05] px-3 py-2.5 text-sm">Проект Google Cloud ещё на тестовом уровне: рабочие аккаунты отвечают ошибкой доступа. Подайте заявку на уровень Explorer в Google Ads API Center. {isOwner && link("/marketing/connections", "Что делать")}</p>}
      {c.autoApply?.on && (
        <p role="alert" className="rounded-xl border border-warn/40 bg-warn/[0.07] px-3 py-2.5 text-sm">
          {/* lint-copy-allow: текст M2-3 */}<span className="font-semibold">Включено автоприменение рекомендаций Google ({c.autoApply.types.length}).</span> Google может менять бюджеты, ключи и объявления без вас. Отключите: «Рекомендации → Автоприменение» и снимите все флажки.
        </p>
      )}
      {/* lint-copy-allow: текст M2-3 */}
      {c.accounts.some((a) => a.currency !== "EUR") && <p className="text-xs text-muted">Аккаунт не в евро: суммы в таблице кампаний показаны в валюте аккаунта, итоги сверху пересчитаны в евро по курсу дня.</p>}
      {c.accounts.filter((a) => a.lastError).map((a) => <p key={a.externalId} className="text-xs text-bad-text">{a.name}: {a.lastError}</p>)}
    </div>
  );
}
