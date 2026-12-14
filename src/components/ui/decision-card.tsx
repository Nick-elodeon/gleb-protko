"use client";
import { useState } from "react";
import clsx from "clsx";
import { BizDot, Icon } from "../ui";
import { InfoTip } from "./info-tip";
import { StatusBadge, type BadgeTone } from "./status-badge";

/*
 * Карточка решения (SPEC §4.3). Типы модели живут в `src/lib/contracts.ts` (владелец П3); здесь только реэкспорт.
 */
import { CARD_MAX_VERSION, type DecisionActionId, type DecisionCardModel, type DecisionPayload, type DecisionRisk, type ExecState } from "@/lib/contracts";
import { t as tl, intlLocale } from "@/i18n";
export type { ExecState, DecisionRisk, DecisionType, DecisionActionId, DecisionPayload, DecisionCardModel } from "@/lib/contracts";
export { EXEC_STATES } from "@/lib/contracts";

/** Причины отказа: в базу уходит русский текст (по нему учится ИИ и ведётся журнал), на кнопке — подпись на языке пользователя (`rejectLabel`). */
export const REJECT_REASONS = ["Не сейчас", "Неверные цифры", "Не наш тон", "Слишком рискованно", "Уже сделано", "Другое"] as const;
const REJECT_LABELS = [
  () => tl("decisions.reject.notNow"), () => tl("decisions.reject.wrongNumbers"), () => tl("decisions.reject.wrongTone"),
  () => tl("decisions.reject.tooRisky"), () => tl("decisions.reject.alreadyDone"), () => tl("decisions.reject.other"),
];
export const rejectLabel = (reason: string): string => { const i = (REJECT_REASONS as readonly string[]).indexOf(reason); return i >= 0 ? REJECT_LABELS[i]() : reason; };

export const RISK_VIEW: Record<DecisionRisk, { tone: BadgeTone; word: string; bar: string }> = {
  good: { tone: "good", get word() { return tl("decisions.decisionCard.bezopasno"); }, bar: "bg-ok" },
  warn: { tone: "warn", get word() { return tl("decisions.decisionCard.vnimanie"); }, bar: "bg-warn" },
  bad: { tone: "bad", get word() { return tl("decisions.decisionCard.nelzyaVernut"); }, bar: "bg-bad" },
};

export const EXEC_VIEW: Record<ExecState, { tone: BadgeTone; text: string }> = {
  undo_window: { tone: "progress", get text() { return tl("decisions.decisionCard.skoroVypolnitsya"); } },
  scheduled: { tone: "progress", get text() { return tl("decisions.decisionCard.zaplanirovano"); } },
  needs_manual: { tone: "warn", get text() { return tl("decisions.decisionCard.zapisanoNuzhenVashShag"); } },
  done: { tone: "good", get text() { return tl("common.common.sdelano"); } },
  done_irreversible: { tone: "good", get text() { return tl("decisions.decisionCard.sdelanoVernutNelzya"); } },
  failed: { tone: "bad", get text() { return tl("decisions.decisionCard.neUdalosNichegoNe"); } },
  cancelled: { tone: "muted", get text() { return tl("decisions.decisionCard.otmenenoNichegoNeSdelano"); } },
  rejected: { tone: "muted", get text() { return tl("decisions.decisionCard.netNeSeychas"); } },
  expired: { tone: "muted", get text() { return tl("decisions.decisionCard.istekloNichegoNeSdelano"); } },
  stale: { tone: "warn", get text() { return tl("decisions.decisionCard.ustareloIiPodgotovitZanovo"); } },
};

export type ActionView = { id: DecisionActionId; label: string; kind: "primary" | "ghost" | "quiet" | "link"; href?: string };

/** Deleting data (`data.*`, «Удалить старые данные»): cannot be undone, so «Да» is secondary and asks «Вернуть нельзя. Подтвердить?» first. */
export const irreversibleHousekeeping = (m: Pick<DecisionCardModel, "kind" | "risk">): boolean => m.kind.startsWith("data.");

/** Кнопки по состоянию (§4.3). До «Да» — по типу карточки. Метки ≤24 знаков. */
export function cardActions(m: DecisionCardModel): ActionView[] {
  const A = (id: DecisionActionId, label: string, kind: ActionView["kind"], href?: string): ActionView => ({ id, label, kind, href });
  const primary = m.manualPrimary ? [A("open", m.manualPrimary.label, "primary", m.manualPrimary.href)] : [];
  const s = m.exec?.state;
  if (!s) {
    if (m.type === "manual") return [...primary, A("done", tl("common.common.sdelano"), "ghost"), A("handoff", tl("common.common.peredatIspolnitelyu"), "ghost"), A("not_needed", tl("common.common.neNuzhno"), "quiet")];
    // «Другой формат» — ссылка в студию с теми же фото (`altHref`); без адреса остаётся кнопкой с действием `other_format`
    // round 7: an irreversible housekeeping step (deleting old data) is a light button with a confirmation, never the dark main one
    return [A("yes", tl("decisions.decisionCard.da"), irreversibleHousekeeping(m) ? "ghost" : "primary", m.yesHref), ...(m.altLabel ? [A("other_format", m.altLabel, "ghost", m.altHref)] : []), A("no", tl("decisions.decisionCard.net"), "ghost"), A("comment", tl("decisions.decisionCard.kommentariy"), "ghost")];
  }
  switch (s) {
    case "undo_window": case "scheduled": return [A("undo", tl("common.common.otmenit"), "ghost")];
    case "needs_manual": return [...primary, A("done", tl("common.common.sdelano"), "ghost"), A("handoff", tl("common.common.peredatIspolnitelyu"), "ghost")];
    case "done": return m.canRollback ? [A("rollback", tl("decisions.decisionCard.otkatit"), "ghost")] : [];
    case "done_irreversible": return m.openHref ? [A("open", m.openLabel ?? tl("common.common.otkryt"), "ghost", m.openHref)] : [];
    case "failed": return [A("retry", tl("common.common.povtorit"), "primary"), A("do_myself", tl("decisions.decisionCard.sdelayuSam"), "ghost")];
    case "rejected": case "expired": return [A("requeue", tl("decisions.decisionCard.vernutVLentu"), "ghost")];
    default: return [];
  }
}

/** Внешний текст в цитате: без ссылок, ≤200 знаков. */
export function sanitizeExternal(text: string, max = 200): string {
  const t = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "").replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
}

export function sourceLabel(s: DecisionCardModel["source"]): string {
  return s.kind === "ai" ? tl("decisions.decisionCard.iiPredlozhil") : s.kind === "rule" ? tl("decisions.decisionCard.praviloPredlozhilo") : tl("decisions.decisionCard.predlozhil", { name: s.name ?? tl("decisions.decisionCard.sotrudnik") });
}

/** «Было / Стало» версии 2 (03-spec §4.3): ваш комментарий, прежний текст и новый. Чистая разметка, без запросов. */
export function RevisionBlock({ r }: { r: NonNullable<DecisionCardModel["revision"]> }) {
  const was = r.was.text ?? r.was.title, now = r.now.text ?? r.now.title;
  return (
    <section aria-label={tl("decisions.decisionCard.versiya", { n: r.n })} data-revision={r.n} className="space-y-2">
      <h4 className="text-body font-semibold text-ink">{tl("decisions.decisionCard.versiyaIzPeredelanoPo", { n: r.n, cardmaxversion: CARD_MAX_VERSION })}</h4>
      {r.comment && <p className="text-small text-muted">{tl("decisions.decisionCard.vyNapisali", { comment: r.comment })}{r.changes ? ` · ${r.changes}` : ""}</p>}
      <dl className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-lg bg-surface-sunken p-3"><dt className="text-small font-medium text-muted">{tl("decisions.decisionCard.bylo")}</dt><dd className="mt-1 whitespace-pre-line text-body text-ink-2">{was}</dd></div>
        <div className="rounded-lg bg-surface-sunken p-3"><dt className="text-small font-medium text-muted">{tl("decisions.decisionCard.stalo")}</dt><dd className="mt-1 whitespace-pre-line text-body text-ink">{now}</dd></div>
      </dl>
    </section>
  );
}

/** «Запомнить как правило: „…“? Да/Нет» (03-spec §7.2 п.3): правило о деньгах, клиентах или рекламе включается только вашим «Да». */
export function RuleOffer({ text, busy, onAnswer }: { text: string; busy?: boolean; onAnswer: (yes: boolean) => void }) {
  return (
    <section aria-label={tl("decisions.decisionCard.zapomnitKakPravilo")} data-rule-offer className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-surface-sunken p-3">
      <p className="min-w-0 flex-1 basis-60 break-words text-body text-ink">{tl("decisions.decisionCard.zapomnitKakPravilo2", { text })}</p>
      <span className="inline-flex gap-2">
        <button type="button" className="btn-primary min-h-11 min-w-20" disabled={busy} onClick={() => onAnswer(true)}>{tl("decisions.decisionCard.da")}</button>
        <button type="button" className="btn-ghost min-h-11 min-w-20" disabled={busy} onClick={() => onAnswer(false)}>{tl("decisions.decisionCard.net")}</button>
      </span>
    </section>
  );
}

const MENU: { id: DecisionActionId; label: string }[] = [
  { id: "snooze", get label() { return tl("decisions.decisionCard.otlozhitDoZavtra"); } }, { id: "mute_kind", get label() { return tl("decisions.decisionCard.nePredlagatTakoe"); } }, { id: "auto_level", get label() { return tl("decisions.decisionCard.reshatTakoeBezMenya"); } },
];

type Props = {
  model: DecisionCardModel;
  onAction?: (id: DecisionActionId, payload?: DecisionPayload) => void;
  /** Ответ на «Запомнить как правило?»: `true` включает правило, `false` убирает. Без обработчика вопрос не показываем. */
  onRule?: (lessonId: string, yes: boolean) => unknown;
  busy?: boolean;
};

type Mode = "idle" | "confirm" | "no" | "comment" | "menu";

/** «Формат: carousel · Язык: LV» → «Формат: карусель · Язык: латышский»: сырые значения из базы Глебу ничего не говорят. */
const FORMAT_WORD: Record<string, string> = { carousel: "карусель", single: "одна картинка", image: "картинка", photo: "фото", story: "сторис", stories: "сторис", reel: "видео", reels: "видео", video: "видео", text: "текст", post: "пост" };
const LANG_WORD: Record<string, string> = { lv: "латышский", ru: "русский", en: "английский" };
export function humanCaption(s: string): string {
  return s
    .replace(/(Формат:\s*)([A-Za-z_]+)/g, (_, k: string, v: string) => `${k}${FORMAT_WORD[v.toLowerCase()] ?? v}`)
    .replace(/(Язык:\s*)([A-Za-z]{2})\b/g, (_, k: string, v: string) => `${k}${LANG_WORD[v.toLowerCase()] ?? v}`);
}

export function DecisionCard({ model: m, onAction, onRule, busy }: Props) {
  const [mode, setMode] = useState<Mode>("idle");
  const [ruleAnswered, setRuleAnswered] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [text, setText] = useState("");
  const risk = RISK_VIEW[m.risk];
  const exec = m.exec ? { ...EXEC_VIEW[m.exec.state], text: m.exec.text ?? EXEC_VIEW[m.exec.state].text } : null;
  const emit = (id: DecisionActionId, p?: DecisionPayload) => { setMode("idle"); onAction?.(id, p); };
  const press = (a: ActionView) => {
    if (a.id === "yes" && (m.risk === "bad" || irreversibleHousekeeping(m))) return setMode("confirm");
    if (a.id === "no") return setMode("no");
    if (a.id === "comment") return setMode("comment");
    emit(a.id);
  };
  const actions = cardActions(m);
  const ext = m.external ? sanitizeExternal(m.external.text) : "";
  const showRule = !!m.ruleOffer && !!onRule && !m.exec && !ruleAnswered;

  return (
    <article aria-labelledby={`dc-${m.id}`} data-kind={m.kind} data-risk={m.risk} data-exec={m.exec?.state ?? "pending"} className="card relative overflow-hidden pl-5">
      <span aria-hidden className={clsx("absolute inset-y-0 left-0 w-1", risk.bar)} />
      <div className="space-y-3 py-4 pr-4">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-muted">
          {m.business !== "all" && <BizDot biz={m.business} />}
          <span className="min-w-0 break-words font-medium text-ink">{m.topic}</span>
          {/* round 3: «Правило предложило» on a post said nothing to the owner — a post card names no source unless a person or the AI made it */}
          {!(m.kind === "post.publish" && m.source.kind === "rule") && <span className="inline-flex items-center gap-1">{m.source.kind === "ai" && <Icon name="spark" className="h-3.5 w-3.5 text-ai" />}{sourceLabel(m.source)}</span>}
          {m.deadlineLabel && !exec && <span>{m.deadlineLabel}</span>}
          {/* round 9: «Посмотрите внимательно: пост увидят подписчики» — the badge says why */}
          <StatusBadge className="ml-auto" tone={risk.tone} label={m.risk === "warn" && m.riskWhy ? `${risk.word}: ${m.riskWhy}` : risk.word} />
          {!exec && (
            <span className="relative">
              <button type="button" aria-label={tl("common.common.esche")} aria-haspopup="menu" aria-expanded={mode === "menu"} onClick={() => setMode(mode === "menu" ? "idle" : "menu")} className="btn-quiet -my-1 px-2"><Icon name="more" className="h-4 w-4" /></button>
              {mode === "menu" && (
                <ul role="menu" className="absolute right-0 top-full z-menu mt-1 w-64 rounded-xl border border-line bg-white p-1 shadow-pop">
                  {MENU.map((it) => <li key={it.id} role="none"><button role="menuitem" type="button" className="btn-quiet w-full justify-start text-ink" onClick={() => emit(it.id)}>{it.label}</button></li>)}
                </ul>
              )}
            </span>
          )}
        </header>

        <h3 id={`dc-${m.id}`} className="min-w-0 break-words text-h text-ink">{m.title}</h3>

        {m.revision && !exec && <RevisionBlock r={m.revision} />}

        {(m.preview || ext || m.externalHidden) && (
          <div className="space-y-2">
            {m.preview?.imageUrls?.length ? (
              <div className="flex gap-2">{m.preview.imageUrls.slice(0, 3).map((u, i) => /* eslint-disable-next-line @next/next/no-img-element */ <img key={i} src={u} alt="" className="h-20 w-20 rounded-lg object-cover" />)}</div>
            ) : null}
            {m.preview?.text && <p className="rounded-lg bg-surface-sunken p-3 text-body text-ink">{m.preview.text}</p>}
            {m.preview?.caption && <p className="text-small text-muted">{humanCaption(m.preview.caption)}</p>}
            {ext && <blockquote className="rounded-lg border-l-2 border-field-line bg-surface-sunken p-3 text-body text-ink-2"><span className="block text-small font-medium text-muted">{m.external!.label}</span>{ext}</blockquote>}
            {!ext && m.externalHidden && <p className="text-small text-muted">{tl("decisions.decisionCard.voprosKlientaZhdetV")}</p>}
          </div>
        )}
        {m.amountCents !== undefined && <p className="num text-h text-ink">{new Intl.NumberFormat(intlLocale(), { style: "currency", currency: "EUR", maximumFractionDigits: m.amountCents % 100 ? 2 : 0 }).format(m.amountCents / 100)}</p>}

        {exec ? (
          <div role="status" className="rounded-lg bg-surface-sunken p-3">
            <StatusBadge tone={exec.tone} label={exec.text} />
          </div>
        ) : (
          <>
            {/* round 9: the «?» carries its words («Как это работает», «Откуда это»), not a bare circle */}
            <p className="text-body text-ink"><span className="font-semibold">{tl("decisions.decisionCard.chtoBudet")}</span>{m.effect} {m.undo}{m.effectMore && <InfoTip text={m.effectMore} label={tl("decisions.decisionCard.moreEffect")} showLabel />}</p>
            {m.why && <p className="text-body text-ink-2"><span className="font-semibold">{tl("decisions.decisionCard.pochemu")}</span>{m.why}{m.whyMore && <InfoTip text={m.whyMore} label={tl("decisions.decisionCard.moreWhy")} showLabel />}</p>}
          </>
        )}

        {showRule && <RuleOffer text={m.ruleOffer!.text} busy={busy} onAnswer={(yes) => { setRuleAnswered(true); void onRule!(m.ruleOffer!.lessonId, yes); }} />}

        {mode === "confirm" && (
          <div role="alertdialog" aria-label={tl("decisions.decisionCard.podtverzhdenie")} className="space-y-2 rounded-lg border border-bad/30 bg-bad/5 p-3">
            <p className="text-body font-semibold text-bad-text">{tl("decisions.decisionCard.vernutNelzyaPodtverdit")}</p>
            <p className="text-body text-ink-2">{m.effect}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn min-w-28 bg-bad-text text-white hover:bg-bad-text/90" onClick={() => emit("yes")}>{tl("decisions.decisionCard.podtverdit")}</button>
              <button type="button" className="btn-ghost min-w-28" onClick={() => setMode("idle")}>{tl("common.common.neSeychas")}</button>
            </div>
          </div>
        )}
        {mode === "no" && (
          <div className="space-y-2">
            <p className="text-small font-medium text-muted">{tl("decisions.decisionCard.pochemuNetMozhnoNe")}</p>
            <div role="group" aria-label={tl("common.common.prichina")} className="flex flex-wrap gap-2">
              {REJECT_REASONS.map((r) => <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={clsx("chip-btn min-h-8 rounded-full border px-3 py-1 text-small font-medium", reason === r ? "border-ink bg-ink text-white" : "border-field-line bg-white text-ink")}>{rejectLabel(r)}</button>)}
            </div>
            <label className="label" htmlFor={`dc-no-${m.id}`}>{tl("decisions.decisionCard.kommentariy")}</label>
            <textarea id={`dc-no-${m.id}`} className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-w-28" onClick={() => { emit("no", { reason: reason ?? undefined, text: text || undefined }); setReason(null); setText(""); }}>{tl("decisions.common.otklonit")}</button>
              <button type="button" className="btn-quiet" onClick={() => setMode("idle")}>{tl("common.common.nazad")}</button>
            </div>
          </div>
        )}
        {mode === "comment" && (
          <div className="space-y-2">
            <label className="label" htmlFor={`dc-c-${m.id}`}>{tl("decisions.decisionCard.chtoPomenyat")}</label>
            <textarea id={`dc-c-${m.id}`} className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-w-28" disabled={!text.trim()} onClick={() => { emit("comment", { text }); setText(""); }}>{tl("decisions.decisionCard.otpravit")}</button>
              <button type="button" className="btn-quiet" onClick={() => setMode("idle")}>{tl("common.common.nazad")}</button>
            </div>
          </div>
        )}

        {(mode === "idle" || mode === "menu") && (actions.length > 0 || !exec) && (
          <div className="flex flex-wrap items-center gap-2">
            {actions.map((a) => {
              const cls = a.kind === "primary" ? "btn-primary" : a.kind === "ghost" ? "btn-ghost" : "btn-quiet";
              const label = a.id === "yes" ? (m.yesLabel ?? a.label) : a.id === "no" ? (m.noLabel ?? a.label) : a.label;
              // round 9: «Нет» says what it does (the hint; the reasons that follow are optional)
              const tip = a.id === "no" ? tl("decisions.decisionCard.netTip") : undefined;
              return a.href
                ? <a key={a.label} href={a.href} className={clsx(cls, "min-w-24")}>{label}</a>
                : <button key={a.id} type="button" className={clsx(cls, "min-w-24")} title={tip} onClick={() => press(a)} data-action={a.id}>{label}</button>;
            })}
            {m.calendarHref && !exec && <a href={m.calendarHref} className="btn-quiet" data-testid="decision-open-calendar">{tl("decisions.decisionCard.openCalendar")}</a>}
            {!exec && <button type="button" className="btn-quiet" onClick={() => emit("details")}>{tl("decisions.decisionCard.podrobnee")}</button>}
          </div>
        )}
      </div>
    </article>
  );
}
