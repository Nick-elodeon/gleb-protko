"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { hasSuggestions, type BrandSuggestions } from "@/lib/video-editor/brand-suggest";
import type { Ed } from "./ed";
import { t } from "@/i18n";

type Picks = { about: boolean; tone: boolean; rules: boolean[]; keywords: boolean[] };

/**
 * «Дополнить бренд по ролику»: the speech text suggests the brand-card fields that are still empty (what the brand does, tone,
 * rules, niche words). Nothing is saved until the person ticks and confirms, and only the brand of this project is changed.
 */
export function BrandSuggestCard({ ed }: { ed: Ed }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [sug, setSug] = useState<BrandSuggestions | null>(null);
  const [pick, setPick] = useState<Picks | null>(null);
  const hasText = ed.proj.words.length >= 5;
  const name = ed.project.businessName;

  async function ask() {
    setBusy(true); setNote(""); setSug(null);
    try {
      const r = await api<{ suggestions: BrandSuggestions }>(`/api/video/projects/${ed.projectId}/brand-suggest`, { method: "POST", body: { action: "suggest", words: ed.proj.words.map((w) => w.text).join(" ") } });
      if (!hasSuggestions(r.suggestions)) { setNote("Карточка бренда уже заполнена или в речи нет данных о бренде: предлагать нечего."); return; }
      setSug(r.suggestions);
      setPick({ about: !!r.suggestions.about, tone: !!r.suggestions.tone, rules: (r.suggestions.rules ?? []).map(() => true), keywords: (r.suggestions.keywords ?? []).map(() => true) });
    } catch (e) { setNote(errorMessage(e)); } finally { setBusy(false); }
  }
  async function apply() {
    if (!sug || !pick) return;
    setBusy(true); setNote("");
    try {
      const picks = {
        about: pick.about ? sug.about : undefined, tone: pick.tone ? sug.tone : undefined,
        rules: (sug.rules ?? []).filter((_, i) => pick.rules[i]), keywords: (sug.keywords ?? []).filter((_, i) => pick.keywords[i]),
      };
      const r = await api<{ applied: string[] }>(`/api/video/projects/${ed.projectId}/brand-suggest`, { method: "POST", body: { action: "apply", picks } });
      setSug(null); setPick(null);
      ed.say(r.applied.length ? `Добавлено в карточку бренда «${name}».` : "Ничего не выбрано.", r.applied.length ? "ok" : "info");
    } catch (e) { setNote(errorMessage(e)); } finally { setBusy(false); }
  }
  const tick = (checked: boolean, on: (v: boolean) => void, label: string, key?: string) => (
    <label key={key} className="flex min-h-[44px] items-start gap-2 text-sm"><input type="checkbox" className="mt-1 h-5 w-5" checked={checked} onChange={(e) => on(e.target.checked)} /><span>{label}</span></label>
  );

  return (
    <section className="card p-3" data-testid="brand-suggest">
      <h3 className="h2">Дополнить бренд по ролику</h3>
      <p className="text-xs text-muted">По тексту ролика ИИ предложит, чем занимается бренд «{name}», его тон, правила и темы ниши. Предлагаются только пустые поля. Цены, адреса и ссылки не предлагаются. В карточку попадёт только то, что вы отметите.</p>
      {ed.ai.planner ? (
        <button type="button" className="btn-ghost mt-2 min-h-[44px]" disabled={!ed.canWrite || !hasText || busy} onClick={() => void ask()} data-testid="brand-suggest-run">{busy && !sug ? "Думаю…" : "Предложить"}</button>
      ) : (
        <div className="mt-2 space-y-1 text-sm" data-testid="brand-suggest-noai">
          <p className="text-muted">{t("content.brandCard.noAi")}</p>
          <p><a className="font-semibold text-primary underline" href="/settings/integrations" data-testid="brand-suggest-connect">{t("content.brandCard.noAiConnect")}</a>{" · "}
            <a className="font-semibold text-primary underline" href={`/content/knowledge?business=${ed.project.business}`} data-testid="brand-suggest-manual">{t("content.brandCard.noAiManual")}</a></p>
        </div>
      )}
      {!hasText && <p className="mt-1 text-xs text-muted">Сначала нужен текст ролика.</p>}
      {sug && pick && (
        <div className="mt-3 space-y-1" data-testid="brand-suggest-list">
          {sug.about && tick(pick.about, (v) => setPick({ ...pick, about: v }), `О бренде: ${sug.about}`)}
          {sug.tone && tick(pick.tone, (v) => setPick({ ...pick, tone: v }), `Тон: ${sug.tone}`)}
          {(sug.rules ?? []).map((r, i) => tick(pick.rules[i], (v) => setPick({ ...pick, rules: pick.rules.map((x, k) => (k === i ? v : x)) }), `Правило: ${r}`, `r${i}`))}
          {(sug.keywords ?? []).map((k, i) => tick(pick.keywords[i], (v) => setPick({ ...pick, keywords: pick.keywords.map((x, j) => (j === i ? v : x)) }), `Тема ниши: ${k}`, `k${i}`))}
          <div className="flex gap-2 pt-1">
            <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => void apply()} data-testid="brand-suggest-apply">Добавить в бренд</button>
            <button type="button" className="btn-quiet min-h-[44px]" onClick={() => { setSug(null); setPick(null); }}>Не нужно</button>
          </div>
        </div>
      )}
      {note && <p role="status" className="mt-2 text-sm text-muted" data-testid="brand-suggest-note">{note}</p>}
    </section>
  );
}
