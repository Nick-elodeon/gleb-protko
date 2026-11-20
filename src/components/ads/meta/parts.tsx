import Link from "next/link";
import clsx from "clsx";
import type { ReactNode } from "react";
import { StatusPill } from "@/components/ui/index";
import { META_PERIODS, META_VIEWS, PERIOD_LABEL, VIEW_LABEL, type ConnectionInfo, type MetaPeriod, type MetaView } from "@/lib/ads/meta-view";
import type { Light } from "@/lib/ads/assess";
import { statusRu, statusTone } from "./fmt";

/** Query string of the screen: values equal to the default are not written (12-ux-screens §1.3). */
export type Q = { biz?: string; p?: string; cmp?: string; v?: string; st?: string; q?: string; prob?: string; lang?: string; dim?: string };
export function href(base: Q, patch: Partial<Q>): string {
  const m: Record<string, string | undefined> = { ...base, ...patch };
  const defaults: Record<string, string> = { p: "14d", v: "campaigns", cmp: "prev", st: "all", dim: "age_gender" };
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(m)) if (v && v !== defaults[k]) sp.set(k, v);
  const s = sp.toString();
  return `/ads/meta${s ? `?${s}` : ""}`;
}

const chip = (on: boolean) => clsx("inline-flex min-h-[44px] shrink-0 items-center rounded-xl px-3 text-sm font-semibold", on ? "bg-ink text-white" : "bg-stone-2 text-ink-2 hover:bg-stone-3");

export function ViewTabs({ q, view, allowed }: { q: Q; view: MetaView; allowed: readonly MetaView[] }) {
  return (
    <nav aria-label="Разделы кабинета Meta" className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0">
      {META_VIEWS.filter((v) => allowed.includes(v)).map((v) => <Link key={v} href={href(q, { v })} aria-current={view === v ? "page" : undefined} className={chip(view === v)}>{VIEW_LABEL[v]}</Link>)}
    </nav>
  );
}

export function PeriodBar({ q, period, compare }: { q: Q; period: MetaPeriod; compare: boolean }) {
  return (
    <div className="-mx-4 mb-4 flex items-center gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0" role="group" aria-label="Период">
      {(META_PERIODS as readonly MetaPeriod[]).map((p) => <Link key={p} href={href(q, { p })} aria-current={period === p ? "true" : undefined} className={chip(period === p)}>{PERIOD_LABEL[p]}</Link>)}
      <Link href={href(q, { cmp: compare ? "off" : "prev" })} aria-pressed={compare} className={clsx(chip(false), "border", compare ? "border-primary text-ink" : "border-line")}>{compare ? "Сравнение: вкл" : "Сравнение: выкл"}</Link>
    </div>
  );
}

const LIGHT: Record<Light, { dot: string; label: string }> = { green: { dot: "bg-ok", label: "в норме" }, yellow: { dot: "bg-warn", label: "внимание" }, red: { dot: "bg-bad", label: "проблема" }, grey: { dot: "bg-muted/50", label: "нет вывода" } };
/** Dot + word + sentence: colour is never the only carrier of the verdict. */
export function LightLine({ light, text }: { light: Light; text: string }) {
  return (
    <p className="flex items-start gap-2 text-sm text-ink-2">
      <span className={clsx("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", LIGHT[light].dot)} aria-hidden /><span className="sr-only">{LIGHT[light].label}: </span><span>{text}</span>
    </p>
  );
}

export const StatusChip = ({ status }: { status: string | null }) => (status ? <StatusPill tone={statusTone(status)}>{statusRu(status)}</StatusPill> : null);

/** The connection line (B.1 item 1): what is connected, how fresh, what to do. */
export function ConnectionStrip({ c, isOwner, now }: { c: ConnectionInfo; isOwner: boolean; now: Date }) {
  const ago = (d: Date | null) => {
    if (!d) return "ещё не было";
    const m = Math.max(0, Math.round((now.getTime() - new Date(d).getTime()) / 60_000));
    return m < 1 ? "только что" : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : `${Math.round(m / 1440)} дн. назад`;
  };
  const link = (to: string, label: string) => <Link href={to} className="font-semibold text-primary hover:underline">{label}</Link>;
  let body: ReactNode;
  let tone = "border-line";
  if (c.state === "none") {
    body = <>Не подключено: работаем на данных из файла{c.csvLastDay ? `, последняя загрузка за ${c.csvLastDay}` : ""}. {link("/ads", "Загрузить CSV")}{isOwner && <> · {link("/marketing/connections", "Подключить")}</>}</>;
  } else if (c.state === "broken") {
    tone = "border-bad/40 bg-bad/[0.05]";
    body = <>Meta Ads: подключение не работает, цифры не обновляются. {isOwner ? link("/marketing/connections", "Переподключить") : "Сообщите владельцу: нужно переподключить."}</>;
  } else {
    body = <>Meta Ads: подключено{c.accounts.length ? <> · {c.accounts.map((a) => `${a.name} (${a.externalId})`).join(", ")}</> : null} · обновлено {ago(c.apiSyncedAt)}. Данные за сегодня предварительные: Meta уточняет их до 28 дней.</>;
  }
  return (
    <div className="mb-3 space-y-2">
      <p role="status" className={clsx("rounded-xl border px-3 py-2.5 text-sm text-ink-2", tone)}>{body}</p>
      {c.fxBlocked.map((f) => (
        <p key={f.currency} role="alert" className="rounded-xl border border-bad/40 bg-bad/[0.05] px-3 py-2.5 text-sm">
          <span className="font-semibold">Нужен курс {f.currency}.</span> Кабинет не в евро, поэтому его расход за {f.days} дн. пока не входит в суммы. {isOwner ? link("/marketing/connections", "Загрузить курс") : "Владелец загрузит курс."}
        </p>
      ))}
      {c.accounts.filter((a) => a.lastError).map((a) => <p key={a.externalId} className="text-xs text-bad-text">{a.name}: {a.lastError}</p>)}
    </div>
  );
}
