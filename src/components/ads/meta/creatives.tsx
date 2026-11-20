import type { CreativeCard } from "@/lib/ads/meta-view";
import { LightLine } from "./parts";
import { dec, eur1, num, pct } from "./fmt";

const FORMAT: Record<string, string> = { video: "видео", image: "картинка", carousel: "карусель", other: "другое" };

function vs(x: number | null) {
  if (x == null) return null;
  const d = Math.round((x - 1) * 100);
  return <span className={d >= 0 ? "text-ok-text" : "text-bad-text"}>{d >= 0 ? "+" : "−"}{Math.abs(d)}%</span>;
}

/**
 * Creative gallery (B.1 item 6): thumbnail, format, language, CTR / hook / hold against the MEDIAN of the account's own ads.
 * Hook and hold rate need the video fields of the cabinet: without them the cards say nothing about video rather than guess.
 */
export function CreativeGallery({ cards, hasVideoFields, medianCtr, medianHook, money }: { cards: CreativeCard[]; hasVideoFields: boolean; medianCtr: number | null; medianHook: number | null; money: boolean }) {
  if (!cards.length) return <div className="card px-5 py-8 text-center text-sm text-muted">Объявлений с показами за период нет. Креативы появятся после загрузки данных Meta или файла из Ads Manager.</div>;
  return (
    <section aria-label="Креативы">
      <p className="mb-3 text-xs text-muted">
        Сравнение — с медианой ваших объявлений{medianCtr != null ? ` (кликабельность ${pct(medianCtr, 2)}${medianHook != null ? `, 3-секундные просмотры ${pct(medianHook, 0)}` : ""})` : ""}, а не с мировыми цифрами.
        {!hasVideoFields && " Поля видео (удержание первых секунд) кабинет не передал: показываем кликабельность без них."}
      </p>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((c) => (
          <li key={c.adId} className="card flex gap-3 p-3">
            {/* thumbnails are Meta CDN images: shown as is, never fetched by the server */}
            {c.thumbnailUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={c.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-20 w-20 shrink-0 rounded-lg bg-stone-2 object-cover" />
              : <div aria-hidden className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg bg-stone-2 text-xs text-muted">нет превью</div>}
            <div className="min-w-0 flex-1">
              <p className="text-xs text-muted">{[c.format ? FORMAT[c.format] ?? c.format : null, c.lang?.toUpperCase()].filter(Boolean).join(" · ") || "креатив"}</p>
              <p className="break-words text-sm font-semibold leading-snug">{c.name}</p>
              {c.campaignName && <p className="truncate text-xs text-muted">{c.campaignName}</p>}
              <dl className="mt-1.5 grid grid-cols-3 gap-x-2 text-xs">
                <div><dt className="text-muted">Показы</dt><dd className="num font-semibold">{num(c.impressions)}</dd></div>
                <div><dt className="text-muted">Клики</dt><dd className="num font-semibold">{pct(c.ctr, 2)} {vs(c.ctrVsMedian)}</dd></div>
                {c.hook != null ? <div><dt className="text-muted">Хук</dt><dd className="num font-semibold">{pct(c.hook, 0)} {vs(c.hookVsMedian)}</dd></div> : <div />}
                {c.hold != null && <div><dt className="text-muted">Досмотрели видео</dt><dd className="num font-semibold">{pct(c.hold, 0)}</dd></div>}
                {money && c.spendCents != null && <div><dt className="text-muted">Расход</dt><dd className="num font-semibold">{eur1(c.spendCents)}</dd></div>}
                {money && c.cplCents != null && <div><dt className="text-muted">Цена заявки</dt><dd className="num font-semibold">{eur1(c.cplCents)}</dd></div>}
              </dl>
              {c.assessment ? <div className="mt-1"><LightLine light={c.assessment.light} text={c.assessment.text} /></div>
                : !c.enough && <p className="mt-1 text-xs text-muted">Наблюдаем: показов мало ({dec(c.impressions, 0)}), вывод после 1 000.</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
