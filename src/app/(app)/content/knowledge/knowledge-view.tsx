"use client";
import { useState } from "react";
import { BrandAssetsPanel } from "./brand-assets-panel";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { EntriesPanel, type EntriesTab } from "./entries-panel";

type Kit = { name: string; handle: string; address: string; websiteUrl: string | null; bookingUrl: string; palette: string[]; logoAssetId: string | null; tone: string; rules: string[]; forbiddenClaims: string; about: string; hashtags: string[];
  /** The brand style pack in force (summary only). */
  style?: { label: string; provisional: boolean; palette: Record<string, string>; fonts: { heading: string; body: string }; voice: { coverFormula: string; slides: { min: number; max: number } }; video: { aspect: string; subtitles: { look: string } } };
  styleCustomized?: boolean; styleOwnerSections?: string[]; aiNotes?: string };
type Learned = {
  status: string; error: string | null; applied?: number | null; finishedAt: string | null;
  versions: { v: number; at: string; source: "ai" | "rules"; posts: number; label: string; summary: string; bestCommon: string; best: { permalink: string | null; likes: number; comments: number; type: string }[]; colors: string[] }[];
};
type Readiness = { ready: boolean; done: number; required: number; items: { key: string; done: boolean; required: boolean; label: string; hint: string }[] };
type Source = { id: string; kind: string; url: string | null; title: string; status: string; error: string | null; itemCount: number };
type Item = { id: string; title: string; status: string; priceCents: number | null; url: string | null; category: string | null };
type Counts = { candidate: number; active: number; hidden: number; gone: number; activePriced: number };
const STATUS: Record<string, string> = { candidate: "Кандидат", active: "Подтверждён", hidden: "Скрыт", gone: "Снят" };
const SRC_STATUS: Record<string, string> = { idle: "ждёт", crawling: "идёт обход", done: "готово", failed: "ошибка" };

export function KnowledgeView(p: { canWrite: boolean; editor?: boolean; owner?: boolean; initialTab?: string; business: "polar" | "homestory"; businesses: ("polar" | "homestory")[]; kit: Kit; readiness: Readiness; tones: { id: string; label: string; text: string }[]; sources: Source[]; items: Item[]; counts: Counts; logos: { id: string; key: string }[]; learned?: Learned }) {
  const router = useRouter();
  const [tab, setTab] = useState<"brand" | EntriesTab | "catalog" | "fonts" | "photos">((["brand", "document", "rule", "lesson", "design", "catalog", "fonts", "photos"] as const).find((t) => t === p.initialTab) ?? "brand");
  const [kit, setKit] = useState({ ...p.kit, rulesText: p.kit.rules.join("\n"), paletteText: p.kit.palette.join(", "), aiNotes: p.kit.aiNotes ?? "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [site, setSite] = useState("");
  const [doc, setDoc] = useState("");
  const [manual, setManual] = useState({ title: "", price: "" });
  const [filter, setFilter] = useState("candidate");
  const q = `?business=${p.business}`;
  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true); setErr(null); setMsg(null);
    try { await fn(); setMsg(ok); router.refresh(); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }
  const saveKit = () => run(() => api(`/api/content/brand${q}`, { method: "PUT", body: {
    name: kit.name, handle: kit.handle, address: kit.address, websiteUrl: kit.websiteUrl || null, tone: kit.tone, about: kit.about, forbiddenClaims: kit.forbiddenClaims, logoAssetId: kit.logoAssetId,
    rules: kit.rulesText.split(/\r?\n/u).map((x) => x.trim()).filter(Boolean), palette: kit.paletteText.split(/[\s,;]+/u).filter(Boolean), aiNotes: kit.aiNotes,
  } }), "Бренд-кит сохранён");
  const profile = () => run(async () => {
    const r = await api<{ profile: { name: string | null; description: string | null; themeColor: string | null; contacts: { address: string | null } } }>(`/api/content/brand${q}`, { method: "POST", body: { business: p.business, url: kit.websiteUrl ?? "" } });
    setKit((k) => ({ ...k, about: k.about || r.profile.description || "", address: k.address || r.profile.contacts.address || "", paletteText: k.paletteText || r.profile.themeColor || "" }));
  }, "Предложения с сайта подставлены — проверьте и сохраните");
  const items = p.items.filter((i) => filter === "all" || i.status === filter);
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="space-y-4" data-testid="knowledge">
      <div className="flex flex-wrap items-center gap-2">
        {p.businesses.length > 1 && p.businesses.map((b) => <a key={b} href={`/content/knowledge?business=${b}`} className={clsx("chip border px-3 py-1.5", b === p.business ? "border-primary bg-primary text-white" : "border-line bg-white")}>{b === "polar" ? "Polar" : "HomeStory"}</a>)}
        <span className={clsx("ml-auto text-sm font-bold", p.readiness.ready ? "text-ok-text" : "text-warn-text")} data-testid="readiness">Готовность: {p.readiness.done} из {p.readiness.required}</span>
      </div>
      <ul className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {p.readiness.items.map((i) => <li key={i.key} className={clsx("rounded-lg border px-3 py-2 text-xs", i.done ? "border-ok/30 bg-ok/5" : "border-line bg-white")}><b>{i.done ? "✓" : "○"} {i.label}</b>{!i.done && <div className="text-muted">{i.hint}</div>}</li>)}
      </ul>
      <nav className="flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label="Разделы">
        {([["brand", "Бренд-кит"], ["document", "Документы"], ["rule", "Правила"], ["lesson", "Уроки"], ["design", "Уроки дизайна"], ["catalog", "Каталог"], ...(p.editor ? [["fonts", "Шрифты"], ["photos", "Фото"]] as const : [])] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold", tab === k ? "border-primary text-ink" : "border-transparent text-muted")}>{l}</button>)}
      </nav>
      {err && <p role="alert" className="text-sm font-semibold text-bad-text">{err}</p>}
      {msg && <p role="status" className="text-sm font-semibold text-ok-text">{msg}</p>}

      {tab === "brand" && (
        <div className="card grid gap-4 p-4 md:grid-cols-2">
          <div className="space-y-3">
            <div><label className="label" htmlFor="k-name">Название</label><input id="k-name" className="input" value={kit.name} onChange={(e) => setKit({ ...kit, name: e.target.value })} /></div>
            <div><label className="label" htmlFor="k-site">Сайт (https)</label>
              <div className="flex gap-2"><input id="k-site" className="input" value={kit.websiteUrl ?? ""} onChange={(e) => setKit({ ...kit, websiteUrl: e.target.value })} placeholder="https://example.lv" />
                <button type="button" className="btn-ghost whitespace-nowrap" disabled={busy || !kit.websiteUrl} onClick={profile}>Заполнить с сайта</button></div></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="k-h">Instagram</label><input id="k-h" className="input" value={kit.handle} onChange={(e) => setKit({ ...kit, handle: e.target.value })} /></div>
              <div><label className="label" htmlFor="k-a">Адрес</label><input id="k-a" className="input" value={kit.address} onChange={(e) => setKit({ ...kit, address: e.target.value })} /></div>
            </div>
            <div><label className="label" htmlFor="k-p">Цвета бренда (HEX, до 8)</label><input id="k-p" className="input" value={kit.paletteText} onChange={(e) => setKit({ ...kit, paletteText: e.target.value })} placeholder="#1E2022, #F2C94C" />
              <div className="mt-1 flex gap-1">{kit.paletteText.split(/[\s,;]+/u).filter((c) => /^#[\da-f]{6}$/iu.test(c)).map((c) => <span key={c} className="h-6 w-6 rounded border border-line" style={{ background: c }} title={c} />)}</div></div>
            <div><span className="label">Логотип</span>
              <div className="flex flex-wrap gap-1.5">{p.logos.map((l) => <button key={l.id} type="button" onClick={() => setKit({ ...kit, logoAssetId: kit.logoAssetId === l.id ? null : l.id })} className={clsx("h-12 w-12 overflow-hidden rounded border bg-stone-2", kit.logoAssetId === l.id ? "ring-2 ring-primary" : "border-line")} aria-label="Выбрать логотип"><img src={`/api/files/${l.key}`} alt="" className="h-full w-full object-contain" /></button>)}</div></div>
          </div>
          <div className="space-y-3">
            <div><span className="label">Тон</span>
              <div className="mb-1.5 flex flex-wrap gap-1.5">{p.tones.map((t) => <button key={t.id} type="button" onClick={() => setKit({ ...kit, tone: t.text })} className="chip border border-line bg-white px-2.5 py-1 text-xs hover:bg-stone-2">{t.label}</button>)}</div>
              <textarea className="input resize-y" rows={3} value={kit.tone} onChange={(e) => setKit({ ...kit, tone: e.target.value })} aria-label="Тон" /></div>
            <div><label className="label" htmlFor="k-r">Правила (по одному в строке)</label><textarea id="k-r" className="input resize-y" rows={3} value={kit.rulesText} onChange={(e) => setKit({ ...kit, rulesText: e.target.value })} /></div>
            <div><label className="label" htmlFor="k-f">Чего нельзя обещать</label><textarea id="k-f" className="input resize-y" rows={2} value={kit.forbiddenClaims} onChange={(e) => setKit({ ...kit, forbiddenClaims: e.target.value })} /></div>
            <div><label className="label" htmlFor="k-ab">О бренде (≥ 200 знаков для полной готовности)</label><textarea id="k-ab" className="input resize-y" rows={3} value={kit.about} onChange={(e) => setKit({ ...kit, about: e.target.value })} /></div>
          </div>
          {p.kit.style && (
            <div className="rounded-xl border border-line bg-stone-2/40 p-3 md:col-span-2" data-testid="brand-style">
              <div className="flex flex-wrap items-center gap-2">
                <b className="text-sm">Стиль бренда</b>
                <span className="text-xs text-muted">{p.kit.style.label}{p.kit.styleCustomized ? " · есть ваши правки" : ""}</span>
                <span className="ml-auto flex gap-1">{Object.entries(p.kit.style.palette).filter(([k]) => ["surface", "alt", "ink", "accent"].includes(k)).map(([k, c]) => <span key={k} className="h-5 w-5 rounded border border-line" style={{ background: c }} title={`${k} ${c}`} />)}</span>
              </div>
              <p className="mt-1 text-xs text-muted">
                Шрифты: {p.kit.style.fonts.heading} / {p.kit.style.fonts.body} · карусель {p.kit.style.voice.slides.min}–{p.kit.style.voice.slides.max} слайдов · видео {p.kit.style.video.aspect === "reel" ? "9:16" : p.kit.style.video.aspect}, титры «{p.kit.style.video.subtitles.look}». Обложка: {p.kit.style.voice.coverFormula}
              </p>
              <p className="mt-1 text-xs text-muted">Новые карусели и ролики собираются в этом стиле; любой слайд и ролик можно поправить в редакторе. Стиль изучается по Instagram бренда автоматически; ваши правки стиля и цвета остаются поверх изученного.</p>
              {(() => {
                const L = p.learned, cur = L?.versions.find((v) => v.v === (L.applied ?? L.versions[0]?.v)) ?? (L?.applied === null ? undefined : L?.versions[0]);
                return (
                  <div className="mt-2 space-y-1.5 text-xs" data-testid="style-learned">
                    <div className="flex flex-wrap items-center gap-2">
                      <b>Изучено по Instagram:</b>
                      {L?.status === "running" ? <span className="text-warn-text">идёт изучение…</span> : cur ? <span>{cur.label} · {cur.posts} постов · {cur.source === "ai" ? "ИИ" : "без ИИ (только цвета и подписи)"}</span> : <span className="text-muted">ещё нет — запустится само, когда подключён Instagram (и каждый понедельник)</span>}
                      <button type="button" className="font-bold text-primary" disabled={busy || L?.status === "running"} data-testid="learn-style"
                        onClick={() => run(() => api(`/api/content/brand/style${q}`, { method: "POST", body: { action: "learn" } }), "Изучение стиля поставлено в очередь: обычно 1–3 минуты")}>Обновить</button>
                    </div>
                    {L?.status === "failed" && L.error && <p className="text-bad-text">{L.error}</p>}
                    {cur && <p>{cur.summary}</p>}
                    {cur?.bestCommon && <p><b>Лучшие посты:</b> {cur.bestCommon}</p>}
                    {cur && cur.best.length > 0 && <p className="flex flex-wrap gap-2">{cur.best.map((b, i) => b.permalink ? <a key={i} href={b.permalink} target="_blank" rel="noreferrer" className="text-primary underline">{b.type} ♥{b.likes} 💬{b.comments}</a> : null)}</p>}
                    {L && L.versions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5"><span className="text-muted">Версии:</span>
                        {L.versions.map((v) => <button key={v.v} type="button" disabled={busy} className={clsx("chip border px-2 py-0.5", (L.applied ?? L.versions[0]?.v) === v.v && L.applied !== null ? "border-primary bg-primary/10" : "border-line bg-white")} title={v.label}
                          onClick={() => run(async () => { const r = await api<{ kit: { palette: string[] } }>(`/api/content/brand/style${q}`, { method: "POST", body: { action: "apply", learned: v.v } }); setKit((k) => ({ ...k, paletteText: r.kit.palette.join(", ") })); }, `В силе изученный стиль v${v.v}`)}>v{v.v} {v.at.slice(0, 10)}</button>)}
                        <button type="button" disabled={busy} className={clsx("chip border px-2 py-0.5", L.applied === null ? "border-primary bg-primary/10" : "border-line bg-white")}
                          onClick={() => run(async () => { const r = await api<{ kit: { palette: string[] } }>(`/api/content/brand/style${q}`, { method: "POST", body: { action: "apply", learned: null } }); setKit((k) => ({ ...k, paletteText: r.kit.palette.join(", ") })); }, "В силе стиль по умолчанию")}>по умолчанию</button>
                      </div>
                    )}
                    {p.kit.styleOwnerSections && p.kit.styleOwnerSections.length > 0 && <p className="text-muted">Ваши правки (изучение их не меняет): {p.kit.styleOwnerSections.join(", ")}.</p>}
                  </div>
                );
              })()}
              <button type="button" className="btn-ghost mt-2" disabled={busy} data-testid="apply-brand-style"
                onClick={() => run(async () => { const r = await api<{ kit: { palette: string[] } }>(`/api/content/brand/style${q}`, { method: "POST", body: { action: "apply" } }); setKit((k) => ({ ...k, paletteText: r.kit.palette.join(", ") })); }, "Стиль бренда применён: ваши правки стиля сброшены, цвета и макеты — как в стиле бренда")}>Сбросить мои правки стиля</button>
            </div>
          )}
          <div className="md:col-span-2"><label className="label" htmlFor="k-ai">Правки для ИИ</label>
            <textarea id="k-ai" className="input resize-y" rows={3} maxLength={2000} value={kit.aiNotes} onChange={(e) => setKit({ ...kit, aiNotes: e.target.value })} data-testid="ai-notes"
              placeholder="Например: меньше текста на обложке; логотип только на последнем слайде; без эмодзи" />
            <p className="mt-1 text-xs text-muted">Учитываются в каждой карусели, подписи, монтаже видео и при следующем изучении стиля. Изучение их не перезаписывает.</p></div>
          <div className="md:col-span-2"><button className="btn-primary" disabled={busy} onClick={saveKit}>Сохранить бренд-кит</button></div>
        </div>
      )}

      {(tab === "document" || tab === "rule" || tab === "lesson" || tab === "design") && <EntriesPanel business={p.business} canWrite={p.canWrite} tab={tab} />}

      {(tab === "fonts" || tab === "photos") && p.editor && <BrandAssetsPanel kind={tab} business={p.business} owner={Boolean(p.owner)} />}
      {tab === "catalog" && (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="card space-y-2 p-4">
              <div className="h2">Источники</div>
              <ul className="space-y-1 text-xs">{p.sources.map((s) => <li key={s.id} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{s.url ?? s.title}</span><span className="text-muted">{SRC_STATUS[s.status] ?? s.status} · {s.itemCount}</span>{s.kind === "site" && <button className="font-bold text-primary" disabled={busy} onClick={() => run(() => api(`/api/content/catalog${q}`, { method: "POST", body: { action: "crawl", sourceId: s.id } }), "Обход поставлен в очередь")}>Обойти</button>}</li>)}{p.sources.some((s) => s.error) && <li className="text-bad-text">{p.sources.find((s) => s.error)?.error}</li>}</ul>
              <input className="input" placeholder="https://магазин.lv" value={site} onChange={(e) => setSite(e.target.value)} aria-label="Адрес сайта для каталога" />
              <button className="btn-ghost w-full" disabled={busy || !site.trim()} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "add_site", url: site } }); setSite(""); }, "Сайт добавлен, обход идёт в фоне (до 30 страниц, с учётом robots.txt)")}>Добавить сайт и обойти</button>
            </div>
            <div className="card space-y-2 p-4">
              <div className="h2">Прайс-лист текстом</div>
              <textarea className="input resize-y" rows={4} placeholder={"Свеча ароматная; 12,50\nПлед льняной; 39"} value={doc} onChange={(e) => setDoc(e.target.value)} aria-label="Текст прайс-листа" />
              <button className="btn-ghost w-full" disabled={busy || doc.trim().length < 3} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "import", text: doc } }); setDoc(""); }, "Позиции добавлены кандидатами")}>Загрузить</button>
            </div>
            <div className="card space-y-2 p-4">
              <div className="h2">Добавить позицию</div>
              <input className="input" placeholder="Название" value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} aria-label="Название позиции" />
              <input className="input" placeholder="Цена, например 24,99" value={manual.price} onChange={(e) => setManual({ ...manual, price: e.target.value })} aria-label="Цена позиции" />
              <button className="btn-ghost w-full" disabled={busy || !manual.title.trim()} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "add_item", ...manual, price: manual.price || null } }); setManual({ title: "", price: "" }); }, "Позиция добавлена")}>Добавить</button>
            </div>
          </div>
          <div className="card p-4">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {(["candidate", "active", "hidden", "all"] as const).map((f) => <button key={f} onClick={() => setFilter(f)} className={clsx("chip border px-2.5 py-1 text-xs", filter === f ? "border-primary bg-primary text-white" : "border-line bg-white")}>{f === "all" ? "Все" : STATUS[f]}{f !== "all" ? ` · ${p.counts[f]}` : ""}</button>)}
              <span className="ml-auto flex gap-2">
                <button className="btn-ghost px-3 py-1 text-xs" disabled={busy || !sel.length} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "bulk", ids: sel, patch: { status: "active" } } }); setSel([]); }, "Подтверждено — эти позиции видит карусель")}>Подтвердить ({sel.length})</button>
                <button className="btn-ghost px-3 py-1 text-xs" disabled={busy || !sel.length} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "bulk", ids: sel, patch: { status: "hidden" } } }); setSel([]); }, "Скрыто")}>Скрыть</button>
              </span>
            </div>
            <p className="mb-2 text-xs text-muted">Карусель использует только подтверждённые позиции. Скидка попадёт в слайд, только если у позиции есть старая цена и дата окончания.</p>
            <ul className="divide-y divide-line text-sm" data-testid="catalog-items">
              {items.length === 0 && <li className="py-3 text-muted">Здесь пока ничего нет.</li>}
              {items.map((i) => <li key={i.id} className="flex items-center gap-2 py-1.5"><input type="checkbox" checked={sel.includes(i.id)} onChange={() => toggle(i.id)} aria-label={`Выбрать ${i.title}`} /><span className="min-w-0 flex-1 truncate">{i.title}</span><span className="text-xs text-muted">{i.priceCents != null ? `${(i.priceCents / 100).toFixed(2)} €` : "без цены"}</span><span className="chip border border-line px-1.5 text-micro">{STATUS[i.status] ?? i.status}</span></li>)}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
