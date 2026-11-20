import clsx from "clsx";
import { BizDot } from "@/components/ui";
import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { InfoTip } from "@/components/ui/info-tip";
import { FilterChips } from "@/components/ui/filter-chips";
import { EmptyState } from "@/components/ui/empty-state";
import { adsManagerLabel, googleAdsUrl, metaAdsManagerUrl } from "@/lib/ads/links";
import { countByWord, type VerdictRow, type VerdictTone, type VerdictWord } from "@/lib/ads/verdicts";
import { sourceLine, type AdSource } from "@/lib/ads/sources";

const BADGE: Record<VerdictTone, BadgeTone> = { good: "good", bad: "bad", muted: "muted", warn: "warn" };
export const WORD_FILTERS: { value: string; label: string; word?: VerdictWord }[] = [
  { value: "all", label: "Все" }, { value: "bad", label: "Не работают", word: "не работает" }, { value: "good", label: "Работают", word: "работает" }, { value: "few", label: "Мало данных", word: "мало данных" },
];

const plural = (n: number, a: string, b: string, c: string) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };

/** Строка-итог над списком: сколько объявлений в каждом выводе (число, существительное, период, источник). */
export function verdictSummary(rows: VerdictRow[], windowDays: number): string {
  const c = countByWord(rows);
  if (!rows.length) return "";
  const parts = [`${c["работает"]} ${plural(c["работает"], "работает", "работают", "работают")}`, `${c["не работает"]} не ${plural(c["не работает"], "работает", "работают", "работают")}`, `${c["мало данных"]} — мало данных`];
  return `${rows.length} ${plural(rows.length, "объявление", "объявления", "объявлений")} за ${windowDays} дней по данным Meta и Google: ${parts.join(", ")}.`;
}

const openUrl = (r: VerdictRow) => (r.platform === "google" ? googleAdsUrl(r.id) : metaAdsManagerUrl("ad", r.id));

/**
 * «Объявления»: у каждого вердикт словами, причина в одну строку и «?» с правилом. Колонок и жаргона нет: на телефоне это карточки.
 * Данных нет — слова о том, откуда они появятся (у Polar рекламного кабинета нет), а не пустая таблица.
 */
export function AdVerdictList({ rows, windowDays, platform, word, hrefFor, sources, lastDay }: {
  rows: VerdictRow[]; windowDays: number; platform: string; word: string;
  hrefFor: (p: { pl?: string; w?: string }) => string; sources: AdSource[]; lastDay: string | null;
}) {
  const shownByPlatform = platform === "all" ? rows : rows.filter((r) => r.platform === platform);
  const f = WORD_FILTERS.find((x) => x.value === word)?.word;
  const shown = f ? shownByPlatform.filter((r) => r.verdict.word === f) : shownByPlatform;
  const counts = countByWord(shownByPlatform);
  const quiet = sources.filter((s) => s.state === "none");
  return (
    <section aria-label="Объявления" data-testid="ad-verdicts" className="mb-8 space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <FilterChips label="Реклама" value={platform} options={[{ value: "all", label: "Meta и Google" }, { value: "meta", label: "Meta" }, { value: "google", label: "Google" }]} hrefFor={(v) => hrefFor({ pl: v, w: word })} />
        <FilterChips label="Вывод" value={word} options={WORD_FILTERS.map((x) => ({ value: x.value, label: x.label, count: x.word ? counts[x.word] : shownByPlatform.length }))} hrefFor={(v) => hrefFor({ pl: platform, w: v })} />
      </div>
      {rows.length > 0 && <p className="text-small text-muted" data-testid="verdict-summary">{verdictSummary(shownByPlatform, windowDays)}{lastDay ? ` Последний день в данных: ${lastDay.split("-").reverse().join(".")}.` : ""}</p>}
      {shown.length === 0 ? (
        <EmptyState kind={rows.length ? "filtered" : "first"} title={rows.length ? "Таких объявлений нет" : "Оценивать пока нечего"}
          text={rows.length ? "Выберите другой вывод или рекламу." : "Объявления появятся после первой загрузки данных из рекламного кабинета или отчёта из Ads Manager."} />
      ) : (
        <ul className="card divide-y divide-line">
          {shown.map((r) => (
            <li key={`${r.platform}:${r.id}`} data-verdict={r.verdict.word} className="flex flex-col gap-1 p-3 sm:flex-row sm:items-start sm:gap-4">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 font-semibold">
                  {r.business && <BizDot biz={r.business} />}<span className="min-w-0 break-words">{r.name}</span>
                  <span className="text-small font-normal text-muted">{r.platform === "google" ? "Google · кампания" : "Meta"}{r.campaignName && r.platform === "meta" ? ` · ${r.campaignName}` : ""}</span>
                </p>
                <p className="mt-1 text-small text-ink-2">{r.verdict.reason}<InfoTip className="ml-1" text={r.verdict.more} label="Как считаем вывод" /></p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
                <StatusBadge tone={BADGE[r.verdict.tone]} label={r.verdict.word.charAt(0).toUpperCase() + r.verdict.word.slice(1)} />
                {r.verdict.word === "не работает" && <a href={openUrl(r)} target="_blank" rel="noreferrer" className={clsx("link text-small")}>{adsManagerLabel(r.platform)}</a>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {quiet.length > 0 && <ul className="space-y-0.5 text-small text-muted">{quiet.map((s) => <li key={s.business}>{sourceLine(s)}</li>)}</ul>}
    </section>
  );
}
