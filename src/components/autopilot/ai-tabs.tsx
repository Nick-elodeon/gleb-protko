"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { InfoTip } from "@/components/ui/info-tip";
import { SOURCE_WORD, type JournalSource } from "@/lib/autopilot/journal-source";
import type { ExecState } from "@/lib/contracts";

export type UnionDTO = {
  id: string; at: string; source: JournalSource; actor: string | null; title: string;
  exec: { state: ExecState; text: string } | null; note: string | null; href: string | null;
  undo?: { runId: string } | { proposalId: string } | null;
};

const EXEC_TONE: Record<ExecState, BadgeTone> = {
  undo_window: "warn", scheduled: "warn", needs_manual: "warn", done: "good", done_irreversible: "good", failed: "bad", cancelled: "muted", rejected: "muted", expired: "muted", stale: "muted",
};
const fmtAt = (iso: string) => new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** «Отменить» в окне уровня 4: сообщение не уйдёт, текст останется в «Отправить вручную». */
function UndoButton({ undo }: { undo: NonNullable<UnionDTO["undo"]> }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try { await api("/api/autopilot/undo", { method: "POST", body: undo }); toast.ok("Отменено"); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  }
  return <button type="button" className="btn-secondary min-h-[44px]" onClick={go} disabled={busy}>Отменить</button>;
}

/** «Журнал»: кто и что сделал за неделю. «Отменить» — только пока окно отмены открыто. */
export function JournalTab({ rows, shadow }: { rows: UnionDTO[]; shadow?: string | null }) {
  return (
    <section aria-label="Журнал" className="space-y-3">
      {shadow && (
        <p className="card px-4 py-3 text-body">
          {shadow} <InfoTip text="ИИ проверяет себя: вчера он записывал, что предложил бы, но вам не показывал. Утром мы сравнили это с тем, что сделали вы и команда." />
        </p>
      )}
      {!rows.length ? <p className="card px-4 py-6 text-body text-muted">За неделю ничего не происходило: ни решений, ни действий правил, ни вызовов ИИ.</p> : (
        <>
          <p className="text-small text-muted">За 7 дней. Метка слева — кто это сделал или решил.</p>
          <ul className="card divide-y divide-line">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
                <span className="w-20 shrink-0 text-small font-semibold">{r.source === "human" && r.actor ? r.actor : SOURCE_WORD[r.source]}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-body">{r.href ? <Link href={r.href} className="link">{r.title}</Link> : r.title}</p>
                  {r.exec && <p className="mt-0.5 flex flex-wrap items-center gap-2 text-small"><StatusBadge tone={EXEC_TONE[r.exec.state]} label={r.exec.text} /></p>}
                  {r.note && <p className="mt-0.5 text-small text-muted">{r.note}</p>}
                </div>
                {r.undo && <UndoButton undo={r.undo} />}
                <time dateTime={r.at} className="shrink-0 text-small text-muted">{fmtAt(r.at)}</time>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export type AutoProcess = { key: string; title: string; levelWord: string; group: string };
export type PresetKey = "careful" | "normal" | "bold";
export type AutoDTO = {
  preset: PresetKey;
  presets: { key: PresetKey; title: string; does: string[]; tip: string }[];
  limits: { label: string; value: string }[];
  /** «Смело» реально действует: включены самостоятельные действия наружу. */
  autonomyOn: boolean;
  shadow: { line: string | null; items: { id: string; title: string; business: string | null; at: string; matched: boolean | null }[] };
  isOwner: boolean;
};

const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

/** «Без моего Да»: три режима, лимиты, «Что бы сделал ИИ» (тень), делегат. Процессы — под «Подробнее». */
export function AutoTab({ processes, d }: { processes: AutoProcess[]; d: AutoDTO }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<PresetKey | null>(null);
  async function choose(p: PresetKey) {
    setBusy(p);
    try { await api("/api/ai/limits", { method: "PATCH", body: { preset: p } }); toast.ok("Режим сохранён"); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(null); }
  }
  return (
    <section aria-label="Без моего «Да»" className="space-y-4">
      <div className="card px-4 py-4">
        <h2 className="text-h">Что ИИ делает без вашего «Да»</h2>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          {d.presets.map((p) => {
            const on = p.key === d.preset;
            return (
              <div key={p.key} className={`rounded-lg border px-3 py-3 ${on ? "border-ink" : "border-line"}`}>
                <p className="text-body font-semibold">{p.title}{on ? " · выбран" : ""} <InfoTip text={p.tip} /></p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-small">{p.does.map((x) => <li key={x}>{x}</li>)}</ul>
                {d.isOwner && !on && <button type="button" className="btn-secondary mt-2 min-h-[44px]" disabled={!!busy} onClick={() => choose(p.key)}>Выбрать</button>}
              </div>
            );
          })}
        </div>
        {d.preset === "bold" && !d.autonomyOn && <p className="mt-2 text-small text-muted">Самостоятельные действия наружу пока выключены: всё наружу по-прежнему через ваше «Да».</p>}
      </div>

      <div className="card px-4 py-4">
        <h2 className="text-h">Что бы сделал ИИ <InfoTip text="ИИ записывает, что предложил бы, но не показывает вам и ничего не делает. Так видно, насколько он совпадает с вашими решениями, прежде чем доверять ему больше." /></h2>
        {d.shadow.line ? <p className="mt-1 text-body">{d.shadow.line}.</p> : <p className="mt-1 text-body text-muted">Пока нечего сравнить: ИИ ещё ничего не записал.</p>}
        {d.shadow.items.length > 0 && (
          <ul className="mt-2 divide-y divide-line">
            {d.shadow.items.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center gap-2 py-2 text-body">
                <span className="min-w-0 flex-1">{x.title}{x.business ? <span className="ml-2 text-small text-muted">{BIZ[x.business] ?? x.business}</span> : null}</span>
                {x.matched === true && <StatusBadge tone="good" label="Вы сделали похоже" />}
                {x.matched === false && <StatusBadge tone="muted" label="Вы сделали иначе" />}
                <time dateTime={x.at} className="text-small text-muted">{fmtAt(x.at)}</time>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card px-4 py-4">
        <h2 className="text-h">Лимиты</h2>
        <ul className="mt-2 space-y-1 text-body">{d.limits.map((l) => <li key={l.label}><span className="text-muted">{l.label}:</span> {l.value}</li>)}</ul>
      </div>

      <div className="card px-4 py-4">
        <h2 className="text-h">Если вас нет на связи</h2>
        <p className="mt-1 text-body">Заместителя нет. Без вашего ответа карточка истекает, и ничего не делается.</p>
      </div>

      <details className="card px-4 py-3">
        <summary className="min-h-[44px] cursor-pointer py-2 text-body font-semibold">Подробнее: исключения по процессам ({processes.length})</summary>
        <ul className="divide-y divide-line">
          {processes.map((p) => (
            <li key={p.key} className="flex flex-wrap items-center gap-2 py-2 text-body">
              <span className="min-w-0 flex-1">{p.title}<span className="ml-2 text-small text-muted">{p.group}</span></span>
              <span className="text-small font-medium">{p.levelWord}</span>
            </li>
          ))}
        </ul>
        <Link href="/autopilot?legacy=1" className="link mt-2 inline-block text-small">Изменить режим процесса</Link>
      </details>
    </section>
  );
}

export type LessonDTO = {
  id: string; rule: string; business: string | null; status: string; ownerDirect: boolean; hard: boolean;
  /** Где правило реально учитывается (только подключённые помощники); пусто — запомнено, но пока не применяется. */
  usedBy: string[]; createdAt: string; hits: number;
  /** Правило предложил менеджер (его комментарий): действует только после «Принять» владельца. */
  proposedBy?: string | null;
};

/** «Чему научился ИИ»: правила из ваших комментариев и уроков. ✕ — убрать сразу. */
export function LessonsTab({ lessons, isOwner }: { lessons: LessonDTO[]; isOwner: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  async function act(id: string, action: "archive" | "activate") {
    setBusy(id);
    try { await api(`/api/ai/lessons/${id}`, { method: "POST", body: { action } }); toast.ok(action === "archive" ? "Правило убрано" : "Правило включено"); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(null); }
  }
  const fromManager = lessons.filter((l) => l.status === "candidate" && l.proposedBy);
  const ask = lessons.filter((l) => l.status === "candidate" && !l.proposedBy);
  const active = lessons.filter((l) => l.status === "active");
  if (!lessons.length) {
    return (
      <section aria-label="Чему научился ИИ" className="card px-4 py-6 text-body">
        <p>Пока ИИ ничему не научился.</p>
        <p className="mt-1 text-muted">Напишите комментарий к решению, например «не в субботу».</p>
        <p className="text-muted">Комментарий станет правилом и появится здесь.</p>
      </section>
    );
  }
  const row = (l: LessonDTO) => (
    <li key={l.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-body">{l.rule}</p>
        <p className="mt-0.5 text-small text-muted">
          {[l.proposedBy ? `предложил ${l.proposedBy}` : null, l.business ? BIZ[l.business] ?? l.business : "Polar и HomeStory", l.hard ? "проверяется всегда" : null,
            l.usedBy.length ? `ИИ учтёт: ${l.usedBy.join(", ")}` : "запомнено, пока не применяется"].filter(Boolean).join(" · ")}
        </p>
      </div>
      {isOwner && l.status === "candidate" && <button type="button" className="btn-primary min-h-[44px]" disabled={busy === l.id} onClick={() => act(l.id, "activate")}>{l.proposedBy ? "Принять" : "Запомнить"}</button>}
      {isOwner && <button type="button" aria-label="Убрать правило" title="Убрать правило" className="btn-secondary min-h-[44px] min-w-[44px]" disabled={busy === l.id} onClick={() => act(l.id, "archive")}>✕</button>}
    </li>
  );
  return (
    <section aria-label="Чему научился ИИ" className="space-y-4">
      {fromManager.length > 0 && (
        <div>
          <h2 className="text-h">Предложил менеджер: принять? <InfoTip text="Это комментарии команды к решениям. Правилом они станут только после вашего «Принять»." /></h2>
          <ul className="card mt-2 divide-y divide-line">{fromManager.map(row)}</ul>
        </div>
      )}
      {ask.length > 0 && (
        <div>
          <h2 className="text-h">Запомнить как правило? <InfoTip text="Это правила про деньги, клиентов или рекламу. ИИ начнёт их учитывать только после вашего «Запомнить»." /></h2>
          <ul className="card mt-2 divide-y divide-line">{ask.map(row)}</ul>
        </div>
      )}
      {active.length > 0 && (
        <div>
          <h2 className="text-h">Действуют сейчас ({active.length})</h2>
          <ul className="card mt-2 divide-y divide-line">{active.map(row)}</ul>
        </div>
      )}
    </section>
  );
}

export type LimitsDTO = {
  stop: { active: boolean; since: string | null; byName: string | null; reason: string | null };
  ai: { state: string; stateText: string; spentText: string; limitText: string; usedPercent: number };
  /** Расход по помощникам за месяц; `warn` — от 80 % своего лимита, `exhausted` — лимит исчерпан. */
  agents?: { key: string; title: string; spentText: string; limitText: string | null; warn: boolean; exhausted: boolean }[];
  isOwner: boolean; needs2fa: boolean;
};

/** «Лимиты»: состояние «Стоп всё» со снятием (владелец, код 2FA) и бюджет ИИ. */
export function LimitsTab({ d }: { d: LimitsDTO }) {
  const router = useRouter();
  const toast = useToast();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  async function release(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try { await api("/api/stop", { method: "POST", body: { action: "release", code: code.trim() || undefined } }); toast.ok("Стоп снят"); setCode(""); router.refresh(); }
    catch (err) { toast.error(err); } finally { setBusy(false); }
  }
  return (
    <section aria-label="Лимиты" className="space-y-4">
      <div className="card px-4 py-4">
        <h2 className="text-h">Стоп всё</h2>
        {d.stop.active ? (
          <>
            <p className="mt-1 text-body text-bad-text">Всё остановлено{d.stop.since ? ` с ${fmtAt(d.stop.since)}` : ""}{d.stop.byName ? ` (${d.stop.byName})` : ""}. ИИ, сообщения клиентам, публикации и изменения рекламы на паузе.</p>
            {d.isOwner ? (
              <form onSubmit={release} className="mt-3 flex flex-wrap items-end gap-2">
                <button type="submit" className="btn-primary min-h-[44px]" disabled={busy}>Снять стоп</button>
              </form>
            ) : <p className="mt-2 text-small text-muted">Снять стоп может только владелец.</p>}
          </>
        ) : (
          <p className="mt-1 text-body">
            Не включён. <InfoTip text="Кнопка «Стоп» в шапке останавливает ИИ, сообщения клиентам, публикации и рекламу. Снять стоп сможет только владелец." />
          </p>
        )}
      </div>
      <div className="card px-4 py-4">
        <h2 className="text-h">Бюджет ИИ</h2>
        <p className="mt-1 text-body">{d.ai.stateText}</p>
        <p className="mt-1 text-small text-muted">Потрачено {d.ai.spentText} из {d.ai.limitText} в этом месяце ({Math.round(d.ai.usedPercent)} %).</p>
        {!!d.agents?.length && (
          <ul className="mt-2 divide-y divide-line text-small">
            {d.agents.map((a) => (
              <li key={a.key} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="min-w-0 flex-1">{a.title}</span>
                <span>{a.spentText}{a.limitText ? ` из ${a.limitText}` : ""}</span>
                {a.exhausted ? <StatusBadge tone="bad" label="Лимит исчерпан" /> : a.warn ? <StatusBadge tone="warn" label="Почти исчерпан" /> : null}
              </li>
            ))}
          </ul>
        )}
        <Link href="/autopilot/ai" className="link mt-2 inline-block text-small">Расход и лимит ИИ</Link>
      </div>
    </section>
  );
}
