"use client";
import { useState } from "react";
import clsx from "clsx";
import { BizDot, Icon, type Biz } from "../ui";
import { InfoTip } from "./info-tip";
import { StatusBadge, type BadgeTone } from "./status-badge";

/*
 * Карточка решения (SPEC §4.3). Типы объявлены здесь, пока нет `src/lib/contracts.ts`.
 * TODO(П3): перенести `ExecState`/`DecisionCardModel` в contracts и реэкспортировать отсюда.
 */
export type ExecState =
  | "undo_window" | "scheduled" | "needs_manual" | "done" | "done_irreversible"
  | "failed" | "cancelled" | "rejected" | "expired" | "stale";
export const EXEC_STATES: ExecState[] = ["undo_window", "scheduled", "needs_manual", "done", "done_irreversible", "failed", "cancelled", "rejected", "expired", "stale"];

export type DecisionRisk = "good" | "warn" | "bad";
export type DecisionType = "yesno" | "manual";
export type DecisionActionId =
  | "yes" | "other_format" | "no" | "comment" | "details"
  | "done" | "handoff" | "not_needed"
  | "undo" | "rollback" | "retry" | "do_myself" | "requeue"
  | "open" | "snooze" | "mute_kind" | "auto_level";
export type DecisionPayload = { reason?: string; text?: string };

export type DecisionCardModel = {
  id: string;
  kind: string;
  type: DecisionType;
  business: Biz | "all";
  /** Тема: «Контент», «Реклама». */
  topic: string;
  source: { kind: "ai" | "rule" | "human"; name?: string };
  /** ≤90 знаков: глагол реального эффекта + объект + число/время. */
  title: string;
  preview?: { imageUrls?: string[]; text?: string; caption?: string };
  /** Внешний текст (сообщение клиента, название кампании): только цитатой, ≤200 знаков, без ссылок. */
  external?: { label: string; text: string };
  /** Polar: текст клиента не показываем. */
  externalHidden?: boolean;
  effect: string;
  undo: string;
  why?: string;
  whyMore?: string;
  /** Текст «?» рядом с «Что будет». */
  effectMore?: string;
  amountCents?: number;
  risk: DecisionRisk;
  /** Готовая строка срока: «ответ до завтра 18:00». */
  deadlineLabel?: string;
  /** Честный глагол на «Да» (describe.ts): «Опубликовать в Instagram завтра 12:00». */
  yesLabel?: string;
  /** Тип manual: главное действие-ссылка. */
  manualPrimary?: { label: string; href: string };
  /** Кнопка «Другой формат» (только для yesno, если есть вариант). */
  altLabel?: string;
  canRollback?: boolean;
  openHref?: string;
  openLabel?: string;
  exec?: { state: ExecState; /** Точный текст с временем; иначе берём типовой. */ text?: string };
};

export const REJECT_REASONS = ["Не сейчас", "Неверные цифры", "Не наш тон", "Слишком рискованно", "Уже сделано", "Другое"] as const;

export const RISK_VIEW: Record<DecisionRisk, { tone: BadgeTone; word: string; bar: string }> = {
  good: { tone: "good", word: "Безопасно", bar: "bg-ok" },
  warn: { tone: "warn", word: "Внимание", bar: "bg-warn" },
  bad: { tone: "bad", word: "Нельзя вернуть", bar: "bg-bad" },
};

export const EXEC_VIEW: Record<ExecState, { tone: BadgeTone; text: string }> = {
  undo_window: { tone: "progress", text: "Скоро выполнится" },
  scheduled: { tone: "progress", text: "Запланировано" },
  needs_manual: { tone: "warn", text: "Записано. Нужен ваш шаг" },
  done: { tone: "good", text: "Сделано" },
  done_irreversible: { tone: "good", text: "Сделано · вернуть нельзя" },
  failed: { tone: "bad", text: "Не удалось. Ничего не выполнено" },
  cancelled: { tone: "muted", text: "Отменено. Ничего не сделано" },
  rejected: { tone: "muted", text: "Нет · не сейчас" },
  expired: { tone: "muted", text: "Истекло — ничего не сделано" },
  stale: { tone: "warn", text: "Устарело: ИИ подготовит заново" },
};

export type ActionView = { id: DecisionActionId; label: string; kind: "primary" | "ghost" | "quiet" | "link"; href?: string };

/** Кнопки по состоянию (§4.3). До «Да» — по типу карточки. Метки ≤24 знаков. */
export function cardActions(m: DecisionCardModel): ActionView[] {
  const A = (id: DecisionActionId, label: string, kind: ActionView["kind"], href?: string): ActionView => ({ id, label, kind, href });
  const primary = m.manualPrimary ? [A("open", m.manualPrimary.label, "primary", m.manualPrimary.href)] : [];
  const s = m.exec?.state;
  if (!s) {
    if (m.type === "manual") return [...primary, A("done", "Сделано", "ghost"), A("handoff", "Передать исполнителю", "ghost"), A("not_needed", "Не нужно", "quiet")];
    return [A("yes", "Да", "primary"), ...(m.altLabel ? [A("other_format", m.altLabel, "ghost")] : []), A("no", "Нет", "ghost"), A("comment", "Комментарий", "ghost")];
  }
  switch (s) {
    case "undo_window": case "scheduled": return [A("undo", "Отменить", "ghost")];
    case "needs_manual": return [...primary, A("done", "Сделано", "ghost"), A("handoff", "Передать исполнителю", "ghost")];
    case "done": return m.canRollback ? [A("rollback", "Откатить", "ghost")] : [];
    case "done_irreversible": return m.openHref ? [A("open", m.openLabel ?? "Открыть", "ghost", m.openHref)] : [];
    case "failed": return [A("retry", "Повторить", "primary"), A("do_myself", "Сделаю сам", "ghost")];
    case "rejected": case "expired": return [A("requeue", "Вернуть в ленту", "ghost")];
    default: return [];
  }
}

/** Внешний текст в цитате: без ссылок, ≤200 знаков. */
export function sanitizeExternal(text: string, max = 200): string {
  const t = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "").replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
}

export function sourceLabel(s: DecisionCardModel["source"]): string {
  return s.kind === "ai" ? "ИИ предложил" : s.kind === "rule" ? "Правило предложило" : `${s.name ?? "Сотрудник"} предложил`;
}

const MENU: { id: DecisionActionId; label: string }[] = [
  { id: "snooze", label: "Отложить до завтра" }, { id: "mute_kind", label: "Не предлагать такое" }, { id: "auto_level", label: "Решать такое без меня" },
];

type Props = {
  model: DecisionCardModel;
  onAction?: (id: DecisionActionId, payload?: DecisionPayload) => void;
};

type Mode = "idle" | "confirm" | "no" | "comment" | "menu";

export function DecisionCard({ model: m, onAction }: Props) {
  const [mode, setMode] = useState<Mode>("idle");
  const [reason, setReason] = useState<string | null>(null);
  const [text, setText] = useState("");
  const risk = RISK_VIEW[m.risk];
  const exec = m.exec ? { ...EXEC_VIEW[m.exec.state], text: m.exec.text ?? EXEC_VIEW[m.exec.state].text } : null;
  const emit = (id: DecisionActionId, p?: DecisionPayload) => { setMode("idle"); onAction?.(id, p); };
  const press = (a: ActionView) => {
    if (a.id === "yes" && m.risk === "bad") return setMode("confirm");
    if (a.id === "no") return setMode("no");
    if (a.id === "comment") return setMode("comment");
    emit(a.id);
  };
  const actions = cardActions(m);
  const ext = m.external ? sanitizeExternal(m.external.text) : "";

  return (
    <article aria-labelledby={`dc-${m.id}`} data-kind={m.kind} data-risk={m.risk} data-exec={m.exec?.state ?? "pending"} className="card relative overflow-hidden pl-5">
      <span aria-hidden className={clsx("absolute inset-y-0 left-0 w-1", risk.bar)} />
      <div className="space-y-3 py-4 pr-4">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-muted">
          {m.business !== "all" && <BizDot biz={m.business} />}
          <span className="min-w-0 break-words font-medium text-ink">{m.topic}</span>
          <span className="inline-flex items-center gap-1">{m.source.kind === "ai" && <Icon name="spark" className="h-3.5 w-3.5 text-ai" />}{sourceLabel(m.source)}</span>
          {m.deadlineLabel && !exec && <span>{m.deadlineLabel}</span>}
          <StatusBadge className="ml-auto" tone={risk.tone} label={risk.word} />
          {!exec && (
            <span className="relative">
              <button type="button" aria-label="Ещё" aria-haspopup="menu" aria-expanded={mode === "menu"} onClick={() => setMode(mode === "menu" ? "idle" : "menu")} className="btn-quiet -my-1 px-2"><Icon name="more" className="h-4 w-4" /></button>
              {mode === "menu" && (
                <ul role="menu" className="absolute right-0 top-full z-menu mt-1 w-64 rounded-xl border border-line bg-white p-1 shadow-pop">
                  {MENU.map((it) => <li key={it.id} role="none"><button role="menuitem" type="button" className="btn-quiet w-full justify-start text-ink" onClick={() => emit(it.id)}>{it.label}</button></li>)}
                </ul>
              )}
            </span>
          )}
        </header>

        <h3 id={`dc-${m.id}`} className="min-w-0 break-words text-h text-ink">{m.title}</h3>

        {(m.preview || ext || m.externalHidden) && (
          <div className="space-y-2">
            {m.preview?.imageUrls?.length ? (
              <div className="flex gap-2">{m.preview.imageUrls.slice(0, 3).map((u, i) => /* eslint-disable-next-line @next/next/no-img-element */ <img key={i} src={u} alt="" className="h-20 w-20 rounded-lg object-cover" />)}</div>
            ) : null}
            {m.preview?.text && <p className="rounded-lg bg-surface-sunken p-3 text-body text-ink">{m.preview.text}</p>}
            {m.preview?.caption && <p className="text-small text-muted">{m.preview.caption}</p>}
            {ext && <blockquote className="rounded-lg border-l-2 border-field-line bg-surface-sunken p-3 text-body text-ink-2"><span className="block text-small font-medium text-muted">{m.external!.label}</span>{ext}</blockquote>}
            {!ext && m.externalHidden && <p className="text-small text-muted">Вопрос клиента ждёт в панели</p>}
          </div>
        )}
        {m.amountCents !== undefined && <p className="num text-h text-ink">{new Intl.NumberFormat("ru-RU", { style: "currency", currency: "EUR", maximumFractionDigits: m.amountCents % 100 ? 2 : 0 }).format(m.amountCents / 100)}</p>}

        {exec ? (
          <div role="status" className="rounded-lg bg-surface-sunken p-3">
            <StatusBadge tone={exec.tone} label={exec.text} />
          </div>
        ) : (
          <>
            <p className="text-body text-ink"><span className="font-semibold">Что будет: </span>{m.effect} {m.undo}{m.effectMore && <InfoTip text={m.effectMore} />}</p>
            {m.why && <p className="text-body text-ink-2"><span className="font-semibold">Почему: </span>{m.why}{m.whyMore && <InfoTip text={m.whyMore} />}</p>}
          </>
        )}

        {mode === "confirm" && (
          <div role="alertdialog" aria-label="Подтверждение" className="space-y-2 rounded-lg border border-bad/30 bg-bad/5 p-3">
            <p className="text-body font-semibold text-bad-text">Вернуть нельзя. Подтвердить?</p>
            <p className="text-body text-ink-2">{m.effect}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn min-w-28 bg-bad-text text-white hover:bg-bad-text/90" onClick={() => emit("yes")}>Подтвердить</button>
              <button type="button" className="btn-ghost min-w-28" onClick={() => setMode("idle")}>Не сейчас</button>
            </div>
          </div>
        )}
        {mode === "no" && (
          <div className="space-y-2">
            <p className="text-small font-medium text-muted">Почему нет? Можно не выбирать.</p>
            <div role="group" aria-label="Причина" className="flex flex-wrap gap-2">
              {REJECT_REASONS.map((r) => <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={clsx("chip-btn min-h-8 rounded-full border px-3 py-1 text-small font-medium", reason === r ? "border-ink bg-ink text-white" : "border-field-line bg-white text-ink")}>{r}</button>)}
            </div>
            <label className="label" htmlFor={`dc-no-${m.id}`}>Комментарий</label>
            <textarea id={`dc-no-${m.id}`} className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-w-28" onClick={() => { emit("no", { reason: reason ?? undefined, text: text || undefined }); setReason(null); setText(""); }}>Отклонить</button>
              <button type="button" className="btn-quiet" onClick={() => setMode("idle")}>Назад</button>
            </div>
          </div>
        )}
        {mode === "comment" && (
          <div className="space-y-2">
            <label className="label" htmlFor={`dc-c-${m.id}`}>Что поменять?</label>
            <textarea id={`dc-c-${m.id}`} className="input" rows={2} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-w-28" disabled={!text.trim()} onClick={() => { emit("comment", { text }); setText(""); }}>Отправить</button>
              <button type="button" className="btn-quiet" onClick={() => setMode("idle")}>Назад</button>
            </div>
          </div>
        )}

        {(mode === "idle" || mode === "menu") && (actions.length > 0 || !exec) && (
          <div className="flex flex-wrap items-center gap-2">
            {actions.map((a) => {
              const cls = a.kind === "primary" ? "btn-primary" : a.kind === "ghost" ? "btn-ghost" : "btn-quiet";
              const label = a.id === "yes" ? (m.yesLabel ?? a.label) : a.label;
              return a.href
                ? <a key={a.label} href={a.href} className={clsx(cls, "min-w-24")}>{label}</a>
                : <button key={a.id} type="button" className={clsx(cls, "min-w-24")} onClick={() => press(a)}>{label}</button>;
            })}
            {!exec && <button type="button" className="btn-quiet" onClick={() => emit("details")}>Подробнее</button>}
          </div>
        )}
      </div>
    </article>
  );
}
