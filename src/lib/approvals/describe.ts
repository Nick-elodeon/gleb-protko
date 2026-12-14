/**
 * Server-side previews and checks for the kinds that come from objects of this repo. The numbers and texts shown on an
 * ApprovalCard are built here from the database, never typed by a client.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ApprovalCheck, ApprovalRisk, Quote } from "@/lib/db/schema";
import type { Totals } from "@/lib/money";
import { fmtMoney } from "@/lib/money";
import { dm } from "@/lib/time";
import type { ApprovalPolicy } from "./policy";
import { hash, postFingerprint } from "./registry";
import { checkPost, defaultFormat, resolveTargets, targetLabel } from "@/lib/content/publish/deliveries";
import { postCardTitle } from "./post-label";

export type Described = {
  title: string; summary: string; preview: Record<string, unknown>; checks: ApprovalCheck[]; risk: ApprovalRisk;
  amountCents: number | null; business: "polar" | "homestory" | null; reversible: boolean; entityVersion: string | null;
};

const short = (s: string, n = 70) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** Имя поста для заголовка карточки: первая строка подписи, иначе заголовок слайда 1, иначе тема (03-spec §4.3). Никогда не «Пост 7». */
export function postName(p: { caption: string; brief?: string | null; composition?: unknown; format?: string }, max = 40): string {
  const first = (t: string | null | undefined) => (t ?? "").split(/\r?\n/).map((x) => x.trim()).find(Boolean) ?? "";
  const headline = (p.composition as { slides?: { copy?: { headline?: string } }[] } | null | undefined)?.slides?.[0]?.copy?.headline ?? "";
  // a story has no caption (older ones carry the writer's note for the owner there): never its name
  const n = (p.format === "story" ? "" : first(p.caption)) || first(headline) || first(p.brief);
  return n ? short(n, max) : "без названия";
}
/** Round 2: «Карусель · LV», never «Пост (carousel, по-латышски)» — the format in the glossary word, the language as its code. */
const FORMAT_WORD: Record<string, string> = { post: "Фото", carousel: "Карусель", story: "Сторис", reel: "Reels" };
const fmtLang = (format: string, language: string) => `${FORMAT_WORD[format] ?? format} · ${language.toUpperCase()}`;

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
  if (p.currentVersion > 0) {
    const { qualityChecks } = await import("@/lib/content/carousel/checks");
    checks.push(...qualityChecks(p.quality as never));
  }
  {
    // M1-9: the marketing linter (health promises, personal attributes, superlatives, music) as checks of the card.
    const { lintPost, lintChecks } = await import("@/lib/marketing/creative/post-lint");
    const r = await lintPost(p);
    checks.push(...lintChecks(r.findings, r.acks));
  }
  if (p.error) checks.push({ label: `Ошибка прошлой публикации: ${short(p.error, 60)}`, ok: false });
  // Package E: where the post goes (connected account → automatic, otherwise a manual package) and whether the files pass the rules.
  const format = defaultFormat(p);
  const targets = p.outputAssetIds.length ? await resolveTargets(p, ["instagram"], format).catch(() => []) : [];
  const where = targets.map((t) => `${targetLabel(t)}${t.manual && t.note ? ` (${t.note})` : t.note ? ` (${t.note})` : ""}`);
  for (const t of targets) {
    if (t.manual) { checks.push({ label: `${targetLabel(t)}: выгрузка файлов, опубликовать нужно руками`, ok: true }); continue; }
    const issues = await checkPost(p, t.network, t.format).catch(() => []);
    checks.push({ label: issues.length ? `${targetLabel(t)}: ${issues[0].message}` : `Файлы проходят правила: ${targetLabel(t)}`, ok: issues.length === 0 });
  }
  // The Meta sound chosen for a Reel is part of what the person approves.
  const ma = p.format === "reel" ? p.videoOptions?.metaAudio : undefined;
  const audioRows: string[][] = ma ? [["Музыка Instagram", `${ma.title}${ma.artist ? ` — ${ma.artist}` : ""}${ma.fallbackWithoutAudio ? " (без музыки, если Meta не примет)" : ""}`]] : [];
  const bad = checks.some((c) => !c.ok);
  const manual = targets.length > 0 && targets.every((t) => t.manual);
  const name = postName(p);
  if (p.origin === "video") {
    // «Опубликовать ролик?» (видео из бота, `video-editor/auto.ts`): честная метка Instagram этого бизнеса, как смонтировано, «Другой монтаж»
    const { videoCardInfo, videoEditorHref } = await import("@/lib/video-editor/auto-card");
    const { cardTexts } = await import("@/lib/video-editor/auto-texts");
    const v = await videoCardInfo(postId).catch(() => null);
    const handle = targets.find((x) => !x.manual)?.handle ?? null;
    const ig = { connected: targets.length > 0 && !manual, handle };
    const [vp] = v?.projectId ? await db().select({ title: schema.videoProjects.title }).from(schema.videoProjects).where(eq(schema.videoProjects.id, v.projectId)) : [];
    const vname = caption ? name : short(vp?.title ?? name, 40);
    const x = cardTexts({ name: vname, manual, ig, how: v?.how ?? "rules", seconds: v?.seconds ?? 0 });
    return {
      title: x.title, summary: x.summary,
      preview: {
        text: caption, name: vname, manual, origin: "video", videoName: vname, how: v?.how ?? "rules", ig, igLabel: x.ig,
        ...(v?.projectId ? { videoHref: videoEditorHref(v.projectId, v.assetId) } : {}),
        rows: [["Формат", FORMAT_WORD[p.format] ?? p.format], ["Язык", p.language.toUpperCase()], ...(where.length ? [["Куда", where.join(", ")]] : []), ...audioRows], imageKey,
      },
      checks, risk: bad ? "medium" : "low", amountCents: null, business: p.business, reversible: false, entityVersion: postFingerprint(p),
    };
  }
  return {
    title: manual ? `Опубликуйте сами: «${name}» (пакет готов)` : postCardTitle(name),
    summary: `${fmtLang(p.format, p.language)} уйдёт: ${where.join("; ") || "в Instagram"}. Время: ближайшее свободное время или «сейчас». Facebook и Threads можно добавить в списке каналов.`,
    preview: { text: caption, name, manual, origin: p.origin ?? null, slides: (p.composition as { slides?: unknown[] } | null)?.slides?.length ?? p.outputAssetIds.length, rows: [["Формат", FORMAT_WORD[p.format] ?? p.format], ["Язык", p.language.toUpperCase()], ...(where.length ? [["Куда", where.join(", ")]] : []), ...audioRows, ...(p.hashtags.length ? [["Хештеги", p.hashtags.join(" ")]] : [])], imageKey },
    // A post that went out cannot be recalled by the panel: it is deleted by hand in Instagram (03-spec §4.3). Before it goes out «Отменить» works (ExecState `scheduled`).
    checks, risk: bad ? "medium" : "low", amountCents: null, business: p.business, reversible: false,
    entityVersion: postFingerprint(p),
  };
}

export async function describeQuote(quoteId: string, policy: ApprovalPolicy): Promise<Described | null> {
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (!q) return null;
  const { computeTotals } = await import("@/lib/quote");
  const t = await computeTotals(q);
  let who = "";
  if (q.orderId) {
    const [o] = await db().select({ name: schema.contacts.name }).from(schema.orders).leftJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId)).where(eq(schema.orders.id, q.orderId));
    who = o?.name ?? "";
  }
  return describeQuoteState(q, t, who, policy);
}

export type QuoteState = Pick<Quote, "number" | "lines" | "discountPercent" | "discountLabel" | "prepayPercent" | "language" | "validUntil" | "terms" | "status">;

/** Fingerprint of a quote for the stale check: the same value for `kindSpec("quote.send").version` and for the card. */
export const quoteFingerprint = (q: Pick<Quote, "status" | "lines" | "discountPercent" | "prepayPercent" | "language" | "validUntil" | "terms">) =>
  hash([q.status, q.lines, q.discountPercent, q.prepayPercent, q.language, q.validUntil, q.terms]);

/**
 * Card of a quote from its state and the totals counted by code (`computeTotals`). One place for the first card and for «версия 2»:
 * the limits (amount, discount, priced lines) are checked against the policy of this moment, never copied from the previous card.
 */
export function describeQuoteState(q: QuoteState, t: Pick<Totals, "total" | "prepay">, who: string, policy: ApprovalPolicy): Described {
  const pct = Number(q.discountPercent);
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
    title: short(`Отправить предложение №${q.number}${who ? ` · ${who}` : ""} на ${fmtMoney(t.total, { decimals: "auto" })}`, 90),
    summary: `Клиенту уйдёт ссылка на коммерческое предложение №${q.number} (${fmtMoney(t.total, { decimals: "always" })}${pct ? `, скидка ${pct} %` : ""}). После отправки его не изменить.`,
    preview: { text: q.lines.map((l) => `${l.title} — ${l.qty} ${l.unit} × ${l.price} €`).join("\n"), rows },
    checks, risk: overTotal ? "high" : "medium", amountCents: t.total, business: "homestory", reversible: false,
    entityVersion: quoteFingerprint(q),
  };
}

export async function describeCampaign(campaignId: string): Promise<Described | null> {
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, campaignId));
  if (!c) return null;
  const { segmentContacts } = await import("@/lib/crm/service");
  const aud = await segmentContacts(c.business, c.segment, c.channel).catch(() => []);
  return {
    title: short(`Отправить рассылку «${c.name}» · ${aud.length} клиентам`, 90),
    summary: `Текст уйдёт ${aud.length} получателям по каналу ${c.channel}. Отправленное не вернуть.`,
    preview: { text: c.text, rows: [["Получателей", String(aud.length)], ["Канал", c.channel]] },
    checks: [{ label: "Есть получатели", ok: aud.length > 0 }, { label: "Текст заполнен", ok: c.text.trim().length > 0 }],
    risk: aud.length >= 50 ? "high" : "medium", amountCents: null, business: c.business, reversible: false,
    entityVersion: hash([c.status, c.text, c.segment, c.channel]),
  };
}

export const when = (d: Date | null) => (d ? dm(d, true) : "");
