import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import { desc } from "drizzle-orm";
import { listProcesses, type ProcessView } from "@/lib/autopilot/registry";
import { journal, summary, formatSaved } from "@/lib/autopilot/journal";
import { getPause } from "@/lib/autopilot/pause";
import { AutopilotBoard, type ContactOpt, type JournalDTO } from "@/components/autopilot/board";

export const dynamic = "force-dynamic";

const dto = <T,>(x: T): unknown => JSON.parse(JSON.stringify(x));

/** «Автопилот» (SPEC §3.16): сводка дня, процессы с режимом словами, журнал, пауза всех исходящих. */
export default async function Autopilot({ searchParams }: { searchParams: Promise<{ tab?: string; rule?: string }> }) {
  const [session, sp] = await Promise.all([getSession(), searchParams]);
  const now = new Date();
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
