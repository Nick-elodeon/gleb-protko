import { and, asc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { publicUser } from "@/lib/crm/team";
import { listInvites } from "@/lib/team/invites";
import { PageHeader } from "@/components/ui";
import { executorCandidates, resolveExecutor } from "@/lib/crm/executor";
import { PRESETS, PRESET_IDS, presetLabel } from "@/lib/team/presets";
import { businessWeek, normalizeVacations, normalizeWeek, stateAt, type Week } from "@/lib/team/shift";
import { t } from "@/i18n";
import { TeamView } from "./_components/team-view";
import { ExecutorPicker } from "./_components/executor-picker";
import { HandoverPanel } from "./_components/handover-panel";
import type { InviteItem, Person, PresetInfo, ShiftCfg } from "./_components/team-api";

export const dynamic = "force-dynamic";

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** «Настройки → Команда» (03-spec D15, S15): кто работает в панели, чем может заниматься, приглашения по ссылке, отключение. */
export default async function Team({ searchParams }: { searchParams: Promise<{ handover?: string }> }) {
  const s = await getSession();
  const head = <PageHeader title={t("team.page.title")} back={{ href: "/settings", label: t("team.page.back") }} sub={t("team.page.sub")} />;
  if (!s || !can(s, "user.manage")) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-body text-muted">{t("team.page.ownerOnly")}</div></div>;
  const sp = await searchParams;
  const handover = sp.handover && /^[0-9a-f-]{36}$/i.test(sp.handover) ? sp.handover : null;
  const [users, invites, execs, executor] = await Promise.all([
    db().select().from(schema.users).orderBy(asc(schema.users.createdAt)),
    listInvites(), executorCandidates(), resolveExecutor(),
  ]);
  // Сколько дел осталось на отключённых (для ссылки «Передать дела»).
  const closed = users.filter((u) => !u.active).map((u) => u.id);
  const left = new Map<string, number>();
  if (closed.length) {
    const cnt = sql<number>`count(*)::int`;
    const [a, b, c, d] = await Promise.all([
      db().select({ id: schema.tasks.assigneeId, n: cnt }).from(schema.tasks).where(and(inArray(schema.tasks.assigneeId, closed), notInArray(schema.tasks.status, ["done", "cancelled"]))).groupBy(schema.tasks.assigneeId),
      db().select({ id: schema.deals.ownerId, n: cnt }).from(schema.deals).where(and(inArray(schema.deals.ownerId, closed), eq(schema.deals.status, "open"))).groupBy(schema.deals.ownerId),
      db().select({ id: schema.conversations.assigneeId, n: cnt }).from(schema.conversations).where(and(inArray(schema.conversations.assigneeId, closed), ne(schema.conversations.status, "closed"))).groupBy(schema.conversations.assigneeId),
      db().select({ id: schema.orders.assigneeId, n: cnt }).from(schema.orders).where(and(inArray(schema.orders.assigneeId, closed), notInArray(schema.orders.stage, ["done", "cancelled"]))).groupBy(schema.orders.assigneeId),
    ]);
    for (const r of [...a, ...b, ...c, ...d]) if (r.id) left.set(r.id, (left.get(r.id) ?? 0) + r.n);
  }
  // 0058: working hours / vacation and «Сейчас» of every person
  const shifts = new Map((await db().select().from(schema.userShift)).map((x) => [x.userId, x]));
  const weeks: Partial<Record<"polar" | "homestory", Week>> = { polar: await businessWeek("polar"), homestory: await businessWeek("homestory") };
  const now = new Date();
  const people: Person[] = users.map((u) => {
    const p = publicUser(u);
    const sh = shifts.get(u.id);
    const shift: ShiftCfg = { mode: sh?.mode ?? "business", week: normalizeWeek(sh?.week), vacations: normalizeVacations(sh?.vacations) };
    const st = stateAt({ active: u.active, businesses: u.businesses, ...shift }, weeks, now);
    return { ...p, job: p.job, lastLoginAt: iso(p.lastLoginAt), disabledAt: iso(p.disabledAt), workTotal: left.get(u.id) ?? 0, sections: u.role === "owner" ? null : u.sections ?? null, shift, now: st };
  });
  const presets: PresetInfo[] = PRESET_IDS.map((id) => ({ id, label: presetLabel(id), job: PRESETS[id].job, businesses: PRESETS[id].businesses, flags: PRESETS[id].flags, sections: PRESETS[id].sections, invitable: PRESETS[id].invitable }));
  const items: InviteItem[] = invites.map((i) => ({ ...i, createdAt: i.createdAt.toISOString(), expiresAt: i.expiresAt.toISOString(), acceptedAt: iso(i.acceptedAt), revokedAt: iso(i.revokedAt) } as InviteItem));
  return (
    <div className="page-form">
      {head}
      {handover && <HandoverPanel personId={handover} />}
      <ExecutorPicker options={execs} current={executor?.id ?? null} />
      <TeamView people={people} invites={items} meId={s.userId} presets={presets} bizWeeks={weeks} />
    </div>
  );
}
