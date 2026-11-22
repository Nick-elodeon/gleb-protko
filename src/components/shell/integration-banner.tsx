import Link from "next/link";
import { t, intlLocale } from "@/i18n";

/** Подключение, у которого что-то не так. Собирается на сервере (`load.ts`) по существующим статусам. */
export type IntegrationIssue = { key: string; name: string; kind: "broken" | "expired" | "stale" | "unbound"; /** ISO, с какого момента не работает (если известно) */ since: string | null };

const KIND_TEXT: Record<IntegrationIssue["kind"], string> = { get broken() { return t("shell.integrationBanner.podklyuchenieSlomano"); }, get expired() { return t("shell.integrationBanner.dostupIstek"); }, get stale() { return t("shell.integrationBanner.dannyeNeObnovlyayutsya"); }, get unbound() { return t("shell.integrationBanner.kabinetNePrivyazanK"); } };
const dm = (iso: string, tz = "Europe/Riga") => new Intl.DateTimeFormat(intlLocale(), { day: "numeric", month: "numeric", timeZone: tz }).format(new Date(iso));

/** Текст плашки: «⚠ Meta: данные не обновляются с 18.11. Числа рекламы ниже могут быть устаревшими.» */
export function bannerText(issues: IntegrationIssue[]): string {
  const [a, ...rest] = issues;
  if (!a) return "";
  const from = a.since && a.kind !== "unbound" ? t("common.common.s", { since: dm(a.since) }) : "";
  const tail = rest.length ? t("shell.integrationBanner.esche", { r: rest.map((r) => r.name).join(", ") }) : "";
  return t("shell.integrationBanner.chislaNizheMogutByt", { name: a.name, kindtext: KIND_TEXT[a.kind], from, tail });
}

/** Короткая строка для телефона: «Реклама Google: данные не обновляются с 19.11». */
export function bannerShort(issues: IntegrationIssue[]): string {
  const a = issues[0];
  if (!a) return "";
  const from = a.since && a.kind !== "unbound" ? t("common.common.s", { since: dm(a.since) }) : "";
  return `${a.name}: ${KIND_TEXT[a.kind]}${from}`;
}

/** Плашка сбоя интеграции под шапкой (§4.1). Показывается только когда есть что показать.
 *  Телефон: одна строка (до 40 px) + «Подробнее» (раскрывает полный текст и кнопки). Компьютер: текст и кнопки в одну линию. */
export function IntegrationBanner({ issues }: { issues: IntegrationIssue[] }) {
  if (!issues.length) return null;
  const first = issues[0];
  const href = first?.kind === "unbound" || first?.kind === "stale" ? "/marketing/connections" : "/settings";
  const main = first?.kind === "unbound" ? t("shell.integrationBanner.privyazatKabinet") : first?.kind === "stale" ? t("shell.integrationBanner.proveritZagruzku") : t("shell.integrationBanner.obnovitDostup");
  const buttons = (
    <>
      <Link href={href} className="btn-ghost min-h-[44px] px-3 py-1 text-small focus-visible:ring-2 focus-visible:ring-ink">{main}</Link>
      <Link href="/tasks?new=1" className="btn-quiet min-h-[44px] px-3 py-1 text-small focus-visible:ring-2 focus-visible:ring-ink">{t("common.common.peredatIspolnitelyu")}</Link>
    </>
  );
  return (
    <div role="status" className="border-b border-warn/30 bg-warn/10 text-small text-ink">
      <details className="group md:hidden">
        <summary className="flex h-10 cursor-pointer list-none items-center gap-2 px-4 [&::-webkit-details-marker]:hidden">
          <span aria-hidden className="shrink-0 text-warn-text">⚠</span>
          <span className="min-w-0 flex-1 truncate">{bannerShort(issues)}</span>
          <span className="shrink-0 font-semibold underline underline-offset-2 group-open:no-underline">{t("shell.integrationBanner.podrobnee")}</span>
        </summary>
        <div className="px-4 pb-3">
          <p className="min-w-0">{bannerText(issues)}</p>
          <div className="mt-2 flex flex-wrap gap-2">{buttons}</div>
        </div>
      </details>
      <div className="hidden items-center gap-x-4 gap-y-2 px-6 py-2 md:flex">
        <span className="min-w-0 flex-1"><span aria-hidden className="mr-1.5 text-warn-text">⚠</span>{bannerText(issues)}</span>
        <span className="flex shrink-0 gap-2">{buttons}</span>
      </div>
    </div>
  );
}
