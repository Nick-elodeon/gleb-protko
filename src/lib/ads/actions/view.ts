/**
 * View models of the M3 card screens (server side): whether a card can become a decision and why not, the editable budget, the applied
 * action with its «Вернуть как было» blocker, verdicts, and the journal rows. Money fields are omitted for roles without `ads.read`.
 */
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdsAction, Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { CardView } from "@/lib/marketing/cards/store";
import { cardActionable, cardObject, suggestedBudget } from "./cards";
import { revertBlocker } from "./service";
import { getKillSwitch } from "./killswitch";
import { maskIp, parseIp } from "../protect/hits";

export type CardVM = {
  id: string; business: Business | null; title: string; observation: string; explain: string | null; explainMode: string | null; ruleKey: string;
  facts: { label: string; value: string }[]; action: string; risk: string | null; urgent: boolean; status: string; sufficiency: "enough" | "preliminary";
  /** null = «Подготовить решение» is allowed */
  blocker: string | null; kind: "pause" | "budget" | null;
  budget: { currentCents: number; valueCents: number } | null;
  approvalId: string | null;
  applied: { actionId: string; at: string | null; by: string | null; revertBlocker: string | null } | null;
  verify: { d3?: { verdict: string; note: string }; d7?: { verdict: string; note: string } } | null;
};

const money = (v: number) => `${(v / 100).toFixed(2).replace(".", ",").replace(",00", "")} €`;

export async function cardViewModels(s: Session, cards: CardView[], now = new Date()): Promise<CardVM[]> {
  const flags = await loadFeatureFlags();
  const actionsOn = flags["ads.actions"] === true;
  const out: CardVM[] = [];
  for (const c of cards) {
    const full = (await db().select().from(schema.marketingCards).where(eq(schema.marketingCards.id, c.id)))[0];
    if (!full) continue;
    const act = cardActionable(full, now);
    let blocker = act.blocker;
    if (!blocker && !actionsOn) blocker = "Действия в кабинетах выключены: откройте кабинет вручную.";
    if (!blocker && !(c.business && can(s, "ads.propose", { business: c.business }))) blocker = "Решение готовят владелец или менеджер этого бизнеса.";
    let budget: CardVM["budget"] = null;
    const obj = act.kind ? await cardObject(full) : null;
    if (!blocker && act.kind && !obj) blocker = "Объект не найден в кабинете: дождитесь синхронизации.";
    if (!blocker && act.kind === "budget" && obj) {
      if (obj.budgetDailyCents == null || obj.budgetResource === "none" || (obj.level === "campaign" && obj.budgetResource === "adset")) blocker = "Бюджет живёт в группах объявлений: решение по нужной группе.";
      else budget = { currentCents: obj.budgetDailyCents, valueCents: suggestedBudget(full, obj.budgetDailyCents) };
    }
    let applied: CardVM["applied"] = null;
    if (full.actionId) {
      const [a] = await db().select().from(schema.adsActions).where(eq(schema.adsActions.id, full.actionId));
      if (a) {
        const [o] = a.objectId ? await db().select().from(schema.adsObjects).where(eq(schema.adsObjects.id, a.objectId)) : [];
        const [u] = a.decidedBy ? await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, a.decidedBy)) : [];
        applied = { actionId: a.id, at: a.executedAt?.toISOString() ?? null, by: u?.name ?? null, revertBlocker: await revertBlocker(a, o ?? null, now) };
      }
    }
    const v = (full.verify ?? null) as CardVM["verify"];
    out.push({
      id: c.id, business: c.business, title: c.title, observation: c.observation, explain: full.explainText, explainMode: full.explainMode, ruleKey: c.ruleKey,
      facts: c.evidence.facts.map((f) => ({ label: f.label, value: f.unit === "cents" && typeof f.value === "number" ? money(f.value) : f.unit === "pct" ? `${f.value} %` : String(f.value) })),
      action: c.proposal.action, risk: c.proposal.risk ?? null, urgent: c.urgency === "urgent", status: c.status, sufficiency: c.evidence.sufficiency,
      blocker, kind: act.kind, budget, approvalId: full.approvalId, applied, verify: v,
    });
  }
  return out;
}

export type JournalRow = Pick<AdsAction, "id" | "business" | "platform" | "kind" | "status" | "errorRedacted" | "isTest" | "initiator"> & { at: string; objectName: string; before: string; after: string; verdict3: string | null; verdict7: string | null };

const stateText = (x: AdsAction["before"]) => [x.status ? (x.status.toUpperCase().includes("PAUSED") ? "пауза" : "активно") : null, x.budgetDailyCents != null ? `${money(x.budgetDailyCents)}/день` : null, x.text ? `«${x.text}»` : null].filter(Boolean).join(", ") || "—";

/** M4 review (`11` §3.3 п.4): an IP exclusion shows a masked address to everybody but the owner. */
export function ipActionText(x: AdsAction["after"], owner: boolean): string {
  const t = x.text ?? "";
  if (x.level === "remove") return "снять исключение IP";
  if (owner) return `исключить IP ${t}`;
  const [ip, bits] = t.split("/");
  const p = parseIp(ip);
  return `исключить IP ${p ? maskIp(ip) : "•••"}${bits ? `/${bits}` : ""}`;
}

/** «Журнал решений»: own businesses; unassigned rows for the owner only. */
export async function journalRows(s: Session, businesses: Business[], limit = 50): Promise<JournalRow[]> {
  const biz = businesses.filter((b) => s.businesses.includes(b) && can(s, "ads.read", { business: b }));
  const owner = s.role === "owner";
  if (!biz.length && !owner) return [];
  const A = schema.adsActions;
  const rows = await db().select().from(A).where(and(or(biz.length ? inArray(A.business, biz) : undefined, owner ? isNull(A.business) : undefined), inArray(A.status, ["sent", "ok", "failed", "unknown", "reverted", "cancelled"]))).orderBy(desc(A.createdAt)).limit(limit);
  const out: JournalRow[] = [];
  for (const r of rows) {
    const [o] = r.objectId ? await db().select({ name: schema.adsObjects.name }).from(schema.adsObjects).where(eq(schema.adsObjects.id, r.objectId)) : [];
    out.push({ id: r.id, business: r.business, platform: r.platform, kind: r.kind, status: r.status, errorRedacted: r.errorRedacted, isTest: r.isTest, initiator: r.initiator, at: (r.executedAt ?? r.createdAt).toISOString(), objectName: o?.name ?? r.targetExternalId, before: stateText(r.before), after: r.kind === "ip_exclude" ? ipActionText(r.after, owner) : stateText(r.after), verdict3: r.verify3d?.verdict ?? null, verdict7: r.verify7d?.verdict ?? null });
  }
  return out;
}

export async function stopState(s: Session): Promise<{ business: string; on: boolean; reason: string; setAt: string | null }[]> {
  const ks = await getKillSwitch();
  return s.businesses.map((b) => ({ business: b, on: ks[b]?.on === true, reason: ks[b]?.reason ?? "", setAt: ks[b]?.setAt ?? null }));
}
