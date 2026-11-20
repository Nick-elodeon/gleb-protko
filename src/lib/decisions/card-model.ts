/**
 * `ApprovalView` → `DecisionCardModel` (03-spec §4.3): готовые строки для карточки. Время форматирует сервер (Рига),
 * внешний текст и сумма приходят только из данных, не из текста модели.
 */
import type { DecisionCardModel, DecisionRisk } from "@/lib/contracts";
import type { ApprovalView } from "@/lib/approvals/views";
import { verbsFor, type VerbCtx } from "@/lib/approvals/verbs";
import type { Capabilities } from "./access";
import { kindLabel, safeTitle } from "@/lib/approvals/kind-text";
import { chipOf, CHIP_LABEL } from "./rank";

const TZ = "Europe/Riga";
const day = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(d);
export const hmRiga = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d);

/** «сегодня 12:00», «завтра 12:00», «25 ноября 12:00». */
export function dayLabel(d: Date, now: Date): string {
  const dd = day(d), today = day(now), tomorrow = day(new Date(now.getTime() + 86_400_000));
  const date = dd === today ? "сегодня" : dd === tomorrow ? "завтра" : new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "numeric", month: "long" }).format(d);
  return `${date} ${hmRiga(d)}`;
}

const short = (s: string, n: number) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export type CardCtx = {
  now: Date;
  caps: Capabilities;
  /** Время выхода поста, если уже известно (слот сетки): ISO. */
  slotAt?: Date | null;
};

const riskOf = (v: ApprovalView, irreversible: boolean): DecisionRisk => {
  if (v.risk === "high" || v.effect === "data") return "bad";
  if (irreversible && (v.effect === "client_message" || v.effect === "money")) return "bad";
  if (v.risk === "medium" || v.effect === "publish" || v.effect === "client_message" || v.effect === "money" || v.effect === "ads") return "warn";
  return "good";
};

const ADS_MANAGER = "https://adsmanager.facebook.com/";

export function verbCtx(v: ApprovalView, c: CardCtx): VerbCtx {
  const p = v.payload as { name?: string; count?: number; posts?: unknown[]; campaignName?: string };
  const rows = (Array.isArray(v.preview.rows) ? v.preview.rows : []) as [string, string][];
  const people = Number(rows.find((r) => r[0] === "Получателей")?.[1]);
  const when = (v.payload as { when?: unknown }).when;
  const iso = typeof when === "string" && when !== "now" && when !== "slot" ? new Date(when) : null;
  const slotAt = iso && !Number.isNaN(iso.getTime()) ? iso : c.slotAt ?? null;
  const to = typeof (v.payload as { toName?: unknown }).toName === "string" ? String((v.payload as { toName: string }).toName) : undefined;
  return {
    // the post card was described with the real delivery plan (`describePost`): trust it first, then the connections
    instagram: typeof v.preview.manual === "boolean" ? !v.preview.manual : v.business ? c.caps.instagram[v.business] : c.caps.instagram.polar || c.caps.instagram.homestory,
    slotLabel: when === "now" ? "сейчас" : slotAt ? dayLabel(slotAt, c.now) : undefined,
    cancelUntil: when === "now" ? undefined : slotAt ? hmRiga(new Date(slotAt.getTime() - 60_000)) : undefined,
    adsWrite: c.caps.adsWrite, messageChannel: c.caps.messageChannel, to,
    amount: v.amountCents != null ? `${(v.amountCents / 100).toLocaleString("ru-RU", { minimumFractionDigits: v.amountCents % 100 ? 2 : 0 })} €` : undefined,
    recipients: Number.isFinite(people) ? people : undefined,
    name: p.name ?? p.campaignName ?? (typeof v.preview.name === "string" ? v.preview.name : undefined),
    count: typeof p.count === "number" ? p.count : Array.isArray(p.posts) ? p.posts.length : undefined,
  };
}

export function toCardModel(v: ApprovalView, c: CardCtx): DecisionCardModel {
  const verbs = verbsFor(v.kind, verbCtx(v, c));
  const chip = chipOf(v);
  const text = typeof v.preview.text === "string" ? v.preview.text : "";
  const imageKey = typeof v.preview.imageKey === "string" ? v.preview.imageKey : null;
  const rows = (Array.isArray(v.preview.rows) ? v.preview.rows : []) as [string, string][];
  const client = typeof v.preview.clientText === "string" ? v.preview.clientText : "";
  const hideClient = v.kind === "message.send" && v.business === "polar";
  const left = v.expiresAt ? new Date(v.expiresAt) : null;
  const why = v.why.trim();
  const firstSentence = why.split(/(?<=[.!?])\s/)[0] ?? "";
  const manual = verbs.type === "manual";
  const href = v.kind === "post.publish" && v.entity ? v.entity.href : v.entity?.href ?? "/decisions";
  return {
    id: v.id, kind: v.kind, type: verbs.type, business: v.business ?? "all",
    topic: chip === "other" ? (/^[a-z]+\.[a-z_]+$/i.test(v.kindLabel) ? kindLabel(v.kind) : v.kindLabel) : CHIP_LABEL[chip],
    source: v.source.kind === "human" ? { kind: "human", name: v.source.name ?? undefined } : { kind: v.source.kind },
    title: short(safeTitle(v.kind, v.title), 90),
    preview: {
      ...(imageKey ? { imageUrls: [`/api/files/${imageKey}`] } : {}),
      ...(v.kind === "message.send" && text ? { text: short(text, 280) } : {}),
      ...(v.kind === "post.publish" && text ? { text: short(text, 220) } : {}),
      ...(rows.length && v.kind === "post.publish" ? { caption: rows.slice(0, 2).map((r) => `${r[0]}: ${r[1]}`).join(" · ") } : {}),
      ...(v.kind !== "post.publish" && v.kind !== "message.send" && text ? { text: short(text, 220) } : {}),
    },
    ...(client && !hideClient ? { external: { label: "Из сообщения клиента:", text: client } } : {}),
    ...(hideClient ? { externalHidden: true } : {}),
    effect: verbs.effect, undo: verbs.undo, effectMore: verbs.more,
    ...(firstSentence ? { why: short(firstSentence, 140), ...(why.length > firstSentence.length ? { whyMore: short(why, 240) } : {}) } : {}),
    ...(v.amountCents != null ? { amountCents: v.amountCents } : {}),
    risk: manual ? "warn" : riskOf(v, !!verbs.irreversible),
    ...(left ? { deadlineLabel: left <= c.now ? "срок вышел" : `ответ до ${dayLabel(left, c.now)}` } : {}),
    yesLabel: verbs.yes,
    ...(manual ? { manualPrimary: { label: verbs.manualPrimary ?? "Открыть", href: /^ads\./.test(v.kind) ? ADS_MANAGER : href } } : {}),
    ...(v.entity ? { openHref: v.entity.href, openLabel: "Открыть в разделе" } : {}),
    ...(v.exec ? { exec: { state: v.exec.state, text: v.exec.text } } : {}),
  };
}
