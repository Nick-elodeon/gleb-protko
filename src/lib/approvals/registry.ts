/**
 * What each approval kind is: its label, its main button, how to fingerprint the object (stale check) and how to carry the
 * decision out. A kind without a `run` only emits `approval.decided` (the engine or another package reacts to it).
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Approval } from "@/lib/db/schema";
import type { KindEffect } from "@/lib/contracts";
import { kindEffect } from "./effects";
import { kindLabel } from "./kind-text";

export type RunContext = { actorName: string | null; actorId: string | null; via: string | null };

export type KindSpec = {
  /** «Публикация поста» — group heading and chip. */
  label: string;
  /** Text of the main button («Опубликовать», «Отправить»). */
  primary: string;
  /** Group name in the «Решения» list. */
  group: string;
  /** What the action does outside the panel; default from `effects.ts` (unknown kind = not batchable). */
  effect?: KindEffect;
  /** Keys of `payload` the approver may edit before approving. */
  editable?: string[];
  /** Telegram may carry [Одобрить] [Отклонить] for this kind (no client texts, no money). */
  telegramButtons?: boolean;
  /** Fingerprint of the object now; differs from `entityVersion` → «Устарел». */
  version?: (entityId: string) => Promise<string | null>;
  /** Carry the decision out. Runs once, outside the decision transaction, after the batch undo window. */
  run?: (a: Approval, ctx: RunContext) => Promise<void>;
};

const SPECS = new Map<string, KindSpec>();
export const registeredKinds = (): string[] => [...SPECS.keys()];
export const registerKind = (kind: string, spec: KindSpec) => void SPECS.set(kind, spec);
export function kindSpec(kind: string): KindSpec & { effect: KindEffect } {
  const spec = SPECS.get(kind) ?? { label: kindLabel(kind), primary: "Одобрить", group: "Прочее" };
  return { ...spec, effect: spec.effect ?? kindEffect(kind) } as KindSpec & { effect: KindEffect };
}

export const hash = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The ONE fingerprint of the content of a post: the approval card (`describePost`), the stale check of the decision, and the
 * publishing worker (`request_hash` of a delivery) all use it, so «Устарел» and «пост изменён после одобрения» are the same fact.
 * Wave 5: a post with versions is also fingerprinted by its version and composition (SOCIAL-ASSIST-PORT §4.4). Posts without
 * versions keep the wave 2 fingerprint, so approvals that already wait do not turn «Устарел» after the migration.
 */
export function postFingerprint(p: { caption: string; hashtags: string[]; outputAssetIds: string[]; coverAssetId: string | null; format: string; language: string; currentVersion: number; composition: unknown; videoOptions?: { metaAudio?: unknown } | null }): string {
  const base = [p.caption, p.hashtags, p.outputAssetIds, p.coverAssetId, p.format, p.language];
  // A Meta sound of a Reel is part of what was approved (only when set: posts without it keep their fingerprint).
  const audio = p.videoOptions?.metaAudio ? [["metaAudio", p.videoOptions.metaAudio]] : [];
  return hash(p.currentVersion > 0 ? [...base, p.currentVersion, p.composition, ...audio] : [...base, ...audio]);
}
async function postVersion(id: string) {
  if (!UUID.test(id)) return null;
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, id));
  return p ? postFingerprint(p) : null;
}
async function quoteVersion(id: string) {
  if (!UUID.test(id)) return null;
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, id));
  return q ? hash([q.status, q.lines, q.discountPercent, q.prepayPercent, q.language, q.validUntil, q.terms]) : null;
}
async function campaignVersion(id: string) {
  if (!UUID.test(id)) return null;
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  return c ? hash([c.status, c.text, c.segment, c.channel]) : null;
}

registerKind("post.publish", {
  label: "Публикация поста", primary: "Одобрить", group: "Посты на публикацию", editable: ["when", "channels", "format"], telegramButtons: true,
  version: postVersion,
  async run(a, ctx) {
    if (a.entityType !== "post" || !a.entityId) return;
    const { approvePost } = await import("@/lib/posts");
    const p = { ...a.payload, ...(a.editedPayload ?? {}) } as { when?: string; channels?: unknown; format?: unknown };
    // a card approved after its planned time has passed: take the next free slot instead of failing with "time is in the past"
    const at = p.when && p.when !== "now" && p.when !== "slot" ? new Date(p.when) : null;
    // (a time closer than the one minimum of a planned publication, schedule-min.ts, is not a plan any more: the next free time)
    const when = p.when === "now" ? "now" : at && at.getTime() > Date.now() + SCHEDULE_MIN_LEAD_MS ? at : "slot";
    // Package E: the decision carries the channels and the format; the approval id stays on the deliveries (rights are re-checked then).
    const channels = Array.isArray(p.channels) ? p.channels.filter((c): c is string => typeof c === "string").slice(0, 8) : undefined;
    await approvePost(a.entityId, when, ctx.actorName ?? "approvals", { channels, format: p.format === "story" ? "story" : undefined, approvalId: a.id, userId: ctx.actorId });
  },
});

async function runSendQuote(a: Approval, ctx: RunContext) {
  if (a.entityType !== "quote" || !a.entityId) return;
  const { sendQuote } = await import("@/lib/quote");
  await sendQuote(a.entityId, { id: ctx.actorId, name: ctx.actorName ?? undefined });
}
registerKind("quote.send", { label: "Отправка коммерческого предложения", primary: "Отправить", group: "Предложения и скидки", version: quoteVersion, run: runSendQuote });
registerKind("discount", { label: "Скидка", primary: "Одобрить скидку", group: "Предложения и скидки", version: quoteVersion, run: runSendQuote });

registerKind("campaign.send", {
  label: "Рассылка", primary: "Отправить", group: "Рассылки", version: campaignVersion,
  async run(a) {
    if (a.entityType !== "campaign" || !a.entityId) return;
    const { and, eq: e } = await import("drizzle-orm");
    const { enqueue, Q } = await import("@/lib/queue");
    const [row] = await db().update(schema.campaigns).set({ status: "scheduled", scheduledAt: new Date() })
      .where(and(e(schema.campaigns.id, a.entityId), e(schema.campaigns.status, "draft"))).returning({ id: schema.campaigns.id });
    if (row) await enqueue(Q.sendCampaign, { campaignId: row.id }, { singletonKey: `campaign:${row.id}` });
  },
});

// Wave 5C: an expense over the threshold waits as `needs_approval` until this decision; «Одобрить» confirms it, a rejection / expiry is
// picked up by `syncExpenseApprovals` (billing/expenses.ts) when the list is opened.
registerKind("expense", {
  label: "Расход", primary: "Одобрить расход", group: "Деньги",
  async run(a, ctx) {
    if (a.entityType !== "expense" || !a.entityId) return;
    const { confirmExpenseByApproval } = await import("@/lib/billing/expenses");
    await confirmExpenseByApproval(a.entityId, ctx.actorId);
  },
});
registerKind("refund", { label: "Возврат", primary: "Одобрить возврат", group: "Деньги" });
registerKind("rule.level_change", {
  label: "Предложение Автопилота", primary: "Принять", group: "Автопилот",
  // «Решать без меня» по функции ИИ (payload.fn): после «Да» уровень 4. Карточки процессов автопилота (payload.ruleKey) применяет движок.
  async run(a, ctx) {
    const { applyLevelChange } = await import("@/lib/decisions/level-change");
    await applyLevelChange({ ...a.payload, ...(a.editedPayload ?? {}) }, ctx.actorId);
  },
});
// Wave 5C: `outbox.send` about an invoice delivers it (link + message / task «Отправить вручную»).
registerKind("outbox.send", {
  label: "Сообщение клиенту", primary: "Отправить", group: "Сообщения клиентам",
  async run(a, ctx) {
    if (a.entityType !== "invoice" || !a.entityId) return;
    const { deliverInvoice } = await import("@/lib/billing/send");
    await deliverInvoice(a.entityId, ctx.actorId ? { kind: "user", id: ctx.actorId } : { kind: "system" });
  },
});

// Wave 3 (3B): lab kinds (`lab.hypotheses`, `lab.launch`, `lab.report`, `lab.decision`) are decidable from any process.
// kinds.ts does not import this registry (no cycle).
import { LAB_KINDS } from "@/lib/lab/kinds";
for (const [k, spec] of Object.entries(LAB_KINDS)) registerKind(k, spec);

// Wave 5 (package A): content kinds (`content.plan`, `content.lesson`, `content.connect`, `ads.hypothesis`).
// kinds.ts does not import this registry (no cycle). Packages add `run` in src/lib/content/kinds.ts.
import { CONTENT_KINDS } from "@/lib/content/kinds";
for (const [k, spec] of Object.entries(CONTENT_KINDS)) registerKind(k, spec);

// Wave 5 (package 5A): `message.send` (AI draft of a reply) and `quote.draft` (AI draft of a quote). Effects: src/lib/messaging/kinds.ts.
import { MESSAGING_KINDS } from "@/lib/messaging/kinds";
for (const [k, spec] of Object.entries(MESSAGING_KINDS)) registerKind(k, spec);
// Wave 5 (package E): «Данные клиента» kinds (`data.delete`, `data.retention`). kinds.ts imports the services lazily (no cycle).
import { DATA_KINDS } from "@/lib/data/kinds";
for (const [k, spec] of Object.entries(DATA_KINDS)) registerKind(k, spec);
// Wave 6 (package 6B): `month.close` (owner only). kinds.ts imports the service lazily (no cycle).
import { REPORT_KINDS } from "@/lib/reports/kinds";
for (const [k, spec] of Object.entries(REPORT_KINDS)) registerKind(k, spec);
// M3-1: cabinet actions (`ads.pause` / `ads.resume` / `ads.budget` / `ads.negative` / `ads.keyword` / `ads.revert`). kinds.ts imports the executor lazily.
import { ADS_KINDS } from "@/lib/ads/actions/kinds";
for (const [k, spec] of Object.entries(ADS_KINDS)) registerKind(k, spec);
// Запуск рекламы из панели (перенос из Social Assist): `ads.create` (на паузе) и `ads.launch` (включить). kinds.ts imports the service lazily.
import { LAUNCH_APPROVAL_KINDS } from "@/lib/ads/launch/kinds";
for (const [k, spec] of Object.entries(LAUNCH_APPROVAL_KINDS)) registerKind(k, spec);
// M4: emergency stop release, IP exclusions, autopause confirmation
import { M4_KINDS } from "./kinds/ads-emergency-stop";
for (const [k, spec] of Object.entries(M4_KINDS)) registerKind(k, spec);
// Отписка (S14 + ИИ): `consent.unsubscribe` — «Остановить автосообщения?». kinds.ts imports the service lazily (no cycle).
import { CONSENT_KINDS } from "@/lib/consent/kinds";
import { SCHEDULE_MIN_LEAD_MS } from "@/lib/content/schedule-min";
for (const [k, spec] of Object.entries(CONSENT_KINDS)) registerKind(k, spec);
