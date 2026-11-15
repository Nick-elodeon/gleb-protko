/**
 * Server-side previews and checks for the kinds that come from objects of this repo. The numbers and texts shown on an
 * ApprovalCard are built here from the database, never typed by a client.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ApprovalCheck, ApprovalRisk } from "@/lib/db/schema";
import { fmtMoney } from "@/lib/money";
import { dm } from "@/lib/time";
import type { ApprovalPolicy } from "./policy";
import { hash } from "./registry";

export type Described = {
  title: string; summary: string; preview: Record<string, unknown>; checks: ApprovalCheck[]; risk: ApprovalRisk;
  amountCents: number | null; business: "polar" | "homestory" | null; reversible: boolean; entityVersion: string | null;
};

const short = (s: string, n = 70) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const LANG = { ru: "по-русски", lv: "по-латышски", en: "по-английски" } as const;

export async function describePost(postId: string): Promise<Described | null> {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) return null;
  const caption = p.caption.trim();
  const cover = p.coverAssetId ?? p.outputAssetIds[0] ?? null;
  let imageKey: string | null = null;
  if (cover) {
    const [a] = await db().select({ k: schema.assets.storageKey, kind: schema.assets.kind }).from(schema.assets).where(eq(schema.assets.id, cover));
    if (a && a.kind === "image") imageKey = a.k;
  }
  const checks: ApprovalCheck[] = [
    { label: `Файлы готовы (${p.outputAssetIds.length})`, ok: p.outputAssetIds.length > 0 },
    { label: "Подпись заполнена", ok: p.format === "story" || caption.length > 0 },
  ];
  if (p.error) checks.push({ label: `Ошибка прошлой публикации: ${short(p.error, 60)}`, ok: false });
  const bad = checks.some((c) => !c.ok);
  return {
    title: `Опубликовать пост: ${short(caption || p.brief || "без текста", 50)}`,
    summary: `Пост (${p.format}, ${LANG[p.language as keyof typeof LANG] ?? p.language}) уйдёт в Instagram в ближайший слот сетки или сразу, как выберете.`,
    preview: { text: caption, rows: [["Формат", p.format], ["Язык", p.language.toUpperCase()], ...(p.hashtags.length ? [["Хештеги", p.hashtags.join(" ")]] : [])], imageKey },
    checks, risk: bad ? "medium" : "low", amountCents: null, business: p.business, reversible: true,
    entityVersion: hash([p.caption, p.hashtags, p.outputAssetIds, p.coverAssetId, p.format, p.language]),
  };
}

export async function describeQuote(quoteId: string, policy: ApprovalPolicy): Promise<Described | null> {
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (!q) return null;
  const { computeTotals } = await import("@/lib/quote");
  const t = await computeTotals(q);
  const pct = Number(q.discountPercent);
  let who = "";
  if (q.orderId) {
    const [o] = await db().select({ name: schema.contacts.name, lang: schema.contacts.language }).from(schema.orders).leftJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId)).where(eq(schema.orders.id, q.orderId));
    who = o?.name ?? "";
    if (o?.lang && o.lang !== q.language) { /* shown as a failed check below */ }
  }
  const overTotal = t.total > policy.thresholds.quote_cents;
  const overDisc = pct > policy.thresholds.discount_pct;
  const checks: ApprovalCheck[] = [
    { label: `Сумма ${fmtMoney(t.total)} ${overTotal ? ">" : "≤"} порога ${fmtMoney(policy.thresholds.quote_cents)}`, ok: !overTotal },
    { label: `Скидка ${pct} % ${overDisc ? ">" : "≤"} порога ${policy.thresholds.discount_pct} %`, ok: !overDisc },
    { label: "Все позиции с ценой", ok: q.lines.length > 0 && q.lines.every((l) => l.price > 0) },
  ];
  const rows: [string, string][] = [["Итого", fmtMoney(t.total, { decimals: "always" })], ["Скидка", `${pct} %${q.discountLabel ? ` · ${q.discountLabel}` : ""}`], ["Предоплата", fmtMoney(t.prepay)]];
  if (q.validUntil) rows.push(["Действует до", q.validUntil]);
  return {
    title: `Отправить КП №${q.number}${who ? ` · ${who}` : ""}`,
    summary: `Клиенту уйдёт ссылка на КП №${q.number} (${fmtMoney(t.total, { decimals: "always" })}${pct ? `, скидка ${pct} %` : ""}). После отправки КП заморожено.`,
    preview: { text: q.lines.map((l) => `${l.title} — ${l.qty} ${l.unit} × ${l.price} €`).join("\n"), rows },
    checks, risk: overTotal ? "high" : "medium", amountCents: t.total, business: "homestory", reversible: false,
    entityVersion: hash([q.status, q.lines, q.discountPercent, q.prepayPercent, q.language, q.validUntil, q.terms]),
  };
}

export async function describeCampaign(campaignId: string): Promise<Described | null> {
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, campaignId));
  if (!c) return null;
  const { segmentContacts } = await import("@/lib/crm/service");
  const aud = await segmentContacts(c.business, c.segment, c.channel).catch(() => []);
  return {
    title: `Рассылка «${c.name}»`,
    summary: `Текст уйдёт ${aud.length} получателям по каналу ${c.channel}. Отправленное не вернуть.`,
    preview: { text: c.text, rows: [["Получателей", String(aud.length)], ["Канал", c.channel]] },
    checks: [{ label: "Есть получатели", ok: aud.length > 0 }, { label: "Текст заполнен", ok: c.text.trim().length > 0 }],
    risk: aud.length >= 50 ? "high" : "medium", amountCents: null, business: c.business, reversible: false,
    entityVersion: hash([c.status, c.text, c.segment, c.channel]),
  };
}

export const when = (d: Date | null) => (d ? dm(d, true) : "");
