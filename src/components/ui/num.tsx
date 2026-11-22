import clsx from "clsx";
import { StatusBadge } from "./status-badge";
import { InfoTip } from "./info-tip";

/**
 * Число с подписью периода и источника (SPEC §5, §6.3). Форматирует П4 (`lib/numbers`), здесь только показ.
 * TODO(П3/П4): после появления `lib/contracts.ts` тип заменить реэкспортом.
 */
export type NumModel = {
  /** Уже отформатированное значение: «1 240 €», «37». */
  value: string;
  /** Подпись периода: «за 30 дней», «с 1 по 20 ноября». Без неё число не показываем. */
  period: string;
  /** Источник: «Meta Ads», «CRM». */
  source?: string;
  label?: string;
  /** Короткая добавка под числом («просрочено 1 020 €»): не внутри значения, чтобы вёрстка не ломалась. */
  note?: string;
  /** `num.<ключ>` для «?» рядом с названием. */
  tipId?: string;
  /** Спокойная подсказка под числом (не тревога): «оплаты не подключены: внесите платежи…». */
  hint?: string;
  /** Куда идти, чтобы число появилось: ссылка с глаголом. */
  link?: { href: string; label: string };
  freshness?: "fresh" | "stale";
  /** Текст свежести: «обновлено 09:12» / «данные от 3 дней назад». */
  freshLabel?: string;
};

/** «100 100 €» не рвётся на «100 100» и «€» и не переносится посреди тысяч: пробелы внутри числа и перед знаком валюты неразрывные. */
export const keepTogether = (v: string) => String(v).replace(/(\d) (?=\d{3}\b)/g, "$1\u00a0").replace(/(\d) (?=[€%])/g, "$1\u00a0");

export function numCaption(n: Pick<NumModel, "period" | "source">): string {
  return n.source ? `${n.period} · ${n.source}` : n.period;
}

/** Длинное значение («990,67 € → 1 pieteikums») — на ступень меньше, чтобы слово не рвалось в узкой плитке. */
export function Num({ n, size = "body", className }: { n: NumModel; size?: "display" | "body"; className?: string }) {
  if (!n.period?.trim()) return null; // число без периода не показываем (правило единого словаря)
  return (
    <span className={clsx("inline-flex min-w-0 flex-col", className)}>
      {n.label && <span className="text-small text-muted">{n.label}{n.tipId && <InfoTip id={n.tipId} />}</span>}
      <span className={clsx("num min-w-0 text-ink", size === "display" && !/→/.test(String(n.value)) && String(n.value).length <= 14 ? "whitespace-nowrap" : "break-words", size === "display" ? (String(n.value).length > 10 || /\p{L}{3,}/u.test(String(n.value)) ? "text-title" : "text-display") : "text-body font-semibold")}>{keepTogether(n.value)}</span>
      {n.note && <span className="text-small font-semibold text-bad-text">{n.note}</span>}
      {n.hint && <span className="text-small text-muted" data-num-hint>{n.hint}</span>}
      {n.link && <a className="text-small font-semibold text-primary" href={n.link.href}>{n.link.label}</a>}
      <span className="text-small text-muted">{numCaption(n)}</span>
      {n.freshLabel && <StatusBadge className="mt-1 self-start" tone={n.freshness === "stale" ? "warn" : "muted"} label={n.freshLabel} />}
    </span>
  );
}
