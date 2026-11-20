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
};

const EXEC_TONE: Record<ExecState, BadgeTone> = {
  undo_window: "warn", scheduled: "warn", needs_manual: "warn", done: "good", done_irreversible: "good", failed: "bad", cancelled: "muted", rejected: "muted", expired: "muted", stale: "muted",
};
const fmtAt = (iso: string) => new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** «Журнал»: кто и что сделал за неделю. Только чтение. */
export function JournalTab({ rows }: { rows: UnionDTO[] }) {
  if (!rows.length) return <p className="card px-4 py-6 text-body text-muted">За неделю ничего не происходило: ни решений, ни действий правил, ни вызовов ИИ.</p>;
  return (
    <section aria-label="Журнал">
      <p className="mb-2 text-small text-muted">За 7 дней. Метка слева — кто это сделал или решил.</p>
      <ul className="card divide-y divide-line">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
            <span className="w-20 shrink-0 text-small font-semibold">{r.source === "human" && r.actor ? r.actor : SOURCE_WORD[r.source]}</span>
            <div className="min-w-0 flex-1">
              <p className="text-body">{r.href ? <Link href={r.href} className="link">{r.title}</Link> : r.title}</p>
              {r.exec && <p className="mt-0.5 flex flex-wrap items-center gap-2 text-small"><StatusBadge tone={EXEC_TONE[r.exec.state]} label={r.exec.text} /></p>}
              {r.note && <p className="mt-0.5 text-small text-muted">{r.note}</p>}
            </div>
            <time dateTime={r.at} className="shrink-0 text-small text-muted">{fmtAt(r.at)}</time>
          </li>
        ))}
      </ul>
    </section>
  );
}

export type AutoProcess = { key: string; title: string; levelWord: string; group: string };

/** «Без моего Да»: пока один готовый режим «Обычно» (текстом), процессы — под «Подробнее». */
export function AutoTab({ processes }: { processes: AutoProcess[] }) {
  return (
    <section aria-label="Без моего «Да»" className="space-y-4">
      <div className="card px-4 py-4">
        <h2 className="text-h">Обычно <InfoTip text="Внутренние дела и рутину по правилам делаем сами. Деньги и сообщения клиентам идут через ваше «Да»." /></h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-body">
          <li>Сами: задачи, напоминания команде, подготовка черновиков.</li>
          <li>Через ваше «Да»: деньги, скидки, возвраты, сообщения клиентам, публикации, реклама.</li>
        </ul>
        <p className="mt-2 text-small text-muted">Переключатель режимов появится позже. Сейчас режим каждого процесса задаётся ниже.</p>
      </div>
      <details className="card px-4 py-3">
        <summary className="min-h-[44px] cursor-pointer py-2 text-body font-semibold">Подробнее: процессы ({processes.length})</summary>
        <ul className="divide-y divide-line">
          {processes.map((p) => (
            <li key={p.key} className="flex flex-wrap items-center gap-2 py-2 text-body">
              <span className="min-w-0 flex-1">{p.title}<span className="ml-2 text-small text-muted">{p.group}</span></span>
              <span className="text-small font-medium">{p.levelWord}</span>
            </li>
          ))}
        </ul>
        <Link href="/autopilot" className="link mt-2 inline-block text-small">Изменить режим процесса</Link>
      </details>
    </section>
  );
}

export type LimitsDTO = {
  stop: { active: boolean; since: string | null; byName: string | null; reason: string | null };
  ai: { state: string; stateText: string; spentText: string; limitText: string; usedPercent: number };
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
                <label className="text-small">Код из приложения 2FA
                  <input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className="input mt-1 block w-40" />
                </label>
                <button type="submit" className="btn-primary min-h-[44px]" disabled={busy}>Снять стоп</button>
              </form>
            ) : <p className="mt-2 text-small text-muted">Снять стоп может только владелец с кодом 2FA.</p>}
          </>
        ) : <p className="mt-1 text-body">Не включён. Кнопка «Стоп» в шапке останавливает ИИ, сообщения клиентам, публикации и рекламу. Снять стоп сможет только владелец с кодом 2FA.</p>}
      </div>
      <div className="card px-4 py-4">
        <h2 className="text-h">Бюджет ИИ</h2>
        <p className="mt-1 text-body">{d.ai.stateText}</p>
        <p className="mt-1 text-small text-muted">Потрачено {d.ai.spentText} из {d.ai.limitText} в этом месяце ({Math.round(d.ai.usedPercent)} %).</p>
        <Link href="/autopilot/ai" className="link mt-2 inline-block text-small">Расход и лимит ИИ</Link>
      </div>
    </section>
  );
}
