import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { cardAudience, listCards, ruleCatalog, loadRuleParams, watchList } from "@/lib/marketing/cards/store";
import { MarketingHeader } from "@/components/marketing/header";
import { CardBody } from "@/components/marketing/card-view";
import { CardActions } from "@/components/marketing/card-actions";
import { RulesPanel, ConfirmTrackingButton } from "@/components/marketing/rules-panel";
import { NameLintBox } from "@/components/marketing/name-lint-box";
import { EmptyState } from "@/components/ui/empty-state";
import { BizChip } from "@/components/ui";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

/** Ассистент (M1-5): карточки правил — что решить сегодня, очередь, «наблюдаем», пороги (владелец). Без ИИ: правила в коде, пороги в настройках. */
export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["marketing.assistant"] !== true || !can(s, "marketing.assistant.chat")) redirect("/marketing");
  const ms = await marketingScope(s, (await searchParams).biz);
  const aud = cardAudience(s);
  const biz = ms.biz.filter((b) => s.businesses.includes(b)) as Business[];
  const [active, queued] = await Promise.all([listCards(s, biz, { statuses: ["active"] }), listCards(s, biz, { statuses: ["queued"] })]);
  const owner = aud.money && s.role === "owner";
  const decide = (b: Business | null) => !!b && can(s, "ads.propose", { business: b });
  const watches = aud.money ? (await Promise.all(biz.map(async (b) => (await watchList(b)).map((w) => ({ ...w, business: b }))))).flat() : [];
  const rules = owner ? await Promise.all(biz.map(async (b) => ({ b, rules: await ruleCatalog(s, b), limit: (await loadRuleParams(b)).limit }))) : [];
  const showChip = ms.biz.length > 1;
  return (
    <div className="page-wide space-y-6">
      <MarketingHeader ms={ms} title="Ассистент" sub="Что решить сегодня. Правила в коде, ИИ здесь нет: вы решаете, ассистент подсказывает." />
      <section aria-label="Карточки на сегодня" className="space-y-3">
        <h2 className="h2">Сегодня</h2>
        {active.length === 0 ? <EmptyState type="done" title="Решать нечего" text="Правила ничего не нашли или данных пока мало. Карточки появляются утром после 07:30." />
          : active.map((c) => <CardBody key={c.id} c={c} showBiz={showChip} actions={<CardActions id={c.id} canDecide={decide(c.business)} />} />)}
      </section>
      {queued.length > 0 && (
        <details className="card p-4"><summary className="cursor-pointer font-semibold">Очередь ({queued.length})</summary>
          <div className="mt-3 space-y-3">{queued.map((c) => <CardBody key={c.id} c={c} compact showBiz={showChip} actions={<CardActions id={c.id} canDecide={decide(c.business)} />} />)}</div>
        </details>
      )}
      {aud.money && (
        <section aria-label="Наблюдаем" className="space-y-2">
          <h2 className="h2">Наблюдаем</h2>
          {watches.length === 0 ? <p className="text-sm text-muted">Ничего не наблюдаем.</p> : (
            <ul className="divide-y divide-line card">
              {watches.map((w) => (
                <li key={`${w.business}${w.objectId}${w.ruleKey}`} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <span className="min-w-0">{showChip && <BizChip biz={w.business} />} <span className="font-semibold">{w.objectName}</span>: {w.text}</span>
                  {owner && /трекинг не подтверждён/.test(w.text) && <ConfirmTrackingButton business={w.business} campaignId={w.objectId} />}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {aud.money && <NameLintBox />}
      {owner && rules.map(({ b, rules: r, limit }) => (
        <details key={b} className="space-y-2"><summary className="h2 cursor-pointer">Правила и пороги{showChip ? `: ${b === "polar" ? "Polar" : "HomeStory"}` : ""}</summary>
          <RulesPanel business={b} limit={limit} rules={r.map(({ key, title, what, params, enabled }) => ({ key, title, what, params, enabled }))} />
        </details>
      ))}
    </div>
  );
}
