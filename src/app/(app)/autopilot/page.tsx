import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import { desc } from "drizzle-orm";
import { listProcesses, type ProcessView } from "@/lib/autopilot/registry";
import { journal, summary, formatSaved } from "@/lib/autopilot/journal";
import { getPause } from "@/lib/autopilot/pause";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { journalUnion } from "@/lib/autopilot/journal-union";
import { levelWord } from "@/lib/autopilot/levels";
import { getAiStatus } from "@/lib/ai/status";
import { getStopState } from "@/lib/stop";
import { AutoTab, JournalTab, LessonsTab, LimitsTab, type AutoDTO, type LimitsDTO, type UnionDTO } from "@/components/autopilot/ai-tabs";
import type { Business } from "@/lib/db/schema";
import { getAutonomyLimits, PRESETS, PRESET_TEXT, type AutonomyLimits } from "@/lib/ai/loop/autonomy";
import { lastShadowDay, shadowItems, shadowLine } from "@/lib/ai/loop/shadow";
import { listLessons, lessonsWired } from "@/lib/ai/loop/lessons";
import { aiAutonomyOn } from "@/lib/ai/loop/flags";
import { adsPauseView } from "@/lib/ads/backtest/view";
import { agentBudgets } from "@/lib/ai/loop/budget";
import { AutopilotBoard, type ContactOpt, type JournalDTO } from "@/components/autopilot/board";
import { t as tl, intlLocale } from "@/i18n";
import { initLocale } from "@/i18n/server";
import { fmtMoney } from "@/lib/money";
import Link from "next/link";
import { ReplyLessonsTab, type ReplyBizDTO } from "@/components/autopilot/reply-lessons";

export const dynamic = "force-dynamic";

const dto = <T,>(x: T): unknown => JSON.parse(JSON.stringify(x));

/** «Автопилот» (SPEC §3.16): сводка дня, процессы с режимом словами, журнал, пауза всех исходящих. */
export default async function Autopilot({ searchParams }: { searchParams: Promise<{ tab?: string; rule?: string; legacy?: string; sub?: string }> }) {
  await initLocale(); // язык пользователя для t(): при переходе между страницами раскладка не перерисовывается
  const [session, sp] = await Promise.all([getSession(), searchParams]);
  const now = new Date();
  // ?legacy=1 — «Исключения по процессам» (режим каждого процесса) из вкладки «Без моего Да»
  // «Чему научился ИИ» есть всегда (и «Ответы клиентам» из «Распределения»), остальные вкладки — по флагу
  if (((await loadFeatureFlags())["ui.owner_v2"] === true && sp.legacy !== "1") || sp.tab === "lessons") return <AutopilotV2 tab={sp.tab} sub={sp.sub} now={now} isOwner={session?.role === "owner"} businesses={session?.businesses ?? []} />;
  const tab = sp.tab === "journal" ? "journal" : "processes";
  const [processes, sum, pause, rows, cs] = await Promise.all([
    listProcesses(now), summary(now), getPause(now),
    tab === "journal" ? journal({ limit: 100, rule: sp.rule }) : Promise.resolve([]),
    db().select({ id: schema.contacts.id, name: schema.contacts.name, language: schema.contacts.language }).from(schema.contacts).orderBy(desc(schema.contacts.createdAt)).limit(12),
  ]);
  return (
    <div className="page-wide space-y-5">
      <header><h1 className="h1">{tl("common.common.avtopilot")}</h1><p className="sub mt-1">{tl("autopilot.common.chtoSistemaDelaetZa")}</p></header>
      <AutopilotBoard processes={dto(processes) as ProcessView[]} journal={dto(rows) as JournalDTO[]} contacts={cs as ContactOpt[]} pause={dto(pause) as { until: string | null; by: string | null; at: string } | null} tab={tab}
        canEdit={!!session && can(session, "rule.level.change")} summary={{ auto: sum.auto, waiting: sum.waiting, failed: sum.failed, savedText: formatSaved(sum.savedMin), failedRows: dto(sum.failedRows) as JournalDTO[] }} />
    </div>
  );
}

const eur = (cents: number) => fmtMoney(cents); // целые без копеек, иначе с копейками: одно правило на всё приложение
const AI_STATE_TEXT: Record<string, string> = {
  get ok() { return tl("autopilot.autopilot.iiRabotaet"); }, get warn() { return tl("autopilot.autopilot.limitIiPochtiIscherpan"); }, get paused() { return tl("autopilot.autopilot.iiNaPauze"); }, get exhausted() { return tl("autopilot.autopilot.limitIiIscherpanRabotayut"); },
  get not_connected() { return tl("autopilot.autopilot.iiNePodklyuchen"); }, get stopped() { return tl("autopilot.autopilot.vseOstanovlenoKnopkoyStop"); },
};

/** `ui.owner_v2`: «Журнал» (по умолчанию) · «Чему научился ИИ» · «Без моего Да» · «Лимиты» (`?tab=journal|lessons|auto|limits`). */
async function AutopilotV2({ tab, sub, now, isOwner, businesses }: { tab?: string; sub?: string; now: Date; isOwner: boolean; businesses: Business[] }) {
  const t = tab === "auto" || tab === "limits" || tab === "lessons" ? tab : "journal";
  const dto = <T,>(x: T): unknown => JSON.parse(JSON.stringify(x));
  let body: React.ReactNode;
  if (t === "auto") {
    const session = await getSession();
    const [procs, limits, shadowDay, items, autonomyOn, adsPause] = await Promise.all([
      listProcesses(now), getAutonomyLimits(), lastShadowDay(), shadowItems(30), aiAutonomyOn(),
      // деньги и реклама: только тем, кто вправе смотреть рекламу, и только по своим бизнесам; сбой расчёта не ломает экран
      session && can(session, "ads.read") ? adsPauseView(businesses, now).catch((e) => { console.error("[ads-backtest]", (e as Error).message); return null; }) : Promise.resolve(null),
    ]);
    const d: AutoDTO = {
      preset: limits.preset, presets: PRESETS.map((k) => ({ key: k, ...PRESET_TEXT[k] })), limits: limitLines(limits), autonomyOn,
      adsPause,
      shadow: { line: shadowLine(shadowDay), items: items.map((x) => ({ id: x.id, title: x.title, business: x.business, at: x.at, matched: x.matched })) },
      isOwner,
    };
    body = <AutoTab d={d} processes={procs.map((p) => ({ key: p.key, title: p.title, group: p.group, levelWord: p.enabled ? levelWord(p.level) : tl("autopilot.common.vyklyuchen") }))} />;
  } else if (t === "lessons") {
    const replies = sub === "replies";
    const subTabs = (
      <nav className="flex gap-1.5" aria-label={tl("aireply.lessons.tabs")}>
        {[["rules", tl("aireply.lessons.tabRules")], ["replies", tl("aireply.lessons.tabReplies")]].map(([k, label]) => (
          <Link key={k} href={k === "replies" ? "/autopilot?tab=lessons&sub=replies" : "/autopilot?tab=lessons"} aria-current={(k === "replies") === replies ? "page" : undefined}
            className={(k === "replies") === replies ? "chip min-h-[36px] bg-ink px-3 text-white" : "chip min-h-[36px] bg-white px-3 text-ink-2 hover:bg-stone-2"}>{label}</Link>
        ))}
      </nav>
    );
    if (replies) {
      const { replyLessons, replyReadiness } = await import("@/lib/messaging/reply-learn");
      const { routingSettings } = await import("@/lib/crm/routing");
      const items: ReplyBizDTO[] = await Promise.all(businesses.map(async (b) => ({
        business: b, mode: (await routingSettings(b)).aiReplyMode, readiness: await replyReadiness(b),
        lessons: (await replyLessons(b, 100)).map((l) => ({ id: l.id, rule: l.rule, ownerDirect: l.ownerDirect, signals: l.signals, hits: l.hits })),
      })));
      body = <div className="space-y-4">{subTabs}<ReplyLessonsTab items={items} isOwner={isOwner} /></div>;
    } else {
    const rows = (await listLessons(businesses)).filter((l) => l.area !== "inbox_replies");
    body = <div className="space-y-4">{subTabs}<LessonsTab isOwner={isOwner} lessons={rows.map((l) => ({ id: l.id, rule: l.rule, business: l.business, status: l.status, ownerDirect: l.ownerDirect, hard: l.hard, usedBy: usedBy(l), createdAt: l.createdAt, hits: l.hits, proposedBy: l.proposedBy, area: l.area }))} /></div>;
    }
  } else if (t === "limits") {
    const [stop, ai, agents] = await Promise.all([getStopState(), getAiStatus(now), agentBudgets(now).catch(() => [])]);
    const { getAgent } = await import("@/lib/ai");
    const d: LimitsDTO = {
      stop: { active: stop.active, since: stop.since, byName: stop.by?.name ?? null, reason: stop.reason },
      ai: { state: ai.state, stateText: AI_STATE_TEXT[ai.state] ?? "", spentText: eur(ai.spentCents), limitText: eur(ai.limitCents), usedPercent: ai.usedPercent },
      agents: agents.slice(0, 12).map((a) => ({ key: a.agentKey, title: getAgent(a.agentKey)?.title ?? tl("autopilot.autopilot.drugoyPomoschnik"), spentText: eur(a.spentCents), limitText: a.limitCents ? eur(a.limitCents) : null, warn: a.warn, exhausted: a.exhausted })),
      isOwner, needs2fa: true,
    };
    body = <LimitsTab d={d} />;
  } else {
    const [rows, shadowDay] = await Promise.all([journalUnion({}, now), lastShadowDay()]);
    body = <JournalTab rows={dto(rows) as UnionDTO[]} shadow={shadowLine(shadowDay)} />;
  }
  return (
    <div className="page-wide space-y-5">
      <header><h1 className="h1">{tl("common.common.chtoSdelalIi")}</h1><p className="sub mt-1">{SUBTITLE[t]}</p></header>
      {body}
    </div>
  );
}

const SUBTITLE: Record<string, string> = {
  get journal() { return tl("autopilot.autopilot.ktoIChtoSdelal"); },
  get lessons() { return tl("autopilot.autopilot.pravilaIzVashihKommentariev"); },
  get auto() { return tl("autopilot.autopilot.chtoIiDelaetSam"); },
  get limits() { return tl("autopilot.autopilot.stopVseIRashod"); },
};

/** Где правило реально учитывается: только помощники, к которым подключены правила (честность §7.2). */
const AGENT_WORD: Record<string, string> = { get daily_brief() { return tl("autopilot.autopilot.utrennyayaSvodka"); }, get carousel_composer() { return tl("autopilot.autopilot.posty"); }, get content_plan_writer() { return tl("autopilot.autopilot.kontentPlan"); }, get marketing_insights() { return tl("autopilot.autopilot.analizReklamy"); } };
const AREA_AGENT: Record<string, string> = { brief: "daily_brief", caption: "carousel_composer", plan: "content_plan_writer", ads: "marketing_insights" };
function usedBy(l: { area: string; agentKeys: string[] }): string[] {
  // правила смет подключены к разбору описания сметы (src/lib/estimates/learn.ts), не через общий контур
  if (l.area === "estimates") return [tl("autopilot.autopilot.smety")];
  const keys = l.agentKeys.length ? l.agentKeys : [AREA_AGENT[l.area]].filter(Boolean);
  return [...new Set(keys)].filter((k) => lessonsWired(k)).map((k) => AGENT_WORD[k]);
}

function limitLines(l: AutonomyLimits): { label: string; value: string }[] {
  const e = (c: number) => `${Math.round(c / 100).toLocaleString(intlLocale())} €`;
  return [
    { label: tl("autopilot.autopilot.soobscheniyaKlientam"), value: tl("autopilot.autopilot.samTolkoPoShablonam", { fromHour: l.messages.fromHour, toHour: l.messages.toHour, perClientPerDay: l.messages.perClientPerDay, undoMinutes: l.messages.undoMinutes }) },
    { label: tl("autopilot.autopilot.publikacii"), value: l.posts.slotsFromApprovedPlan ? tl("autopilot.autopilot.samVSlotyUtverzhdennogo", { perDay: l.posts.perDay }) : tl("autopilot.autopilot.tolkoCherezVasheDa") },
    { label: tl("common.common.reklama"), value: tl("autopilot.autopilot.byudzhetZaRazNe", { stepPct: l.ads.stepPct, minHoursBetween: l.ads.minHoursBetween }) },
    { label: tl("common.common.dengi"), value: tl("autopilot.autopilot.kpDorozheSkidkaBolshe", { quoteCents: e(l.money.quoteCents), discountPct: l.money.discountPct }) },
    { label: tl("autopilot.autopilot.noch"), value: tl("autopilot.autopilot.sDoTolkoVnutrennee", { fromHour: l.night.fromHour, toHour: String(l.night.toHour).padStart(2, "0") }) },
    { label: tl("autopilot.autopilot.rashodNaIi"), value: tl("autopilot.autopilot.vMesyacPreduprezhdenieNa", { monthlyCents: e(l.aiBudget.monthlyCents), warnPercent: l.aiBudget.warnPercent }) },
  ];
}
