import { redirect } from "next/navigation";
import { redirectUnlessSpecialist } from "@/lib/ads/specialist";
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
import { AssistantFeed } from "@/components/marketing/assistant-feed";
import { ActionsJournal } from "@/components/marketing/actions-journal";
import { KillSwitchBar } from "@/components/marketing/killswitch-bar";
import { cardViewModels, journalRows, stopState } from "@/lib/ads/actions/view";
import { BizChip } from "@/components/ui";
import type { Business } from "@/lib/db/schema";
import { ChatBox } from "@/components/marketing/chat-box";

export const dynamic = "force-dynamic";

/** Ассистент (M1-5): карточки правил — что решить сегодня, очередь, «наблюдаем», пороги (владелец). Без ИИ: правила в коде, пороги в настройках. */
export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ biz?: string; open?: string; v?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["marketing.assistant"] !== true || !can(s, "marketing.assistant.chat")) redirect("/marketing");
  // Карточки решений владельца — в общей ленте «Сегодня»; сами правила и пороги — экран специалиста.
  await redirectUnlessSpecialist(s, "/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const aud = cardAudience(s);
  const biz = ms.biz.filter((b) => s.businesses.includes(b)) as Business[];
  const [active, queued] = await Promise.all([listCards(s, biz, { statuses: ["active"] }), listCards(s, biz, { statuses: ["queued"] })]);
  const owner = aud.money && s.role === "owner";
  const decide = (b: Business | null) => !!b && can(s, "ads.propose", { business: b });
  const watches = aud.money ? (await Promise.all(biz.map(async (b) => (await watchList(b)).map((w) => ({ ...w, business: b }))))).flat() : [];
  const rules = owner ? await Promise.all(biz.map(async (b) => ({ b, rules: await ruleCatalog(s, b), limit: (await loadRuleParams(b)).limit }))) : [];
  const showChip = ms.biz.length > 1;
  // M3-7: the feed of decisions (≤ 5 active, «Отложенные», «Архив»), `?open=` for one card in full, `?v=log` for the journal
  const [snoozed, archive] = await Promise.all([listCards(s, biz, { statuses: ["snoozed", "prepared"] }), listCards(s, biz, { statuses: ["applied"], limit: 20 })]);
  const vm = await cardViewModels(s, [...active, ...snoozed, ...archive]);
  const pick = (ids: { id: string }[]) => vm.filter((v) => ids.some((x) => x.id === v.id));
  const qs = (extra: Record<string, string>) => `?${new URLSearchParams({ ...(sp.biz ? { biz: sp.biz } : {}), ...extra }).toString()}`;
  const journal = aud.money && sp.v === "log" ? await journalRows(s, biz) : [];
  const stops = aud.money ? await stopState(s) : [];
  return (
    <div className="page-wide space-y-6">
      <MarketingHeader ms={ms} title="Ассистент" sub="Что решить сегодня. Правила в коде; ИИ только объясняет, а решаете вы — изменения в кабинетах идут через «Решения»." />
      {s.features?.["marketing.chat"] === true && aud.money && <ChatBox businesses={biz.filter((b) => can(s, "ads.read", { business: b })).map((b) => ({ key: b, label: b === "polar" ? "Polar" : "HomeStory" }))} />}
      {aud.money && <KillSwitchBar items={stops} owner={s.role === "owner"} canSet={biz.some((b) => can(s, "ads.killswitch.set", { business: b }))} />}
      <nav aria-label="Вид" className="flex gap-3 text-sm"><a href={qs({})} aria-current={sp.v !== "log" ? "page" : undefined}>Карточки</a>{aud.money && <a href={qs({ v: "log" })} aria-current={sp.v === "log" ? "page" : undefined}>Журнал решений</a>}</nav>
      {sp.v === "log" && aud.money ? <ActionsJournal rows={journal} /> : (
      <section aria-label="Карточки на сегодня" className="space-y-3">
        <h2 className="h2">Сегодня</h2>
        {active.length === 0 && !sp.open ? <EmptyState type="done" title="Решать нечего" text="Правила ничего не нашли или данных пока мало. Карточки появляются утром после 07:30." />
          : <AssistantFeed active={pick(active)} snoozed={pick(snoozed)} archive={pick(archive)} open={sp.open ?? null} canAct={(c) => decide(c.business)} hrefOf={(id) => qs({ open: id })} />}
        {active.length > 0 && !sp.open && <details className="text-sm"><summary className="cursor-pointer text-muted">Отложить или закрыть карточку</summary><div className="mt-2 space-y-2">{active.map((c) => <CardBody key={c.id} c={c} compact showBiz={showChip} actions={<CardActions id={c.id} canDecide={decide(c.business)} />} />)}</div></details>}
      </section>)}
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
