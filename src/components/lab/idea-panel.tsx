"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { HumanStep } from "@/components/ai";
import { EntityActivity } from "@/components/activity";
import { useCard } from "./use-card";

const SOURCE: Record<string, string> = { human: "человек", feedback: "отзыв", conversation: "переписка", data: "данные", bot: "бот" };
const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

/** The idea in a Sheet: text, source, «похоже на…», «Сформулировать гипотезы» (✦ or by hand), merge, reject. */
export function IdeaPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { card, error, reload } = useCard(id);
  const [mode, setMode] = useState<null | "merge" | "reject">(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  if (error) return <p role="alert" className="text-sm text-bad">{error}</p>;
  if (!card) return <div aria-busy className="h-24 animate-pulse rounded-lg bg-stone-2" />;
  const it = card.item;
  const data = it.data as { body?: string; source_kind?: string; reject_reason?: string };
  const closed = it.step !== "new" && it.step !== "triaged";
  const act = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true);
    try { const r = await api<{ mode?: string }>(`/api/lab/${id}/actions`, { method: "POST", body }); toast.ok(ok); setMode(null); setText(""); await reload(); router.refresh(); return r; }
    catch (e) { toast.error(e, "Не получилось"); } finally { setBusy(false); }
  };
  const title = card.item.title;

  return (
    <div className="space-y-4" data-idea-panel>
      <div>
        <div className="num text-[12px] text-muted">{card.code} · {it.business ? BIZ[it.business] : "оба бизнеса"} · источник: {SOURCE[data.source_kind ?? "human"]} · {card.ownerName ?? "без ответственного"}</div>
        <h2 className="mt-1 text-[18px] font-bold leading-snug">{title}</h2>
        {data.body && <p className="mt-2 whitespace-pre-wrap text-[14px] text-ink-2">{data.body}</p>}
        {closed && <p className="mt-2 text-[13px] text-muted">Статус: {it.step === "merged" ? "слита с другой идеей" : it.step === "rejected" ? `отклонена${data.reject_reason ? `: ${data.reject_reason}` : ""}` : it.step === "done" ? "воплощена" : it.step}.</p>}
      </div>

      {card.similar.length > 0 && (
        <div className="rounded-lg border border-ai/30 bg-ai-soft p-2.5 text-[13px]"><span aria-hidden className="text-ai">≈</span> {card.similar.map((s) => <div key={s.id}><Link href={s.kind === "idea" ? `/lab?idea=${s.id}` : `/lab/${s.id}`} className="underline">{s.label}</Link></div>)}</div>
      )}

      {card.children.length > 0 && (
        <div><h3 className="label">Гипотезы из этой идеи</h3><ul className="space-y-1 text-sm">{card.children.map((c) => <li key={c.id}><Link className="text-info underline" href={`/lab/${c.id}`}>{c.code} {c.title}</Link></li>)}</ul></div>
      )}

      {card.steps.map((s) => (
        <HumanStep key={s.taskId} taskId={s.taskId} step={s.step} assigneeName={s.assigneeName} dueAt={s.dueAt} done={!card.canWrite} aiAvailable={card.aiAvailable} onDone={() => { void reload(); router.refresh(); }} />
      ))}

      {!closed && card.canWrite && card.steps.length === 0 && (
        <div className="flex flex-wrap gap-2">
          {card.aiAvailable
            ? <button type="button" className="btn-primary" disabled={busy} onClick={() => act({ action: "agent", agent: "hypothesis_generator" }, "Гипотезы предложены: они ждут вашего апрува")}><span aria-hidden>✦</span> Сформулировать гипотезы</button>
            : <button type="button" className="btn-primary" disabled={busy} onClick={() => act({ action: "agent", agent: "hypothesis_generator" }, "Шаг создан: заполните форму ниже")}>Сформулировать вручную</button>}
          {card.aiAvailable && <button type="button" className="btn-ghost" disabled={busy} onClick={() => act({ action: "agent", agent: "hypothesis_generator", manual: true }, "Шаг создан: заполните форму ниже")}>Вручную</button>}
          <button type="button" className="btn-ghost" onClick={() => setMode(mode === "merge" ? null : "merge")}>Слить с…</button>
          <button type="button" className="btn-danger" onClick={() => setMode(mode === "reject" ? null : "reject")}>Отклонить</button>
        </div>
      )}

      {mode === "reject" && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act({ action: "reject", reason: text }, "Идея отклонена"); }}>
          <label className="label" htmlFor="rej">Почему отклоняем</label>
          <input id="rej" className="input" value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="Одной фразой: это останется в знаниях команды" />
          <button className="btn-danger" disabled={!text.trim() || busy}>Отклонить идею</button>
        </form>
      )}
      {mode === "merge" && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act({ action: "merge", into: text.trim() }, "Идеи слиты"); }}>
          <label className="label" htmlFor="mrg">С какой идеей слить (номер, например E-3)</label>
          <input id="mrg" className="input" value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="E-3" />
          <button className="btn-primary" disabled={!text.trim() || busy}>Слить</button>
        </form>
      )}

      <EntityActivity type="lab_item" id={id} compact />
      <button type="button" className="sr-only" onClick={onClose}>Закрыть</button>
    </div>
  );
}
