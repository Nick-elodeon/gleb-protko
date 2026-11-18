import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { PageHeader } from "@/components/ui";
import { MetaConnectionPanel } from "@/components/marketing/meta-connection-panel";
import { connectionOverview } from "@/lib/integrations/meta/accounts";
import { listRules } from "@/lib/ads/binding";

export const dynamic = "force-dynamic";

/** «Подключения» маркетинга (M1-1). Только владелец: токен вводится здесь, секреты в браузер не уходят (виден хвост «…a3f9»). */
export default async function Connections() {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!can(s, "integration.manage", {})) redirect("/marketing");
  const [o, rules] = await Promise.all([connectionOverview(), listRules()]);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return (
    <div className="page-form space-y-5">
      <PageHeader title="Подключения" sub="Рекламные кабинеты. Токены вводит только владелец и только здесь." back={{ href: "/marketing", label: "Маркетинг" }} />
      <MetaConnectionPanel
        today={new Date().toISOString().slice(0, 10)}
        credential={o.credential ? { id: o.credential.id, status: o.credential.status, health: o.credential.health, secretHint: o.credential.secretHint, scopes: o.credential.scopes, expiresAt: iso(o.credential.expiresAt), healthCheckedAt: iso(o.credential.healthCheckedAt), hasSecret: o.credential.hasSecret, unreadable: o.credential.unreadable } : null}
        accounts={o.accounts.map((a) => ({ externalId: a.externalId, name: a.name, currency: a.currency, timezone: a.timezone, status: a.status, payerEntity: a.payerEntity, lastError: a.lastError, syncState: a.syncState, choice: a.choice, needsRate: a.needsRate, campaigns: a.campaigns, moneyStored: a.moneyStored, meta: a.meta, syncedAt: iso(a.syncedAt) }))}
        rules={rules.map((r) => ({ id: r.id, kind: r.kind, pattern: r.pattern, business: r.business, priority: r.priority, objectExternalId: r.objectExternalId }))}
      />
    </div>
  );
}
