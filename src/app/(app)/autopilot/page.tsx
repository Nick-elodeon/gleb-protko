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
import { AutoTab, JournalTab, LimitsTab, type LimitsDTO, type UnionDTO } from "@/components/autopilot/ai-tabs";
import { AutopilotBoard, type ContactOpt, type JournalDTO } from "@/components/autopilot/board";

export const dynamic = "force-dynamic";

const dto = <T,>(x: T): unknown => JSON.parse(JSON.stringify(x));

/** «Автопилот» (SPEC §3.16): сводка дня, процессы с режимом словами, журнал, пауза всех исходящих. */
export default async function Autopilot({ searchParams }: { searchParams: Promise<{ tab?: string; rule?: string }> }) {
  const [session, sp] = await Promise.all([getSession(), searchParams]);
  const now = new Date();
  if ((await loadFeatureFlags())["ui.owner_v2"] === true) return <AutopilotV2 tab={sp.tab} now={now} isOwner={session?.role === "owner"} />;
  const tab = sp.tab === "journal" ? "journal" : "processes";
  const [processes, sum, pause, rows, cs] = await Promise.all([
    listProcesses(now), summary(now), getPause(now),
    tab === "journal" ? journal({ limit: 100, rule: sp.rule }) : Promise.resolve([]),
    db().select({ id: schema.contacts.id, name: schema.contacts.name, language: schema.contacts.language }).from(schema.contacts).orderBy(desc(schema.contacts.createdAt)).limit(12),
  ]);
  return (
    <div className="page-wide space-y-5">
      <header><h1 className="h1">Автопилот</h1><p className="sub mt-1">Что система делает за вас, кто это разрешил и как это остановить.</p></header>
      <AutopilotBoard processes={dto(processes) as ProcessView[]} journal={dto(rows) as JournalDTO[]} contacts={cs as ContactOpt[]} pause={dto(pause) as { until: string | null; by: string | null; at: string } | null} tab={tab}
        canEdit={!!session && can(session, "rule.level.change")} summary={{ auto: sum.auto, waiting: sum.waiting, failed: sum.failed, savedText: formatSaved(sum.savedMin), failedRows: dto(sum.failedRows) as JournalDTO[] }} />
    </div>
  );
}

const eur = (cents: number) => `${(cents / 100).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const AI_STATE_TEXT: Record<string, string> = {
  ok: "ИИ работает.", warn: "Лимит ИИ почти исчерпан.", paused: "ИИ на паузе.", exhausted: "Лимит ИИ исчерпан: работают только правила.",
  not_connected: "ИИ не подключён.", stopped: "Всё остановлено кнопкой «Стоп».",
};

/** `ui.owner_v2`: «Журнал» (по умолчанию) · «Без моего Да» · «Лимиты» (`?tab=journal|auto|limits`). Старый экран ниже не меняется. */
async function AutopilotV2({ tab, now, isOwner }: { tab?: string; now: Date; isOwner: boolean }) {
  const t = tab === "auto" || tab === "limits" ? tab : "journal";
  const dto = <T,>(x: T): unknown => JSON.parse(JSON.stringify(x));
  let body: React.ReactNode;
  if (t === "auto") {
    const procs = await listProcesses(now);
    body = <AutoTab processes={procs.map((p) => ({ key: p.key, title: p.title, group: p.group, levelWord: p.enabled ? levelWord(p.level) : "Выключен" }))} />;
  } else if (t === "limits") {
    const [stop, ai] = await Promise.all([getStopState(), getAiStatus(now)]);
    const d: LimitsDTO = {
      stop: { active: stop.active, since: stop.since, byName: stop.by?.name ?? null, reason: stop.reason },
      ai: { state: ai.state, stateText: AI_STATE_TEXT[ai.state] ?? "", spentText: eur(ai.spentCents), limitText: eur(ai.limitCents), usedPercent: ai.usedPercent },
      isOwner, needs2fa: true,
    };
    body = <LimitsTab d={d} />;
  } else {
    body = <JournalTab rows={dto(await journalUnion({}, now)) as UnionDTO[]} />;
  }
  return (
    <div className="page-wide space-y-5">
      <header><h1 className="h1">Что сделал ИИ</h1><p className="sub mt-1">Кто и что сделал за неделю: ИИ, правило или человек.</p></header>
      {body}
    </div>
  );
}
