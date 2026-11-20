import type { IntegrationIssue } from "./integration-banner";

const PROVIDER_NAME: Record<string, string> = {
  meta_ads: "Meta", google_ads: "Google Ads", google_drive: "Google Диск", google_oauth: "Google", serp: "Поиск Google",
  meta_capi: "Meta (конверсии)", google_datamanager: "Google (конверсии)", meta_ad_library: "Meta (чужая реклама)",
};
const CHANNEL_NAME: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", threads: "Threads" };
/** Данные «не обновляются», если проверку подключения не делали дольше этого (§4.1: 26 ч). */
export const STALE_HOURS = 26;

export type CredRow = { provider: string; status: string; health: string; checkedAt: Date | null; expiresAt: Date | null; updatedAt: Date };
export type SocialRow = { channel: string; health: string; tokenExpiresAt: Date | null; checkedAt: Date | null; updatedAt: Date };

/** Чистая сортировка по существующим статусам: сломано > истёк > не обновляется. Одно имя — одна запись. */
export function issuesFrom(creds: CredRow[], social: SocialRow[], now = new Date()): IntegrationIssue[] {
  const out = new Map<string, IntegrationIssue>();
  const rank = { broken: 0, expired: 1, stale: 2 } as const;
  const put = (i: IntegrationIssue) => { const o = out.get(i.name); if (!o || rank[i.kind] < rank[o.kind]) out.set(i.name, i); };
  const staleBefore = now.getTime() - STALE_HOURS * 3_600_000;
  for (const c of creds) {
    const name = PROVIDER_NAME[c.provider] ?? c.provider;
    if (c.status === "broken" || c.health === "broken") put({ key: `cred:${c.provider}`, name, kind: "broken", since: (c.checkedAt ?? c.updatedAt).toISOString() });
    else if (c.expiresAt && c.expiresAt.getTime() < now.getTime()) put({ key: `cred:${c.provider}`, name, kind: "expired", since: c.expiresAt.toISOString() });
    else if (c.checkedAt && c.checkedAt.getTime() < staleBefore) put({ key: `cred:${c.provider}`, name, kind: "stale", since: c.checkedAt.toISOString() });
  }
  for (const s of social) {
    const name = CHANNEL_NAME[s.channel] ?? s.channel;
    if (s.health === "broken") put({ key: `soc:${s.channel}`, name, kind: "broken", since: (s.checkedAt ?? s.updatedAt).toISOString() });
    else if (s.tokenExpiresAt && s.tokenExpiresAt.getTime() < now.getTime()) put({ key: `soc:${s.channel}`, name, kind: "expired", since: s.tokenExpiresAt.toISOString() });
  }
  return [...out.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name, "ru"));
}

