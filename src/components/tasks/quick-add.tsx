"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api-client";
import { MicButton, type VoiceBiz } from "@/components/ui/mic-button";
import { taskApi } from "./api";
import { t } from "@/i18n";

type Chip = { kind: "assignee" | "due" | "priority" | "business" | "ref"; label: string; raw: string };
type Parsed = { title: string; chips: Chip[]; resolved: { raw: string; id: string | null; label: string }[] };

/**
 * «+ Задача: …» (SPEC §2.6). Chips of what was recognised appear before Enter; ✕ on a chip keeps that text in the title.
 * `defaults` are added to the created task (e.g. the parent, the business of the open view).
 */
export function QuickAdd({ defaults, placeholder = t("tasks.quickAdd.pozvonitBelovoyZavtraAnna"), onCreated, autoFocus, compact }: {
  defaults?: Record<string, unknown>; placeholder?: string; onCreated?: (task: { id: string; number: number }) => void; autoFocus?: boolean; compact?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [text, setText] = useState("");
  const [skip, setSkip] = useState<Chip["kind"][]>([]);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!text.trim()) { setParsed(null); return; }
    const n = ++seq.current;
    const h = setTimeout(async () => {
      try {
        const r = await taskApi<Parsed>("/api/quickadd/parse", "POST", { text, skip });
        if (n === seq.current) setParsed(r);
      } catch { /* chips are a hint: the server parses again on Enter */ }
    }, 180);
    return () => clearTimeout(h);
  }, [text, skip]);

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const r = await taskApi<{ task: { id: string; number: number; title: string } }>("/api/tasks", "POST", { quick: text, skip, ...defaults });
      setText(""); setSkip([]); setParsed(null);
      toast.show({ text: t("tasks.common.tSozdana", { number: r.task.number }), tone: "ok", action: { label: t("tasks.common.otkryt"), onClick: () => router.push(`?open=${r.task.number}`, { scroll: false }) } });
      onCreated?.(r.task);
      router.refresh();
      input.current?.focus();
    } catch (e) { toast.show({ text: errorMessage(e, t("tasks.common.neUdalosSozdatZadachu")), tone: "bad" }); } finally { setBusy(false); }
  };

  const chipLabel = (c: Chip) => {
    if (c.kind !== "ref") return c.label;
    const r = parsed?.resolved.find((x) => x.raw === c.raw);
    return r ? `${c.raw} ${r.id ? "✓" : "?"}` : c.raw;
  };

  return (
    <div className={clsx(!compact && "card p-2")}>
      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Icon name="plus" className="ml-1 h-4 w-4 shrink-0 text-muted" />
        <input ref={input} autoFocus={autoFocus} value={text} onChange={(e) => setText(e.target.value)} aria-label={t("tasks.quickAdd.bystrayaZadacha")} data-quickadd
          placeholder={compact ? t("tasks.quickAdd.podzadacha") : t("tasks.quickAdd.zadacha", { placeholder })} className="min-h-[40px] min-w-0 flex-1 bg-transparent text-sm outline-none focus-visible:ring-2 focus-visible:ring-ink placeholder:text-muted/70" />
        <MicButton business={(defaults?.business as VoiceBiz | undefined) ?? undefined} onText={(said) => setText((v) => (v ? `${v} ${said}` : said))} className="!min-h-[36px]" />
        <button type="submit" className="btn-primary min-h-[36px] px-3 text-sm" disabled={busy || !text.trim()} aria-label={t("common.common.sozdatZadachu")}>{busy ? "…" : "↵"}</button>
      </form>
      {(parsed?.chips.length || skip.length) ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-7" aria-live="polite">
          <span className="text-caption text-muted">{t("tasks.quickAdd.raspoznano")}</span>
          {parsed?.chips.map((c) => (
            <span key={`${c.kind}-${c.raw}`} className={clsx("chip gap-1", c.kind === "due" ? "bg-primary/10 text-primary" : c.kind === "priority" ? "bg-warn/15 text-ink" : "bg-surface-sunken text-ink-2")}>
              {chipLabel(c)}
              <button type="button" className="-mr-1 rounded px-1 text-muted hover:text-ink" aria-label={t("tasks.quickAdd.neRaspoznavat", { raw: c.raw })} onClick={() => setSkip((s) => [...s, c.kind])}>✕</button>
            </span>
          ))}
          {skip.length > 0 && <button type="button" className="text-caption text-primary" onClick={() => setSkip([])}>{t("tasks.quickAdd.vernutRaspoznavanie")}</button>}
          {parsed?.title && <span className="text-caption text-muted">· «{parsed.title}»</span>}
        </div>
      ) : null}
    </div>
  );
}
