/**
 * `ApprovalView` → `DecisionCardModel` (03-spec §4.3): готовые строки для карточки. Время форматирует сервер (Рига),
 * внешний текст и сумма приходят только из данных, не из текста модели.
 */
import type { DecisionCardModel, DecisionRisk } from "@/lib/contracts";
import type { ApprovalView } from "@/lib/approvals/views";
import { verbsFor, type VerbCtx } from "@/lib/approvals/verbs";
import type { Capabilities } from "./access";
import { kindLabel, safeTitle } from "@/lib/approvals/kind-text";
import { chipOf, chipLabel } from "./rank";
import { t as tl, intlLocale } from "@/i18n";
import { postNetworksText, type PostNetwork } from "@/lib/approvals/post-label";
import { humanizeIsoText } from "./human-time";

const TZ = "Europe/Riga";
const day = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(d);
export const hmRiga = (d: Date) => new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d);

/** «сегодня 12:00», «завтра 12:00», «25 ноября 12:00». */
export function dayLabel(d: Date, now: Date): string {
  const dd = day(d), today = day(now), tomorrow = day(new Date(now.getTime() + 86_400_000));
  const date = dd === today ? tl("decisions.cardModel.segodnya") : dd === tomorrow ? tl("decisions.cardModel.zavtra") : new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, day: "numeric", month: "long" }).format(d);
  return `${date} ${hmRiga(d)}`;
}

/** Round 4: «17:59 сегодня», «17:59 завтра», «17:59, 25 ноября» — a deadline always says its day («Отменить можно до 17:59 сегодня»). */
export function untilLabel(d: Date, now: Date): string {
  const dd = day(d), today = day(now), tomorrow = day(new Date(now.getTime() + 86_400_000));
  return dd === today ? `${hmRiga(d)} ${tl("decisions.cardModel.segodnya")}` : dd === tomorrow ? `${hmRiga(d)} ${tl("decisions.cardModel.zavtra")}` : `${hmRiga(d)}, ${new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, day: "numeric", month: "long" }).format(d)}`;
}

const short = (s: string, n: number) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export type CardCtx = {
  now: Date;
  caps: Capabilities;
  /** Время выхода поста, если уже известно (слот сетки): ISO. */
  slotAt?: Date | null;
  /** Правило из комментария, ждёт «Да/Нет» (`pendingRuleFor`). */
  ruleOffer?: { lessonId: string; text: string } | null;
  /** Round 7: where «Одобрить и запланировать» comes back to — the list the person pressed it in («/decisions» or «Сегодня» = «/»). */
  returnTo?: string;
};

/** Round 7: «вт 15 дек, 18:00» — the day of the week, the date and the time of a post's moment (Riga). */
export function slotWhen(d: Date): string {
  const date = new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }).format(d).replace(/\./gu, "").replace(/^([^\s,]+),\s*/u, "$1 ");
  return `${date}, ${hmRiga(d)}`;
}

/** `preview.revision` пишет `approvals/revise.ts`: проверяем форму, чужое в карточку не пускаем. */
function revisionOf(v: Pick<ApprovalView, "preview">): DecisionCardModel["revision"] {
  const r = v.preview.revision as { n?: unknown; was?: { title?: unknown; text?: unknown }; now?: { title?: unknown; text?: unknown }; comment?: unknown; changes?: unknown } | undefined;
  if (!r || typeof r.n !== "number" || typeof r.was?.title !== "string" || typeof r.now?.title !== "string") return undefined;
  const t = (x: unknown) => (typeof x === "string" && x.trim() ? short(x, 400) : undefined);
  return { n: r.n, was: { title: short(r.was.title, 120), text: t(r.was.text) }, now: { title: short(r.now.title, 120), text: t(r.now.text) }, comment: short(String(r.comment ?? ""), 300), changes: t(r.changes) };
}

const riskOf = (v: ApprovalView, irreversible: boolean): DecisionRisk => {
  if (v.risk === "high" || v.effect === "data") return "bad";
  if (irreversible && (v.effect === "client_message" || v.effect === "money")) return "bad";
  if (v.risk === "medium" || v.effect === "publish" || v.effect === "client_message" || v.effect === "money" || v.effect === "ads") return "warn";
  return "good";
};

/** Round 9 (tester: «! Посмотрите внимательно» said no why): the reason of a «warn» card in a few words. */
export function riskWhyOf(v: Pick<ApprovalView, "risk" | "effect">, manual: boolean): string | undefined {
  if (manual) return tl("decisions.decisionCard.riskWhy.manual");
  if (v.effect === "publish") return tl("decisions.decisionCard.riskWhy.publish");
  if (v.effect === "client_message") return tl("decisions.decisionCard.riskWhy.client");
  if (v.effect === "money") return tl("decisions.decisionCard.riskWhy.money");
  if (v.effect === "ads") return tl("decisions.decisionCard.riskWhy.ads");
  if (v.risk === "medium") return tl("decisions.decisionCard.riskWhy.medium");
  return undefined;
}

const RIGA_DAY = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" });

const ADS_MANAGER = "https://adsmanager.facebook.com/";
/** Ссылка на конкретную кампанию или объявление, которую кладёт П7 («Сделайте сами»). Только https: чужой текст не становится ссылкой. */
const manualHref = (v: Pick<ApprovalView, "preview">): string | null => {
  const h = v.preview.manualHref;
  return typeof h === "string" && /^https:\/\//.test(h) ? h : null;
};

export function verbCtx(v: ApprovalView, c: CardCtx): VerbCtx {
  const p = v.payload as { name?: string; count?: number; posts?: unknown[]; campaignName?: string; decision?: string };
  const href0 = typeof v.preview.manualHref === "string" ? v.preview.manualHref : "";
  const rows = (Array.isArray(v.preview.rows) ? v.preview.rows : []) as [string, string][];
  const people = Number(rows.find((r) => r[0] === "Получателей")?.[1]);
  const when = (v.payload as { when?: unknown }).when;
  const iso = typeof when === "string" && when !== "now" && when !== "slot" ? new Date(when) : null;
  const slotAt = iso && !Number.isNaN(iso.getTime()) ? iso : c.slotAt ?? null;
  const to = typeof (v.payload as { toName?: unknown }).toName === "string" ? String((v.payload as { toName: string }).toName) : undefined;
  return {
    // the post card was described with the real delivery plan (`describePost`): trust it first, then the connections
    instagram: typeof v.preview.manual === "boolean" ? !v.preview.manual : v.business ? c.caps.instagram[v.business] : c.caps.instagram.polar || c.caps.instagram.homestory,
    slotLabel: when === "now" ? tl("decisions.cardModel.seychas") : slotAt ? dayLabel(slotAt, c.now) : undefined,
    cancelUntil: when === "now" ? undefined : slotAt ? untilLabel(new Date(slotAt.getTime() - 60_000), c.now) : undefined,
    adsWrite: c.caps.adsWrite, messageChannel: c.caps.messageChannel, to,
    amount: v.amountCents != null ? `${(v.amountCents / 100).toLocaleString(intlLocale(), { minimumFractionDigits: v.amountCents % 100 ? 2 : 0 })} €` : undefined,
    recipients: Number.isFinite(people) ? people : undefined,
    name: p.name ?? p.campaignName ?? (typeof v.preview.name === "string" ? v.preview.name : undefined),
    count: typeof p.count === "number" ? p.count : Array.isArray(p.posts) ? p.posts.length : undefined,
    decision: typeof p.decision === "string" ? p.decision : undefined,
    cabinet: /ads\.google\.com/.test(href0) ? "google" : "meta",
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
  // round 3: a post is approved in ONE place — its «Когда выпустить?» window, with the post's own channels (IG + FB), the same as on the
  // post page; «Одобрить и выложить в Instagram завтра 18:00» (Instagram only, a time nobody chose) is gone from «Сегодня»
  const nets = Array.isArray(v.preview.networks) ? (v.preview.networks as PostNetwork[]).filter((n) => n === "instagram" || n === "facebook") : [];
  // round 7: the window comes back to the list it was opened from (/decisions → /decisions, «Сегодня» → «/»)
  const back = c.returnTo && c.returnTo.startsWith("/") && !c.returnTo.startsWith("//") ? c.returnTo : "/";
  const postWindow = v.kind === "post.publish" && !manual && v.preview.origin !== "video" && v.entity?.type === "post" ? `${v.entity.href}${v.entity.href.includes("?") ? "&" : "?"}approve=1&returnTo=${encodeURIComponent(back)}` : null;
  // round 7: before a time is chosen the card says WHEN the post would go («Выйдет в ближайшее свободное время: вт 15 дек, 18:00 (можно
  // изменить)»); «Отменить можно до …» is said only after the approval (the exec state), never before a time exists
  const when = (v.payload as { when?: unknown }).when;
  const own = typeof when === "string" && when !== "now" && when !== "slot" && !Number.isNaN(new Date(when).getTime()) ? new Date(when) : null;
  const where = nets.length ? postNetworksText(nets) : "Instagram";
  const postEffect = own ? tl("decisions.postCard.effectAt", { when: slotWhen(own), where })
    : c.slotAt ? tl("decisions.postCard.effectSlot", { when: slotWhen(c.slotAt), where }) : tl("decisions.postCard.effect", { where });
  return {
    id: v.id, kind: v.kind, type: verbs.type, business: v.business ?? "all",
    topic: v.kind === "post.publish" ? tl("decisions.rank.chip.post") : chip === "other" ? (/^[a-z]+\.[a-z_]+$/i.test(v.kindLabel) ? kindLabel(v.kind) : v.kindLabel) : chipLabel(chip),
    source: v.source.kind === "human" ? { kind: "human", name: v.source.name ?? undefined } : { kind: v.source.kind },
    title: short(humanizeIsoText(safeTitle(v.kind, v.title), c.now), 90),
    preview: {
      ...(imageKey ? { imageUrls: [`/api/files/${imageKey}`] } : {}),
      ...(v.kind === "message.send" && text ? { text: short(text, 280) } : {}),
      ...(v.kind === "post.publish" && text ? { text: short(text, 220) } : {}),
      ...(rows.length && v.kind === "post.publish" ? { caption: rows.slice(0, 2).map((r) => `${r[0]}: ${r[1]}`).join(" · ") } : {}),
      ...(v.kind !== "post.publish" && v.kind !== "message.send" && text ? { text: short(text, 220) } : {}),
    },
    ...(client && !hideClient ? { external: { label: tl("decisions.cardModel.izSoobscheniyaKlienta"), text: client } } : {}),
    ...(hideClient ? { externalHidden: true } : {}),
    effect: postWindow ? postEffect : verbs.effect, undo: postWindow ? "" : verbs.undo, effectMore: verbs.more,
    ...(firstSentence ? { why: short(firstSentence, 140), ...(why.length > firstSentence.length ? { whyMore: short(why, 240) } : {}) } : {}),
    ...(v.amountCents != null ? { amountCents: v.amountCents } : {}),
    risk: manual ? "warn" : riskOf(v, !!verbs.irreversible),
    ...((manual || riskOf(v, !!verbs.irreversible) === "warn") && riskWhyOf(v, manual) ? { riskWhy: riskWhyOf(v, manual) } : {}),
    // round 9: «Нет» on a post says what it does; a post that stands in the calendar (its time or the nearest free one) links there
    ...(v.kind === "post.publish" && !manual ? { noLabel: tl("decisions.decisionCard.netPost") } : {}),
    ...(v.kind === "post.publish" && v.entity?.type === "post" && (own ?? c.slotAt) ? { calendarHref: `/content/plan?cview=week&date=${RIGA_DAY.format(own ?? c.slotAt!)}` } : {}),
    ...(left ? { deadlineLabel: left <= c.now ? tl("decisions.format.srokVyshel") : tl("decisions.cardModel.otvetDo", { left: dayLabel(left, c.now) }) } : {}),
    yesLabel: postWindow ? tl("decisions.postCard.yes") : verbs.yes,
    ...(postWindow ? { yesHref: postWindow } : {}),
    ...(manual ? { manualPrimary: { label: verbs.manualPrimary ?? tl("decisions.cardModel.otkryt"), href: /^ads\./.test(v.kind) ? manualHref(v) ?? ADS_MANAGER : href } } : {}),
    ...(v.entity ? { openHref: v.entity.href, openLabel: tl("decisions.cardModel.otkrytVRazdele") } : {}),
    ...(v.exec ? { exec: { state: v.exec.state, text: v.exec.text } } : {}),
    ...(revisionOf(v) ? { revision: revisionOf(v) } : {}),
    ...(c.ruleOffer ? { ruleOffer: c.ruleOffer } : {}),
    // Пост из фото: студия открывается с теми же фото (П8, `?proposal=`)
    ...(v.kind === "post.publish" && v.preview.origin === "photo" && v.proposalId && !manual ? { altLabel: tl("decisions.cardModel.drugoyFormat"), altHref: `/content/studio?proposal=${v.proposalId}` } : {}),
    // Ролик из видео в боте: «Другой монтаж» открывает видеоредактор с этим планом (`/content/video/<проект>`), исходник редактор берёт из материалов
    ...(v.kind === "post.publish" && v.preview.origin === "video" && typeof v.preview.videoHref === "string" && /^\/content\/video\/[0-9a-f-]{36}\?source=[0-9a-f-]{36}$/i.test(v.preview.videoHref)
      ? { altLabel: tl("media.video.altLabel"), altHref: v.preview.videoHref } : {}),
  };
}
