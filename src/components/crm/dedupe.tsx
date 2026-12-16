/**
 * Серверные части «Возможного дубля»: полоса на карточке клиента, ссылка в панели переписки, «Расклеить» в истории.
 * Видят и действуют владелец и менеджер; клиент из чужого предприятия не показывается.
 */
import Link from "next/link";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { getSession } from "@/lib/auth";
import { dm } from "@/lib/time";
import { openDuplicatesOf, reachOf, type OpenDuplicate } from "@/lib/crm/identity";
import { previewMerge, undoableMerges } from "@/lib/crm/merge";
import { identityLabel } from "./reach";
import { DuplicateBannerClient, UndoMergeRow, type MergeData, type MergeSide } from "./merge-dialog";
import { t as tl } from "@/i18n";

const sees = (s: Session | null, businesses: readonly string[]) => !!s && (s.role === "owner" || businesses.length === 0 || businesses.some((b) => (s.businesses as string[]).includes(b)));
const canAct = (s: Session | null) => !!s && (s.role === "owner" || s.role === "manager");

/** Открытые подсказки, которые человеку можно показать (чужие предприятия — нет). */
async function visibleDuplicates(contactId: string, s: Session | null): Promise<OpenDuplicate[]> {
  if (!s || s.role === "staff" || s.role === "viewer") return [];
  return (await openDuplicatesOf(contactId)).filter((d) => sees(s, d.other.businesses));
}

const WHY: Record<string, () => string> = {
  phone: () => tl("dedupe.why.phone"), email: () => tl("dedupe.why.email"), ig_username: () => tl("dedupe.why.ig_username"), ig_id: () => tl("dedupe.why.ig_id"),
  tg_id: () => tl("dedupe.why.tg_id"), wa_id: () => tl("dedupe.why.wa_id"), messenger_psid: () => tl("dedupe.why.messenger_psid"),
  name_exact: () => tl("dedupe.why.name_exact"), name_partial: () => tl("dedupe.why.name_partial"), name_similar: () => tl("dedupe.why.name_similar"),
  ambiguous: () => tl("dedupe.why.ambiguous"), shared_value: () => tl("dedupe.why.shared_value"),
};
const CH: Record<string, () => string> = {
  whatsapp: () => tl("dedupe.ch.whatsapp"), instagram: () => tl("dedupe.ch.instagram"), email: () => tl("dedupe.ch.email"), telegram_bot: () => tl("dedupe.ch.telegram_bot"),
  messenger: () => tl("dedupe.ch.messenger"), calls: () => tl("dedupe.ch.calls"), form: () => tl("dedupe.ch.form"), bitrix: () => tl("dedupe.ch.bitrix"),
  altegio: () => tl("dedupe.ch.altegio"), sms: () => tl("dedupe.ch.sms"), phone: () => tl("dedupe.ch.calls"), web: () => tl("dedupe.ch.form"), telegram: () => tl("dedupe.ch.telegram_bot"), meta_lead: () => tl("dedupe.ch.form"),
};

/** Словами: «тот же e-mail и то же имя». */
export function whyText(d: Pick<OpenDuplicate, "reasons">): string {
  const parts: string[] = [];
  for (const r of d.reasons) {
    const text = WHY[r.kind]?.();
    if (!text) continue;
    if (!parts.includes(text)) parts.push(text);
  }
  if (!parts.length) return tl("dedupe.why.shared_value");
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")}${tl("dedupe.why.joiner")}${parts[parts.length - 1]}`;
}

async function sideOf(id: string, owners: Map<string, string>, rows: Map<string, typeof schema.contacts.$inferSelect>): Promise<MergeSide> {
  const c = rows.get(id)!;
  return { id: c.id, name: c.name, since: dm(c.createdAt), phone: c.phone, email: c.email, address: c.address, language: c.language, ownerId: c.ownerId, ownerName: c.ownerId ? owners.get(c.ownerId) ?? null : null };
}

export async function mergeDataFor(aId: string, bId: string): Promise<MergeData | null> {
  const rows = await db().select().from(schema.contacts).where(inArray(schema.contacts.id, [aId, bId]));
  if (rows.length !== 2) return null;
  const byId = new Map(rows.map((r) => [r.id, r]));
  // остаётся старшая карточка: у неё больше истории
  const [a, b] = [byId.get(aId)!, byId.get(bId)!];
  const [keep, other] = a.createdAt <= b.createdAt ? [a, b] : [b, a];
  const ownerIds = [keep.ownerId, other.ownerId].filter((x): x is string => !!x);
  const owners = new Map((ownerIds.length ? await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, ownerIds)) : []).map((u) => [u.id, u.name]));
  const [r1, r2, counts] = await Promise.all([reachOf(keep.id), reachOf(other.id), previewMerge(other.id)]);
  const channels = [...new Set([...r1, ...r2].map((r) => identityLabel(r)).filter(Boolean))];
  const chLabel = (c: string) => CH[c]?.() ?? c;
  return {
    keep: await sideOf(keep.id, owners, byId), other: await sideOf(other.id, owners, byId), channels,
    counts: { conversations: counts.conversations, channels: counts.channels.map(chLabel), deals: counts.deals, orders: counts.orders, estimates: counts.estimates, files: counts.files, notes: counts.notes, tasks: counts.tasks },
  };
}

/** Полоса «Возможный дубль» на карточке клиента (первая, самая уверенная подсказка). */
export async function DuplicateBanner({ contactId }: { contactId: string }) {
  const s = await getSession();
  const [d] = await visibleDuplicates(contactId, s);
  if (!d) return null;
  const act = canAct(s);
  const data = act ? await mergeDataFor(contactId, d.other.id) : null;
  return <DuplicateBannerClient thisId={contactId} otherId={d.other.id} otherName={d.other.name} since={dm(d.other.createdAt)} why={whyText(d)} score={d.score} data={data} canAct={act} />;
}

/** Ссылка в панели клиента внутри переписки: «Возможный дубль: «Ilze B.» из Messenger — склеить». */
export async function DuplicateLink({ contactId }: { contactId: string }) {
  const s = await getSession();
  const [d] = await visibleDuplicates(contactId, s);
  if (!d) return null;
  return (
    <Link href={`/crm/contacts/${contactId}#duplicate`} data-testid="duplicate-link" className="mt-2 flex min-h-[44px] items-center gap-1.5 rounded-lg bg-warn/10 px-2.5 py-1.5 text-small font-semibold text-warn-text hover:bg-warn/15">
      {tl("dedupe.link.text", { name: d.other.name || "—" })}
    </Link>
  );
}

/** «Склеено с … Расклеить» — 30 дней. */
export async function UndoMerges({ contactId }: { contactId: string }) {
  const s = await getSession();
  if (!canAct(s)) return null;
  const rows = await undoableMerges(contactId);
  if (!rows.length) return null;
  return (
    <section className="mb-4" aria-label={tl("dedupe.undo.title")}>
      <ul className="card divide-y divide-line">
        {rows.map((m) => <UndoMergeRow key={m.id} keptId={contactId} mergeId={m.id} name={String((m.absorbed as { name?: string }).name || "—")} date={dm(m.mergedAt)} until={dm(m.undoUntil)} />)}
      </ul>
    </section>
  );
}
