"use client";
/**
 * `HumanStep` (SPEC §2.4): a process step a person does. «Шаг 2 из 5 · Сформулировать гипотезу · ждёт: @Глеб · до пт»,
 * one neutral reason line, the form from the agent's output schema with a prefill from facts, a deterministic hint,
 * «[Сохранить и дальше]», secondary «Пусть сделает ИИ» (only when AI is available) and «Скопировать задание для ИИ».
 */
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import type { AiStepPayload } from "@/lib/ai/run-agent";
import { SchemaForm, normalize, type FieldErrors, type JsonSchema } from "./schema-form";
import { AISuggestion } from "./ai-suggestion";
import { submitStepAction, askAiAction, copyForAiAction } from "./actions";
import { stepReasonText } from "@/lib/ai/step-reason";

export type HumanStepProps = {
  taskId: string;
  step: Pick<AiStepPayload, "title" | "form" | "prefill" | "hint" | "reason" | "reasonText" | "step" | "aiDraft">;
  assigneeName?: string | null;
  /** ISO */
  dueAt?: string | null;
  done?: boolean;
  /** Key connected, not paused, budget left (server-side `aiReady()`). */
  aiAvailable: boolean;
  onDone?: () => void;
};

function dueWord(iso: string) {
  const d = new Date(iso);
  const days = (d.getTime() - Date.now()) / 86_400_000;
  if (days < 0) return "срок прошёл";
  if (days < 6) return `до ${new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", weekday: "short" }).format(d)}`;
  return `до ${d.toLocaleDateString("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short" })}`;
}

export function HumanStep({ taskId, step, assigneeName, dueAt, done, aiAvailable, onDone }: HumanStepProps) {
  const router = useRouter();
  const toast = useToast();
  const schema = step.form as JsonSchema;
  const initial = useMemo(() => normalize(schema, step.aiDraft ?? step.prefill ?? {}), [schema, step.aiDraft, step.prefill]);
  const [value, setValue] = useState<unknown>(initial);
  const [draft, setDraft] = useState<unknown>(step.aiDraft ?? null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [aiState, setAiState] = useState<"idle" | "loading" | "error">("idle");
  const [aiError, setAiError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const aiAllowed = aiAvailable && step.reason !== "special_category" && step.reason !== "no_ai_contact";
  const edited = draft != null && JSON.stringify(value) !== JSON.stringify(normalize(schema, draft));

  function save() {
    start(async () => {
      const r = await submitStepAction(taskId, value);
      if (r.ok) { toast.ok("Шаг сохранён"); setErrors({}); onDone?.(); router.refresh(); return; }
      setErrors(Object.fromEntries((r.issues ?? []).map((i) => [i.path, i.message])));
      toast.show({ text: r.error, tone: "bad" });
    });
  }
  async function askAi() {
    setAiState("loading"); setAiError(null);
    const r = await askAiAction(taskId);
    if (r.ok && r.data && "draft" in r.data) {
      setDraft(r.data.draft); setValue(normalize(schema, r.data.draft)); setAiState("idle");
      return;
    }
    setAiState("error"); setAiError(r.ok ? null : r.error);
  }
  async function copy() {
    const r = await copyForAiAction(taskId);
    if (!r.ok || !r.data) { toast.show({ text: r.ok ? "Не получилось" : r.error, tone: "bad" }); return; }
    try { await navigator.clipboard.writeText(r.data.text); toast.ok("Задание скопировано — без личных данных"); }
    catch { toast.show({ text: "Браузер не дал доступ к буферу обмена", tone: "bad" }); }
  }

  const meta = [
    step.step ? `Шаг ${step.step.n} из ${step.step.of}` : "Шаг для вас",
    step.title,
    assigneeName ? `ждёт: @${assigneeName.split(" ")[0]}` : null,
    dueAt ? dueWord(dueAt) : null,
  ].filter(Boolean).join(" · ");

  return (
    <section aria-label={`Шаг: ${step.title}`} className="space-y-4 rounded-panel border border-line bg-white p-4">
      <header>
        <p className="text-body font-semibold text-ink">{meta}</p>
        <p className="mt-0.5 text-caption text-muted">{done ? "Шаг выполнен." : stepReasonText(step.reason, step.reasonText, aiAvailable)}</p>
        {step.hint && <p className="mt-2 rounded-[10px] bg-surface-sunken px-3 py-2 text-body text-ink">Подсказка: {step.hint}</p>}
      </header>

      {aiState === "loading" ? (
        <AISuggestion state="loading" onCancel={() => setAiState("idle")} />
      ) : aiState === "error" ? (
        <AISuggestion state="error" error={aiError} onManual={() => setAiState("idle")} onRetry={askAi} />
      ) : draft != null ? (
        <AISuggestion state={edited ? "edited" : "ready"} />
      ) : null}

      <SchemaForm schema={schema} value={value} onChange={setValue} errors={errors} disabled={done || pending} />

      {!done && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <button type="button" className="btn-primary min-h-[44px]" disabled={pending} onClick={save}>{pending ? "Сохраняю…" : "Сохранить и дальше"}</button>
          {aiAllowed && aiState !== "loading" && (
            <button type="button" className="btn-ghost min-h-[44px] text-ai" onClick={askAi}>✦ {draft != null ? "Переделать с ИИ" : "Пусть сделает ИИ"}</button>
          )}
          <button type="button" className="btn-quiet min-h-[44px]" onClick={copy}>Скопировать для ИИ</button>
        </div>
      )}
    </section>
  );
}
