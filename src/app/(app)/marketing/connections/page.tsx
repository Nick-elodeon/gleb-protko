import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { PageHeader } from "@/components/ui";
import { TechFold } from "@/components/ui/tech-fold";
import { StatusBadge } from "@/components/ui/status-badge";
import { loadConnectionFacts } from "@/lib/integrations/status";
import { MetaConnectionPanel } from "@/components/marketing/meta-connection-panel";
import { connectionOverview } from "@/lib/integrations/meta/accounts";
import { listRules } from "@/lib/ads/binding";
import { GoogleConnectionPanel } from "@/components/marketing/google-connection-panel";
import { CompetitorsConnectionPanel } from "@/components/marketing/competitors-connection-panel";
import { serpOverview } from "@/lib/competitors/serp/connect";
import { SERP_PROVIDERS } from "@/lib/competitors/serp";
import { currentAdLibrary } from "@/lib/competitors/adlibrary/api";
import { googleConnectionOverview } from "@/lib/integrations/google/accounts";
import { AccountModes, type CapsRow } from "@/components/marketing/account-modes";
import { capsStatus, capsLine, TARGETS_HREF } from "@/lib/ads/actions/caps";
import type { Business } from "@/lib/db/schema";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { scriptStatus } from "@/lib/ads/google-script/ingest";
import { GoogleScriptCard } from "@/components/marketing/google-script-card";
import { MetaLeadsCard } from "@/components/marketing/meta-leads-card";
import { and, eq, isNull } from "drizzle-orm";
import { CabinetsByBusiness, type CabinetRow, type PageRow } from "@/components/marketing/cabinets-by-business";

export const dynamic = "force-dynamic";

/** The freshest script upload across Google accounts: fresh = within 26 h (the script runs hourly). */
function scriptFeed(accounts: { lastIngestAt?: string | Date | null }[]): { lastAt: string | null; fresh: boolean } {
  const ts = accounts.map((a) => (a.lastIngestAt ? new Date(a.lastIngestAt).getTime() : 0)).filter(Boolean);
  if (!ts.length) return { lastAt: null, fresh: false };
  const last = Math.max(...ts);
  return { lastAt: new Date(last).toISOString(), fresh: Date.now() - last < 26 * 3_600_000 };
}

/** «Подключения» маркетинга (M1-1). Только владелец: токен вводится здесь, секреты в браузер не уходят (виден хвост «…a3f9»). */
export default async function Connections() {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!can(s, "integration.manage", {})) redirect("/marketing");
  const [o, rules, g, accs, sv, al, gs, fbPages] = await Promise.all([connectionOverview(), listRules(), googleConnectionOverview(), db().select().from(schema.adAccounts), serpOverview(), currentAdLibrary(), scriptStatus(),
    db().select({ name: schema.socialConnections.username, business: schema.socialConnections.business }).from(schema.socialConnections).where(and(eq(schema.socialConnections.channel, "facebook"), eq(schema.socialConnections.status, "active")))]);
  const social = await db().select({ channel: schema.socialConnections.channel, name: schema.socialConnections.username, business: schema.socialConnections.business })
    .from(schema.socialConnections).where(and(eq(schema.socialConnections.status, "active"), isNull(schema.socialConnections.revokedAt)));
  const capBiz = [...new Set(accs.filter((a) => a.syncEnabled).flatMap((a) => (a.defaultBusiness ? [a.defaultBusiness] : ["polar", "homestory"]) as Business[]))];
  const caps: CapsRow[] = await Promise.all(capBiz.map(async (b) => { const c = await capsStatus(b); return { business: b, name: b === "polar" ? "Polar" : "HomeStory", ok: c.ok, line: capsLine(c), text: c.text, href: TARGETS_HREF(b) }; }));
  const facts = await loadConnectionFacts(s);
  const word = (v: "off" | "read" | "full") => (v === "full" ? "Подключено" : v === "read" ? "Подключено: только чтение" : "Не подключено");
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return (
    <div className="page-form space-y-5">
      <PageHeader title="Подключения" sub="Рекламные кабинеты. Ключи доступа вводит только владелец и только здесь." back={{ href: "/marketing", label: "Маркетинг" }} />
      <section className="card flex flex-wrap items-center gap-x-6 gap-y-2 p-4" aria-label="Состояние рекламы" data-testid="ads-link-status">
        <span className="flex items-center gap-2 font-semibold">Реклама Meta <StatusBadge tone={facts.meta === "off" ? "muted" : "good"} label={word(facts.meta)} /></span>
        <span className="flex items-center gap-2 font-semibold">Реклама Google <StatusBadge tone={facts.google === "off" ? "muted" : "good"} label={word(facts.google)} /></span>
        <span className="text-small text-muted">Это то же состояние, что в «Настройках» и на «Сегодня».</span>
      </section>
      <CabinetsByBusiness
        cabinets={accs.filter((a) => a.status === "active").map((a): CabinetRow => ({ platform: a.platform, name: a.name, externalId: a.externalId, defaultBusiness: (a.defaultBusiness as CabinetRow["defaultBusiness"]) ?? null, syncEnabled: a.syncEnabled, syncState: (a.syncState ?? null) as CabinetRow["syncState"] }))}
        pages={social.filter((p) => p.business === "polar" || p.business === "homestory").map((p): PageRow => ({ channel: p.channel, name: p.name, business: p.business as PageRow["business"] }))}
      />
      <Link href="/marketing/connections/tracking" className="card flex min-h-11 items-center justify-between p-4 font-semibold">Сайты и возврат заявок в рекламу<span aria-hidden>→</span></Link>
      <MetaConnectionPanel
        today={new Date().toISOString().slice(0, 10)}
        credential={o.credential ? { id: o.credential.id, status: o.credential.status, health: o.credential.health, secretHint: o.credential.secretHint, scopes: o.credential.scopes, expiresAt: iso(o.credential.expiresAt), healthCheckedAt: iso(o.credential.healthCheckedAt), hasSecret: o.credential.hasSecret, unreadable: o.credential.unreadable } : null}
        accounts={o.accounts.map((a) => ({ externalId: a.externalId, name: a.name, currency: a.currency, timezone: a.timezone, status: a.status, payerEntity: a.payerEntity, lastError: a.lastError, syncState: a.syncState, choice: a.choice, needsRate: a.needsRate, campaigns: a.campaigns, moneyStored: a.moneyStored, meta: a.meta, syncedAt: iso(a.syncedAt) }))}
        rules={rules.map((r) => ({ id: r.id, kind: r.kind, pattern: r.pattern, business: r.business, priority: r.priority, objectExternalId: r.objectExternalId }))}
      />
      {o.credential && <MetaLeadsCard pages={fbPages.map((p) => ({ name: p.name ?? "Страница", business: p.business }))} />}
      <GoogleConnectionPanel
        today={new Date().toISOString().slice(0, 10)}
        credential={g.credential ? { id: g.credential.id, status: g.credential.status, health: g.credential.health, secretHint: g.credential.secretHint, scopes: g.credential.scopes, expiresAt: iso(g.credential.expiresAt), healthCheckedAt: iso(g.credential.healthCheckedAt), hasSecret: g.credential.hasSecret, unreadable: g.credential.unreadable } : null}
        ops={{ used: g.ops.used, limit: g.ops.limit, pct: g.ops.pct, level: g.ops.level, tier: g.ops.tier }}
        accounts={g.accounts.map((a) => ({ externalId: a.externalId, name: a.name, currency: a.currency, timezone: a.timezone, status: a.status, lastError: a.lastError, choice: a.choice, needsRate: a.needsRate, campaigns: a.campaigns, moneyStored: a.moneyStored, syncedAt: iso(a.syncedAt), accessLevel: a.accessLevel ?? null, isManager: Boolean((a.meta as { manager?: boolean } | null)?.manager) }))}
        script={scriptFeed(gs.accounts)}
      />
      <GoogleScriptCard enabled={Boolean(env().GOOGLE_SCRIPT_INGEST_KEY?.trim())} now={new Date().toISOString()} accounts={gs.accounts} />
      {accs.length > 0 && <AccountModes caps={caps} actionsOn={s.features?.["ads.actions"] === true} accounts={accs.map((a) => ({ id: a.id, name: a.name, platform: a.platform, mode: a.mutationsMode, isTest: a.isTest }))} />}
      <TechFold title="Для исполнителя: данные о конкурентах (поиск Google, библиотека рекламы)">
      <CompetitorsConnectionPanel
        today={new Date().toISOString().slice(0, 10)}
        serp={sv.credential ? { status: sv.credential.status, health: sv.credential.health, secretHint: sv.credential.secretHint } : null}
        provider={sv.provider} providers={Object.values(SERP_PROVIDERS).map((x) => ({ key: x.key, label: x.label, tosUrl: x.tosUrl }))}
        limitUsd={sv.limitUsd} spentUsd={sv.spentUsd} monthLabel={sv.monthLabel} tos={sv.tos}
        adLibrary={al ? { status: al.status, health: al.health, secretHint: al.secretHint } : null}
      />
      </TechFold>
    </div>
  );
}
