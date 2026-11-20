import type { IntegrationIssue } from "./integration-banner";
import { t } from "@/i18n";

const PROVIDER_NAME: Record<string, string> = {
  meta_ads: "Meta", google_ads: "Google Ads", get google_drive() { return t("shell.issues.googleDisk"); }, google_oauth: "Google", get serp() { return t("shell.issues.poiskGoogle"); },
  get meta_capi() { return t("shell.issues.metaKonversii"); }, get google_datamanager() { return t("shell.issues.googleKonversii"); }, get meta_ad_library() { return t("shell.issues.metaChuzhayaReklama"); },
};
const CHANNEL_NAME: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", threads: "Threads" };
/** Данные «не обновляются», если проверку подключения не делали дольше этого (§4.1: 26 ч). */
export const STALE_HOURS = 26;

export type CredRow = { provider: string; status: string; health: string; checkedAt: Date | null; expiresAt: Date | null; updatedAt: Date };
/** Рекламный кабинет: включена ли загрузка и когда она последний раз прошла успешно (`sync_state.*.at` с ok). */
export type AccountRow = { platform: string; syncEnabled: boolean; lastOkAt: Date | null };
const ADS_NAME: Record<string, string> = { get meta() { return t("common.common.reklamaMeta"); }, get google() { return t("common.common.reklamaGoogle"); } };
export type SocialRow = { channel: string; health: string; tokenExpiresAt: Date | null; checkedAt: Date | null; updatedAt: Date };

/** Чистая сортировка по существующим статусам: сломано > истёк > не обновляется. Одно имя — одна запись. */
export function issuesFrom(creds: CredRow[], social: SocialRow[], now = new Date(), accounts: AccountRow[] = []): IntegrationIssue[] {
  const out = new Map<string, IntegrationIssue>();
  const rank = { broken: 0, expired: 1, unbound: 2, stale: 3 } as const;
  const put = (i: IntegrationIssue) => { const o = out.get(i.name); if (!o || rank[i.kind] < rank[o.kind]) out.set(i.name, i); };
  const staleBefore = now.getTime() - STALE_HOURS * 3_600_000;
  for (const c of creds) {
    const name = PROVIDER_NAME[c.provider] ?? c.provider;
    if (c.status === "broken" || c.health === "broken") put({ key: `cred:${c.provider}`, name, kind: "broken", since: (c.checkedAt ?? c.updatedAt).toISOString() });
    else if (c.expiresAt && c.expiresAt.getTime() < now.getTime()) put({ key: `cred:${c.provider}`, name, kind: "expired", since: c.expiresAt.toISOString() });
    // «Не обновляется» не выводим из даты проверки токена: её обновляет только подключение, а не ежедневная загрузка (ложная плашка 20.11).
  }
  for (const platform of ["meta", "google"]) {
    const acc = accounts.filter((a) => a.platform === platform);
    if (!acc.length) continue;
    const on = acc.filter((a) => a.syncEnabled);
    const name = ADS_NAME[platform];
    if (!on.length) { put({ key: `ads:${platform}`, name, kind: "unbound", since: null }); continue; }
    const last = on.map((a) => a.lastOkAt?.getTime() ?? 0).reduce((m, x) => Math.max(m, x), 0);
    if (last < staleBefore) put({ key: `ads:${platform}`, name, kind: "stale", since: last ? new Date(last).toISOString() : null });
  }
  for (const s of social) {
    const name = CHANNEL_NAME[s.channel] ?? s.channel;
    if (s.health === "broken") put({ key: `soc:${s.channel}`, name, kind: "broken", since: (s.checkedAt ?? s.updatedAt).toISOString() });
    else if (s.tokenExpiresAt && s.tokenExpiresAt.getTime() < now.getTime()) put({ key: `soc:${s.channel}`, name, kind: "expired", since: s.tokenExpiresAt.toISOString() });
  }
  return [...out.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name, "ru"));
}

