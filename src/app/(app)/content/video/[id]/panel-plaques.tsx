"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { toProject, type MontageDoc } from "@/lib/video-editor/doc";
import { adoptPlan, patchOverlay, removeOverlay } from "@/lib/video-editor/engine";
import { ADDABLE_KINDS, FONT_GROUPS, KIND_LABEL, clampMove, moveAnim, plaqueFontOptions, resetAnimOffset, setAnimFont, type AddableKind } from "@/lib/video-editor/plaques";
import { FontPicker } from "@/components/ui/font-picker";
import { InfoTip } from "@/components/ui/info-tip";
import { addPlaqueAtPlayhead } from "./graphics-menu";
import { FIELD_LABEL, TEMPLATES, TEMPLATE_IDS, applyTemplate, type FieldKey, type TemplateFields, type TemplateId } from "@/lib/video-editor/templates";
import type { MontagePlan } from "@/lib/montage/plan-schema";
import type { Ed } from "./ed";
import { useRouter } from "next/navigation";
import { t as tl } from "@/i18n";
import { useBrandCard } from "@/components/content/brand-style-card";
import { plaqueSlots } from "@/lib/video-editor/caption-text";
import { clock } from "./util";

type PlanReply = { mode: "ai"; plan: MontagePlan; runId: string; issues: string[] } | { mode: "manual"; text: string };

export function PlaquesPanel({ ed }: { ed: Ed }) {
  const mp = ed.mp;
  const set = (fn: (p: ReturnType<typeof toProject>) => ReturnType<typeof toProject>) => ed.setProj((p) => fn(toProject(p)) as MontageDoc);
  const router = useRouter();
  const card = useBrandCard({ businessName: () => ed.project.businessName, videoUrl: ed.sourceUrl ?? null, sample: ed.proj.words.slice(0, 6).map((w) => w.text).join(" "), onSaved: () => router.refresh() });
  return (
    <div className="space-y-4" data-testid="plaques-panel">
      <p className="text-sm text-muted" data-testid="plaques-style">{tl("content.brandCard.plaquesStyle", { label: ed.brandStyle.label })}{" "}
        <button type="button" className="font-semibold text-primary underline" onClick={() => card.show(ed.project.business)} data-testid="plaques-style-open">{tl("content.brandCard.styleOpen")}</button></p>
      {card.element}
      <SmartPlan ed={ed} />
      <TemplateBox ed={ed} />
      <section className="card p-3">
        <div className="mb-2 flex items-center gap-2"><h3 className="h2 flex-1">Плашки в ролике</h3>
          {ed.canWrite && <AddPlaque ed={ed} />}</div>
        {mp.overlays.length === 0 ? <p className="text-sm text-muted">Пока нет. Добавьте вручную, возьмите шаблон или попросите ИИ предложить вставки по смыслу.</p> : (
          <ul className="divide-y divide-line">
            {mp.overlays.map((o) => (
              <li key={o.id} className="space-y-1 py-2" data-testid="plaque-row">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="chip bg-stone-2 text-ink">{KIND_LABEL[o.kind]}</span>
                  <button type="button" className="tabular-nums text-primary hover:underline" onClick={() => ed.seekSource(o.start)}>{clock(o.start)}–{clock(o.end)}</button>
                  {o.source?.rule && <span className="text-xs text-muted">{o.source.rule.startsWith("template") ? "шаблон" : o.source.rule === "planner" ? "ИИ" : "правило"}</span>}
                  <span className="flex-1" />
                  {ed.canWrite && <button type="button" className="btn-quiet min-h-[40px]" onClick={() => set((p) => removeOverlay(p, o.id))}>Убрать</button>}
                </div>
                <div className="grid gap-2 sm:grid-cols-[1fr_90px_90px]">
                  <textarea className="input min-h-[44px]" rows={o.text.includes("\n") ? 3 : 1} value={o.text} disabled={!ed.canWrite} aria-label="Текст плашки" maxLength={200}
                    onChange={(e) => set((p) => patchOverlay(p, o.id, { text: e.target.value }))} />
                  <NumberField label="С, сек" value={o.start} max={mp.duration} disabled={!ed.canWrite} onChange={(v) => set((p) => patchOverlay(p, o.id, { start: Math.min(v, o.end - 0.3) }))} />
                  <NumberField label="До, сек" value={o.end} max={mp.duration} disabled={!ed.canWrite} onChange={(v) => set((p) => patchOverlay(p, o.id, { end: Math.max(v, o.start + 0.3) }))} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <AnimPlaques ed={ed} />
      <Zooms ed={ed} />
    </div>
  );
}

function NumberField({ label, value, max, disabled, onChange }: { label: string; value: number; max: number; disabled?: boolean; onChange: (v: number) => void }) {
  return (
    <label className="block text-xs text-muted">{label}
      <input type="number" className="input mt-0.5" step={0.1} min={0} max={max} value={Number(value.toFixed(2))} disabled={disabled}
        onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) onChange(Math.max(0, Math.min(max, v))); }} /></label>
  );
}

function AddPlaque({ ed }: { ed: Ed }) {
  const [kind, setKind] = useState<AddableKind>("iconlabel");
  return (
    <div className="flex items-center gap-2">
      <label className="sr-only" htmlFor="addkind">Тип плашки</label>
      <select id="addkind" className="input !w-auto" value={kind} onChange={(e) => setKind(e.target.value as AddableKind)}>
        {ADDABLE_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
      </select>
      <button type="button" className="btn-ghost min-h-[44px]" data-testid="add-plaque" onClick={() => { addPlaqueAtPlayhead(ed, kind); }}>+ Добавить</button>
    </div>
  );
}

/** Plaques of the auto edit: pick one here or by a click on the preview, give it a font of the brand, drag it on the preview (or nudge it here). */
function AnimPlaques({ ed }: { ed: Ed }) {
  const anims = ed.mp.anims ?? [];
  if (!anims.length) return null;
  const sel = anims.find((a) => a.name === ed.selAnim);
  const step = (name: string, dx: number, dy: number) => {
    const a = anims.find((x) => x.name === name);
    const c = clampMove(a?.box ?? a?.layer, { dx, dy }, ed.captionBand);
    if (c.dx || c.dy) ed.setProj((p) => moveAnim(p, name, c.dx, c.dy));
  };
  return (
    <section className="card p-3" data-testid="anim-plaques">
      <h3 className="h2">Плашки автомонтажа</h3>
      <p className="text-xs text-muted">Нажмите на плашку в предпросмотре и потяните, чтобы подвинуть. На полосу титров плашка не встанет.{!ed.plaquesShown && " Сейчас анимации скрыты: включите «Показывать анимации поверх» на вкладке «Автомонтаж»."}</p>
      <ul className="mt-2 divide-y divide-line">
        {anims.map((a) => (
          <li key={a.name} className="py-1.5" data-testid="anim-row">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <button type="button" className={`min-h-[40px] rounded-md px-2 text-left ${a.name === ed.selAnim ? "bg-primary/10 font-semibold" : "hover:bg-stone-2"}`} aria-pressed={a.name === ed.selAnim}
                onClick={() => { ed.setSelAnim(a.name === ed.selAnim ? null : a.name); ed.seekSource(a.start + 0.01); }}>{clock(a.start)}–{clock(a.end)} · {a.label}</button>
              {a.font && <span className="chip bg-stone-2 text-ink" style={{ fontFamily: `"${a.font}", sans-serif` }}>{a.font}</span>}
              {a.offset && <span className="text-xs text-muted">сдвинута вручную</span>}
            </div>
          </li>
        ))}
      </ul>
      {sel && (
        <div className="mt-2 space-y-2 border-t border-line pt-2" data-testid="anim-inspector">
          <div className="max-w-[300px]">
            <FontPicker label="Шрифт плашки" value={sel.font ?? ""} disabled={!ed.canWrite} testId="anim-font" options={plaqueFontOptions()} groups={FONT_GROUPS}
              defaultOption={{ label: "Как в монтаже", hint: "Шрифт, который выбрал автомонтаж" }}
              onChange={(f) => ed.setProj((p) => setAnimFont(p, sel.name, f || undefined))} />
          </div>
          {!sel.fullscreen && ed.canWrite && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Положение плашки">
              <span className="mr-1 text-sm text-muted">Положение</span>
              {([["←", -0.01, 0, "Левее"], ["→", 0.01, 0, "Правее"], ["↑", 0, -0.01, "Выше"], ["↓", 0, 0.01, "Ниже"]] as const).map(([sym, dx, dy, name]) => (
                <button key={sym} type="button" className="btn-ghost min-h-[44px] min-w-[44px]" aria-label={name} onClick={() => step(sel.name, dx, dy)} data-testid={`nudge-${sym}`}>{sym}</button>
              ))}
              <button type="button" className="btn-ghost min-h-[44px]" disabled={!sel.offset} onClick={() => ed.setProj((p) => resetAnimOffset(p, sel.name))} data-testid="anim-reset">Вернуть на место</button>
            </div>
          )}
          {sel.fullscreen && <p className="text-xs text-muted">Эта вставка на весь кадр: двигать её не нужно.</p>}
          <PlaqueTexts ed={ed} name={sel.name} />
        </div>
      )}
    </section>
  );
}

function Zooms({ ed }: { ed: Ed }) {
  const zooms = ed.proj.zooms;
  return (
    <section className="card p-3">
      <div className="flex items-center gap-2"><h3 className="h2 flex-1">Наезды</h3>
        {ed.canWrite && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => ed.setProj((p) => ({ ...p, zooms: [...p.zooms, { start: Math.min(ed.t, Math.max(0, p.duration - 2.5)), end: Math.min(p.duration, ed.t + 2.5), scale: 1.04 }].sort((a, b) => a.start - b.start) }))}>+ В текущем месте</button>}</div>
      <p className="text-xs text-muted">Мягкое приближение кадра (до 5%) для акцента.</p>
      {zooms.length > 0 && <ul className="mt-1 divide-y divide-line">{zooms.map((z, i) => (
        <li key={i} className="flex items-center gap-2 py-1.5 text-sm"><button type="button" className="tabular-nums text-primary hover:underline" onClick={() => ed.seekSource(z.start)}>{clock(z.start)}–{clock(z.end)}</button><span className="text-muted">×{z.scale}</span><span className="flex-1" />
          {ed.canWrite && <button type="button" className="btn-quiet min-h-[40px]" onClick={() => ed.setProj((p) => ({ ...p, zooms: p.zooms.filter((_, k) => k !== i) }))}>Убрать</button>}</li>))}</ul>}
    </section>
  );
}

function TemplateBox({ ed }: { ed: Ed }) {
  const [id, setId] = useState<TemplateId>("product");
  const [f, setF] = useState<TemplateFields>({ brand: ed.project.businessName });
  const spec = TEMPLATES[id];
  const setField = (k: FieldKey, v: string) => setF((x) => ({ ...x, [k]: k === "items" ? v.split("\n") : v }));
  return (
    <section className="card p-3" data-testid="templates">
      <h3 className="h2">Шаблоны композиции</h3>
      <p className="text-xs text-muted">Восемь готовых раскладок. Тексты — только ваши. <InfoTip text="Цену, срок и отзыв шаблон не придумывает. Плашки встанут по времени ролика." /></p>
      <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Шаблон">
        {TEMPLATE_IDS.map((t) => (
          <button key={t} type="button" role="radio" aria-checked={id === t} onClick={() => setId(t)} data-testid={`tpl-${t}`}
            className={`min-h-[44px] rounded-lg border px-3 text-sm font-semibold ${id === t ? "border-primary bg-primary/5" : "border-line hover:bg-stone"}`}>{TEMPLATES[t].name}</button>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted">{spec.hint}</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {spec.fields.map((k) => (
          <label key={k} className={k === "items" || k === "quote" ? "sm:col-span-2" : ""}><span className="label !mb-0.5">{FIELD_LABEL[k]}</span>
            {k === "items" || k === "quote" ? <textarea className="input min-h-[70px]" value={k === "items" ? (f.items ?? []).join("\n") : f.quote ?? ""} onChange={(e) => setField(k, e.target.value)} disabled={!ed.canWrite} />
              : <input className="input" value={String(f[k] ?? "")} onChange={(e) => setField(k, e.target.value)} disabled={!ed.canWrite} />}
          </label>
        ))}
      </div>
      <button type="button" className="btn-primary mt-3 min-h-[44px]" disabled={!ed.canWrite} data-testid="tpl-apply"
        onClick={() => { ed.setProj((p) => ({ ...applyTemplate(toProject(p), id, f), template: id }) as MontageDoc); ed.say("Плашки шаблона добавлены. Прежние плашки заменены — их можно вернуть кнопкой «Отменить».", "ok"); }}>
        Применить шаблон «{spec.name}»
      </button>
    </section>
  );
}

function SmartPlan({ ed }: { ed: Ed }) {
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const hasText = ed.proj.words.length > 0 && !!ed.proj.speechLanguage;
  async function run() {
    setBusy(true); setNote("");
    try {
      let version = ed.savedVersion;
      if (ed.dirty) { const v = await ed.save({ note: "Перед смысловыми вставками" }); if (v === null) return; version = v; }
      const r = await api<PlanReply>(`/api/video/projects/${ed.projectId}/plan`, { method: "POST", body: { version, brief, idempotencyKey: `plan-${ed.projectId}-${version}-${Date.now().toString(36)}` } });
      if (r.mode === "manual") { setNote(r.text); return; }
      const next = adoptPlan(toProject(ed.proj), r.plan) as MontageDoc;
      ed.replaceDoc(next);
      await ed.save({ doc: next, source: "ai_plan", aiRunId: r.runId, note: "Смысловые вставки (ИИ)" });
      ed.say(`ИИ предложил плашек: ${r.plan.overlays.length}, наездов: ${r.plan.zooms.length}. Проверьте и поправьте; «Отменить» вернёт прежний вариант.`, "ok");
    } catch (e) { setNote(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <section className="card p-3" data-testid="smart-plan">
      <h3 className="h2">Смысловые вставки (ИИ)</h3>
      {ed.ai.planner ? (
        <>
          <p className="text-xs text-muted">В модель уходит только текст ролика и ваша подсказка. <InfoTip text="Вместе с таймингами слов, без звука и картинки. Числа на экране могут быть только из речи или подсказки." /></p>
          <label className="mt-2 block"><span className="label !mb-0.5">Подсказка (по желанию)</span>
            <textarea className="input min-h-[60px]" value={brief} maxLength={1500} onChange={(e) => setBrief(e.target.value)} placeholder="Например: упор на запись и свободные часы" disabled={!ed.canWrite} data-testid="plan-brief" /></label>
          <button type="button" className="btn-primary mt-2 min-h-[44px]" disabled={!ed.canWrite || !hasText || busy} onClick={() => void run()} data-testid="plan-run">{busy ? "Думаю…" : "Предложить вставки"}</button>
          {!hasText && <p className="mt-1 text-xs text-muted">Нужны текст ролика и язык речи.</p>}
        </>
      ) : (
        <p className="mt-1 text-sm text-muted" data-testid="plan-unavailable">ИИ не подключён, смысловые вставки недоступны. Шаблоны и ручные плашки работают. <InfoTip text="Ключ вводит владелец в «Автопилот → ИИ и бюджет»." /></p>
      )}
      {note && <p role="alert" className="mt-2 text-sm text-bad-text" data-testid="plan-note">{note}</p>}
    </section>
  );
}

/** The words on the plaque, editable in place (titles, lines, kicker): changes show in the preview at once. */
function PlaqueTexts({ ed, name }: { ed: Ed; name: string }) {
  const idx = (ed.proj.anims ?? []).findIndex((a) => a.name === name);
  if (idx < 0) return null;
  const one = { anims: [(ed.proj.anims ?? [])[idx]] };
  const { slots, texts } = plaqueSlots(one);
  if (!slots.length) return null;
  const setText = (k: number, v: string) => ed.setProj((p) => {
    const anims = [...(p.anims ?? [])];
    const s = slots[k];
    const props = { ...(anims[idx].props ?? {}) };
    if (s.idx === null) props[s.key] = v;
    else { const arr = [...(props[s.key] as unknown[])]; arr[s.idx] = v; props[s.key] = arr; }
    anims[idx] = { ...anims[idx], props };
    // the plan keeps the same props: a later revision starts from the edited text
    const claude = p.claude ? { ...p.claude, animations: p.claude.animations.map((a) => (a.name === name ? { ...a, props: { ...a.props, [s.key]: props[s.key] } } : a)) } : p.claude;
    return { ...p, anims, claude };
  });
  return (
    <div className="space-y-1.5" data-testid="plaque-texts">
      <div className="text-sm font-semibold">Текст на плашке</div>
      {slots.map((s, k) => (
        <input key={`${s.key}-${s.idx ?? ""}`} className="input" value={texts[k]} maxLength={200} disabled={!ed.canWrite}
          aria-label={`Текст ${k + 1}`} onChange={(e) => setText(k, e.target.value)} />
      ))}
    </div>
  );
}
