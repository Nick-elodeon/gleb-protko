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

/** Плашка сбоя интеграции под шапкой (§4.1). Показывается только когда есть что показать. */
export function IntegrationBanner({ issues }: { issues: IntegrationIssue[] }) {
  if (!issues.length) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-warn/30 bg-warn/10 px-4 py-2 text-small text-ink md:px-6">
      <span className="min-w-0 flex-1"><span aria-hidden className="mr-1.5 text-warn-text">⚠</span>{bannerText(issues)}</span>
      <span className="flex shrink-0 gap-2">
        <Link href={issues[0]?.kind === "unbound" || issues[0]?.kind === "stale" ? "/marketing/connections" : "/settings"} className="btn-ghost min-h-[44px] px-3 py-1 text-small focus-visible:ring-2 focus-visible:ring-ink">{issues[0]?.kind === "unbound" ? t("shell.integrationBanner.privyazatKabinet") : issues[0]?.kind === "stale" ? t("shell.integrationBanner.proveritZagruzku") : t("shell.integrationBanner.obnovitDostup")}</Link>
        <Link href="/tasks?new=1" className="btn-quiet min-h-[44px] px-3 py-1 text-small focus-visible:ring-2 focus-visible:ring-ink">{t("common.common.peredatIspolnitelyu")}</Link>
      </span>
    </div>
  );
}
